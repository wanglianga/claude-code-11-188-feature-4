/**
 * 旧版 R1 单网点更正演练（对应题目“只更正旧版一个网点”）：
 *  1. 按 data/r1-correction.json 在隔离暂存区生成只含更正后 R1 表的 JSON；
 *  2. 用 VITE_HOURS_FILE + BUILD_OUTDIR 在 .work/ 中单独构建补丁版 R1（不覆盖线上
 *     site/R1 与 maintenance/R1 的基线映射）；
 *  3. 对比基线 chunk 哈希，产出 corrections/R1-qingshi/ 增量重领包与 refetch-manifest.json
 *     （柜台须重新领用的文件、字节、原因）；
 *  4. 用真实浏览器打开补丁版产生新报错，经“新旧映射并存”的更新包定位到同一源码行；
 *     同时用基线 R1 原工单验证旧映射仍可定位；
 *  5. 记录 R2 维护包/维护目录在演练前后的 SHA-256 文件清单，证明另一版原工单资料不受影响。
 * 产出 reports/correction-r1.json 与 corrections/R1-qingshi/REFETCH.md。
 */
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync, readdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { launchBrowser } from "./browser.mjs";
import { resolveAgainstPack, listFilesRecursive } from "./pack-io.mjs";
import { normalizeSourcePath } from "../src/shared/lookup-core.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R = (p) => join(repoRoot, p);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const correction = JSON.parse(readFileSync(R("data/r1-correction.json"), "utf8"));
const workDir = R(".work/r1-corrected");
const patchDataDir = join(workDir, "data");
const patchBuildDir = join(workDir, "build");
const correctionDir = R("corrections/R1-qingshi");
const updatedPackDir = join(correctionDir, "updated-pack-R1");

rmSync(workDir, { recursive: true, force: true });
rmSync(correctionDir, { recursive: true, force: true });
mkdirSync(patchDataDir, { recursive: true });
mkdirSync(join(correctionDir, "delta/maps"), { recursive: true });

// ---- 0) R2 隔离基线：演练前哈希清单 ----
function hashTree(dir) {
  const files = listFilesRecursive(dir);
  const map = {};
  for (const f of files) map[f.rel] = sha256(readFileSync(f.abs));
  return { map, fingerprint: sha256(JSON.stringify(map)) };
}
const r2MaintBefore = hashTree(R("maintenance/R2"));
const r2PackBefore = hashTree(R("packs/repair-maintenance-R2"));

// ---- 1) 生成补丁版 R1 单表 ----
const r1Table = JSON.parse(readFileSync(R("data/generated/edition-hours-r1.json"), "utf8"));
const before = r1Table.stores[correction.outletId]?.weekday;
if (before !== correction.from) {
  throw new Error(`更正前置校验失败：${correction.outletId} 当前值为 ${before}，与更正单 from=${correction.from} 不一致`);
}
r1Table.stores[correction.outletId].weekday = correction.to;
const patchHoursFile = join(patchDataDir, "edition-hours-r1.json");
writeFileSync(patchHoursFile, JSON.stringify(r1Table, null, 2) + "\n");
writeFileSync(join(correctionDir, "edition-hours-r1.corrected.json"), JSON.stringify(r1Table, null, 2) + "\n");
console.log(`[correct-r1] ${correction.outletId} 营业表 ${correction.from} -> ${correction.to}`);

// ---- 2) 隔离构建补丁 R1 ----
const viteBin = R("node_modules/vite/bin/vite.js");
const build = spawnSync(process.execPath, [viteBin, "build", "--config", R("vite.config.ts")], {
  cwd: repoRoot,
  env: {
    ...process.env,
    VITE_RELEASE: "R1",
    VITE_HOURS_FILE: relative(repoRoot, patchHoursFile),
    BUILD_OUTDIR: relative(repoRoot, patchBuildDir),
  },
  stdio: "inherit",
});
if (build.status !== 0) process.exit(build.status ?? 1);

// ---- 3) 按 chunk 角色对比基线与补丁产物（忽略输出目录深度造成的 sources 相对前缀差异）----
function assetMap(dir) {
  const assets = join(dir, "assets");
  const out = new Map();
  if (!existsSync(assets)) return out;
  for (const name of readdirSync(assets)) {
    const abs = join(assets, name);
    const buf = readFileSync(abs);
    out.set(name, { bytes: buf.length, sha256: sha256(buf), abs });
  }
  return out;
}
function mapRole(map) {
  const joined = (map.sources ?? []).map((s) => String(s).replace(/\\/g, "/")).join("\n");
  if (joined.includes("src/releases/r1/hours.ts")) return "edition-hours";
  if (joined.includes("src/print/hours.ts")) return "shared-print";
  if (joined.includes("src/App.tsx")) return "app-index";
  return "other";
}
/** 规范化后的 map 指纹：源码路径归一为 src/...，消除输出目录深度影响。 */
function canonicalMap(abs) {
  const map = JSON.parse(readFileSync(abs, "utf8"));
  map.sources = (map.sources ?? []).map((s) => normalizeSourcePath(s) ?? s);
  return JSON.stringify({ version: map.version, file: map.file, sources: map.sources, sourcesContent: map.sourcesContent, names: map.names, mappings: map.mappings });
}
function roleMaps(assetEntries) {
  const byRole = new Map();
  for (const [name, info] of assetEntries) {
    if (!name.endsWith(".map")) continue;
    const role = mapRole(JSON.parse(readFileSync(info.abs, "utf8")));
    byRole.set(role, { name, ...info, canonical: canonicalMap(info.abs) });
  }
  return byRole;
}
const baselineAssets = assetMap(R(".build/R1"));
const patchedAssets = assetMap(patchBuildDir);
const baselineRoleMaps = roleMaps(baselineAssets);
const patchedRoleMaps = roleMaps(patchedAssets);

const removed = [];
for (const [name, info] of baselineAssets) {
  if (!patchedAssets.has(name)) removed.push({ name, bytes: info.bytes });
}

// 只有“文件名因 chunk 哈希变化而改变”或“规范化映射内容确有变化”的 map 才须重领；
// 共享打印 map 仅因输出目录更深导致 sources 相对前缀不同，语义未变，不列入。
const refetchMaps = [];
for (const [role, pm] of patchedRoleMaps) {
  const bm = baselineRoleMaps.get(role);
  const nameChanged = !bm || bm.name !== pm.name;
  const contentChanged = !bm || bm.canonical !== pm.canonical;
  if (nameChanged || contentChanged) {
    refetchMaps.push({
      role,
      name: pm.name,
      bytes: pm.bytes,
      sha256: pm.sha256,
      reason:
        role === "edition-hours"
          ? "R1 营业表数据更正后，专属营业表 chunk 哈希与 sourcemap 重新生成（含更正后的 sourcesContent）"
          : role === "app-index"
            ? "R1 入口 chunk 因引用新营业表 chunk 哈希而更名，其 sourcemap 须以新文件名提供，供新报错堆栈映射 App 帧"
            : `角色 ${role} 的映射发生变化`,
    });
  }
}
console.log("[correct-r1] 须重领 map：", refetchMaps.map((m) => `${m.role}:${m.name}`).join(", ") || "无");
console.log("[correct-r1] 基线旧哈希文件（保留兼容原工单）：", removed.map((c) => c.name).join(", "));

// ---- 4) 组装增量重领清单与 delta ----
const refetchFiles = [];
for (const m of refetchMaps) {
  cpSync(join(patchBuildDir, "assets", m.name), join(correctionDir, "delta/maps", m.name));
  refetchFiles.push({
    path: `repair-maintenance-R1/maps/${m.name}`,
    bytes: m.bytes,
    sha256: m.sha256,
    reason: m.reason,
  });
}
// 更正后的营业表数据快照与源码（源码行号未变，数据变了）
const correctedDataRel = "repair-maintenance-R1/data/generated/edition-hours-r1.json";
mkdirSync(join(correctionDir, "delta/data/generated"), { recursive: true });
cpSync(patchHoursFile, join(correctionDir, "delta/data/generated/edition-hours-r1.json"));
refetchFiles.push({
  path: correctedDataRel,
  bytes: readFileSync(patchHoursFile).length,
  sha256: sha256(readFileSync(patchHoursFile)),
  reason: "更正后的 R1 专属营业表数据（青石桥网点工作日时间）",
});
// 更新版 pack-manifest 片段说明
const manifestNote = {
  correctionTicket: correction.ticket,
  note: "将 delta/maps 下的新映射复制到维护包 maps/（保留旧哈希映射以兼容印出版原工单），用 delta/data/generated/edition-hours-r1.json 替换同名数据，并重算 SHA256SUMS。",
  changedMaps: refetchFiles.filter((f) => f.path.includes("/maps/")).map((f) => f.path.split("/").pop()),
};
writeFileSync(join(correctionDir, "delta/pack-manifest.update.json"), JSON.stringify(manifestNote, null, 2));
refetchFiles.push({
  path: "repair-maintenance-R1/pack-manifest.update.json",
  bytes: JSON.stringify(manifestNote, null, 2).length,
  sha256: sha256(JSON.stringify(manifestNote, null, 2)),
  reason: "版次清单更新说明（新映射与旧映射并存的索引方式）",
});
const refetchTotalBytes = refetchFiles.reduce((s, f) => s + f.bytes, 0);

const refetchManifest = {
  ticket: correction.ticket,
  release: "R1",
  outletId: correction.outletId,
  change: { field: correction.field, from: correction.from, to: correction.to, reason: correction.reason },
  generatedAt: new Date().toISOString(),
  refetchTotalBytes,
  refetchFileCount: refetchFiles.length,
  refetchFiles,
  supersededBaselineMaps: removed.filter((f) => f.name.endsWith(".map")).map((f) => f.name),
};
writeFileSync(join(correctionDir, "refetch-manifest.json"), JSON.stringify(refetchManifest, null, 2));

const refetchMd = [
  `# R1 旧版更正 · 柜台重新领用清单（工单 ${correction.ticket}）`,
  "",
  `更正：${correction.outletName}（${correction.outletId}）\`${correction.field}\`：${correction.from} → ${correction.to}。`,
  "",
  "柜台（只领走 R1 单版维护资料、无法连总部）收到本增量后：",
  "1. 将 `delta/maps/` 中的新 `.map` 复制到本地 `repair-maintenance-R1/maps/`（**保留旧哈希 map**，旧二维码原工单仍按旧 chunk 定位）；",
  "2. 用 `delta/data/generated/edition-hours-r1.json` 替换包内同名营业表数据；",
  "3. 按 `delta/pack-manifest.update.json` 更新清单并重算 `SHA256SUMS`；",
  `4. 须重新领用内容共 ${refetchFiles.length} 个文件 / ${refetchTotalBytes} 字节：`,
  "",
  "| 文件 | 字节 | 原因 |",
  "| --- | ---: | --- |",
  ...refetchFiles.map((f) => `| \`${f.path}\` | ${f.bytes} | ${f.reason} |`),
  "",
  "R2 版维护资料不在本次更正范围内，其原工单仍可离线定位（见 reports/shift-drill.json 与本脚本 r2Unaffected 结果）。",
  "",
].join("\n");
writeFileSync(join(correctionDir, "REFETCH.md"), refetchMd);

// ---- 5) 组装“新旧映射并存”的更新包并做定位回归 ----
cpSync(R("packs/repair-maintenance-R1"), updatedPackDir, { recursive: true });
for (const f of refetchFiles.filter((x) => x.path.includes("/maps/"))) {
  const name = f.path.split("/").pop();
  cpSync(join(correctionDir, "delta/maps", name), join(updatedPackDir, "maps", name));
}
const originalR1Error = readFileSync(R("reports/errors/R1-error.json"), "utf8");
const originalResolve = await resolveAgainstPack(updatedPackDir, originalR1Error);
const originalLocation = originalResolve.primary ? `${originalResolve.primary.source}:${originalResolve.primary.line}` : null;
const originalOk = originalLocation === "src/releases/r1/hours.ts:16";
console.log(`[correct-r1] 基线 R1 原工单在更新包中仍定位：${originalLocation} ${originalOk ? "PASS" : "FAIL"}`);

// 补丁版真实浏览器报错验证（启动补丁构建的静态服务）
const patchServer = spawn(process.execPath, [R("scripts/serve-pack.mjs"), patchBuildDir, "8813"], {
  cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
patchServer.stdout.on("data", (c) => (serverLog += c));
patchServer.stderr.on("data", (c) => (serverLog += c));
async function waitReady(url, ms = 8000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* wait */ }
    await sleep(200);
  }
  return false;
}
const patchUi = { pass: false, detail: "" };
const patchErrorDoc = null;
if (await waitReady("http://127.0.0.1:8813/")) {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  try {
    await page.goto("http://127.0.0.1:8813/?hoursError=1#/store/qingshi", { waitUntil: "networkidle" });
    await page.click("[data-testid=open-hours]");
    await page.waitForSelector("[data-testid=fault-panel]", { timeout: 10_000 });
    const receiptText = await page.textContent("[data-testid=fault-item] [data-testid=fault-receipt]");
    const receipt = JSON.parse(receiptText);
    // v2 公开回执不含堆栈：维护员从浏览器内存的私有登记取回完整堆栈做私有回查。
    const privateDetail = await page.evaluate((ticket) => {
      const reg = window.__REPAIR_PRIVATE_FAULTS__ ?? [];
      return reg.find((d) => d.ticket === ticket) ?? null;
    }, receipt.ticket);
    const patchedResolve = await resolveAgainstPack(updatedPackDir, JSON.stringify({ stack: privateDetail.stack }));
    const loc = patchedResolve.primary ? `${patchedResolve.primary.source}:${patchedResolve.primary.line}` : null;
    patchUi.pass = loc === "src/releases/r1/hours.ts:16" && receipt.rel === "R1";
    patchUi.detail = `补丁版真实报错工单 ${receipt.ticket}；更新包定位 ${loc}；top chunk ${privateDetail.stack.match(/\/assets\/([^:)]+)/)?.[1]}`;
    writeFileSync(join(correctionDir, "patched-R1-error.json"), JSON.stringify({ id: "R1-qingshi-corrected-error", release: "R1", receipt, ticket: privateDetail, stack: privateDetail.stack }, null, 2));
  } catch (error) {
    patchUi.detail = String(error.stack ?? error);
  } finally {
    await browser.close();
  }
} else {
  patchUi.detail = `补丁静态服务未启动：${serverLog}`;
}
patchServer.kill("SIGTERM");
console.log(`[correct-r1] 补丁版真实报错定位：${patchUi.pass ? "PASS" : "FAIL"} ${patchUi.detail}`);

// ---- 6) R2 隔离复核 ----
const r2MaintAfter = hashTree(R("maintenance/R2"));
const r2PackAfter = hashTree(R("packs/repair-maintenance-R2"));
const r2TreeUnchanged = JSON.stringify(r2MaintBefore.map) === JSON.stringify(r2MaintAfter.map) &&
  JSON.stringify(r2PackBefore.map) === JSON.stringify(r2PackAfter.map);
const r2Error = readFileSync(R("reports/errors/R2-error.json"), "utf8");
const r2Resolve = await resolveAgainstPack(R("packs/repair-maintenance-R2"), r2Error);
const r2Location = r2Resolve.primary ? `${r2Resolve.primary.source}:${r2Resolve.primary.line}` : null;
const r2LookupOk = r2Location === "src/releases/r2/hours.ts:15";
const r2Unaffected = {
  pass: r2TreeUnchanged && r2LookupOk,
  treeUnchanged: r2TreeUnchanged,
  lookup: r2Location,
  detail: `演练前后 maintenance/R2 与 packs/repair-maintenance-R2 文件 SHA-256 清单${r2TreeUnchanged ? "完全一致" : "发生变化"}；R2 原工单仍定位 ${r2Location}`,
};
console.log(`[correct-r1] R2 隔离：${r2Unaffected.pass ? "PASS" : "FAIL"}（${r2Unaffected.detail}）`);

const report = {
  ...correction,
  generatedAt: new Date().toISOString(),
  refetchTotalBytes,
  refetchFileCount: refetchFiles.length,
  refetchFiles,
  supersededBaselineMaps: removed.filter((f) => f.name.endsWith(".map")).map((f) => f.name),
  originalR1TicketStillResolves: { pass: originalOk, location: originalLocation },
  patchedBuildError: patchUi,
  r2Unaffected,
  artifacts: {
    refetchManifest: "corrections/R1-qingshi/refetch-manifest.json",
    refetchGuide: "corrections/R1-qingshi/REFETCH.md",
    updatedPackForVerification: "corrections/R1-qingshi/updated-pack-R1/",
  },
};
writeFileSync(R("reports/correction-r1.json"), JSON.stringify(report, null, 2));
console.log(`[correct-r1] 完成：重领 ${refetchFiles.length} 文件 / ${refetchTotalBytes} 字节；报告 reports/correction-r1.json`);
if (!report.originalR1TicketStillResolves.pass || !patchUi.pass || !r2Unaffected.pass) process.exit(1);
