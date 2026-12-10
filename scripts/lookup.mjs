#!/usr/bin/env node
/**
 * 命令行离线查错入口（值班员/验收使用）。
 *
 * 公开回执三态评估（柜台断网主用法）：
 *   node scripts/lookup.mjs --pack packs/counter-A-shift2 --receipts reports/errors/public-receipts.json
 *   node scripts/lookup.mjs --pack packs/counter-A-shift2 --receipt-text '<一条回执 JSON>'
 *
 * 私有堆栈回查（维护员通道，输入含 stack 的私有工单）：
 *   node scripts/lookup.mjs --pack maintenance/R1 --error reports/errors/R1-error.json
 *   node scripts/lookup.mjs --hq --error reports/errors/R2-error.json
 *
 * 退出码：全部回执可定位/私有堆栈定位成功为 0；存在缺资料/未授权/失败为 2。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveAgainstPack,
  resolveAgainstHeadquarters,
  evaluatePackReceipts,
} from "./pack-io.mjs";
import { formatLocation, formatVerdict } from "../src/shared/lookup-core.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {
    pack: null, hq: false, error: null, text: null, receipts: null, receiptText: null, json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pack") args.pack = argv[++i];
    else if (a === "--error") args.error = argv[++i];
    else if (a === "--text") args.text = argv[++i];
    else if (a === "--receipts") args.receipts = argv[++i];
    else if (a === "--receipt-text") args.receiptText = argv[++i];
    else if (a === "--hq") args.hq = true;
    else if (a === "--json") args.json = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

// ---- 公开回执三态评估 ----
if (args.receipts || args.receiptText) {
  let texts = [];
  if (args.receipts) {
    const doc = JSON.parse(readFileSync(resolve(repoRoot, args.receipts), "utf8"));
    texts = doc.receipts.map((r) => (typeof r === "string" ? r : r.text));
  } else {
    texts = [args.receiptText];
  }
  const packDir = args.pack
    ? resolve(repoRoot, args.pack)
    : join(repoRoot, "packs", "counter-A-shift2");
  const { shiftId, verdicts } = await evaluatePackReceipts(packDir, texts);
  if (args.json) {
    console.log(JSON.stringify({ shiftId, verdicts }, null, 2));
  } else {
    console.log(`授权包：${packDir}（班次 ${shiftId}）`);
    for (const v of verdicts) console.log(formatVerdict(v));
  }
  const allGood = verdicts.every((v) => v.state === "locatable");
  process.exit(allGood ? 0 : 2);
}

// ---- 私有堆栈回查（历史通道）----
let text = args.text;
if (!text && args.error) text = readFileSync(resolve(repoRoot, args.error), "utf8");
if (!text) {
  console.error("请用 --receipts/--receipt-text 评估公开回执，或用 --error/--text 提供私有堆栈工单");
  process.exit(1);
}

let result;
if (args.hq) {
  result = await resolveAgainstHeadquarters(join(repoRoot, "maintenance"), text);
} else {
  const pack = args.pack ? resolve(repoRoot, args.pack) : join(repoRoot, "maintenance", "R1");
  result = await resolveAgainstPack(pack, text);
}

if (args.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(formatLocation(result));
  if (result.primary) {
    console.log("\n逐帧映射（应用帧）:");
    for (const f of result.frames.filter((f) => f.mapped?.source?.startsWith("src/"))) {
      console.log(`  ${f.file}:${f.line}:${f.column} -> ${f.mapped.source}:${f.mapped.line}`);
    }
  }
}

process.exit(result.resolved && !result.releaseMismatch ? 0 : 2);
