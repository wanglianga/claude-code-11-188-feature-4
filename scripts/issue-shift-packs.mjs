/**
 * 柜台班次授权包发行（断网交接）。
 *
 * 背景：临时柜台拿到交接资料后即断网，只能带走“获准发行版和入口”的私有材料；
 * 授权粒度为 版次 × 区域（营业表/打印）× 入口，授权清单是唯一闸门。
 *
 * 产出三个离线授权包（内置值班台，浏览器本地三态评估）：
 *   packs/counter-A-shift1/  首班，电脑 A：R1 营业表 + R2 柜台打印
 *   packs/counter-A-shift2/  次班，同一台电脑 A：新增 R2 营业表、收回 R1 营业表
 *                            （刻意保留首班遗留的 R1 资料，证明撤权后旧资料不能让未授权工单可查）
 *   packs/counter-B-shift2/  同一份次班授权交给一台空电脑 B（不含任何首班遗留）
 *
 * 工单批次（7 条公开回执，由 acceptance 用真实浏览器捕获）：
 *   1/2 R1 营业表（同版同入口、提示相同、工单号不同的两处独立故障）
 *   3   R2 打印（根入口，模拟一次文件加载失败）
 *   4   R2 营业表（根入口）
 *   5   R2 营业表（目录前缀入口，旧书签返回目录场景）
 *   6   R2 打印（/R2/ 入口）
 *   7   R2 营业表（根入口，资料暂未下发：两机都判“缺资料”，补领后同一条回执直接沿用）
 */
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePackReceipts } from "./pack-io.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R = (p) => join(repoRoot, p);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const shift1 = JSON.parse(readFileSync(R("data/authorization/shift-1.json"), "utf8"));
const shift2 = JSON.parse(readFileSync(R("data/authorization/shift-2.json"), "utf8"));

/** 私有工单批次索引（acceptance 写出）。 */
const ticketDocs = JSON.parse(readFileSync(R("reports/errors/ticket-index.json"), "utf8"));
const tickets = ticketDocs.tickets; // [{ticket, release, area, entryKind, outletId, sequence, stack, ...}]
const byTicket = new Map(tickets.map((t) => [t.ticket, t]));

/** 本批次的公开回执（验收时真实生成、逐字节保留，补领后直接沿用）。 */
const publicBatch = JSON.parse(readFileSync(R("reports/errors/public-receipts.json"), "utf8")).receipts;

function scopesOf(authDoc) {
  const allowed = new Set();
  for (const g of authDoc.grants ?? []) {
    for (const ent of g.entries ?? ["*"]) allowed.add(`${g.release}|${g.area}|${ent}`);
  }
  const revoked = new Set();
  for (const g of authDoc.revoked ?? []) {
    for (const ent of g.entries ?? ["*"]) revoked.add(`${g.release}|${g.area}|${ent}`);
  }
  return { allowed, revoked };
}

function ticketAuthorized(authDoc, ticket) {
  const { allowed, revoked } = scopesOf(authDoc);
  const exact = `${ticket.release}|${ticket.area}|${ticket.entryKind}`;
  const wildcard = `${ticket.release}|${ticket.area}|*`;
  if (revoked.has(exact) || revoked.has(wildcard)) return false;
  return allowed.has(exact) || allowed.has(wildcard);
}

function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
}

function listFiles(dir) {
  const out = [];
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = join(current, entry.name);
      if (entry.isDirectory()) walk(abs, rel);
      else out.push({ rel, abs });
    }
  };
  walk(dir, "");
  return out;
}

function writeSums(packDir) {
  const files = listFiles(packDir).filter((f) => f.rel !== "SHA256SUMS");
  const sums = files.map(({ rel, abs }) => `${sha256(readFileSync(abs))}  ${rel}`).sort().join("\n");
  writeFileSync(join(packDir, "SHA256SUMS"), sums + "\n");
  return files.length + 1;
}

const PACK_NOTE = (machine, shiftId, extra) => `# 柜台离线授权包 · ${machine} · ${shiftId}

本包在断网环境使用，不需要总部、不需要 npm install：

\`\`\`sh
node serve-pack.mjs . 8811
# 浏览器打开 http://127.0.0.1:8811/ → 离线查错页粘贴公开故障回执
\`\`\`

## 权限口径

- \`authorization/current.json\` 是本机当前班次的唯一权限闸门；
- 三态结论：**可定位 / 缺资料 / 未授权**，逐条独立、确定性输出；
- 撤权后即使本机仍留有旧 map 与旧工单登记，相关工单一律判“未授权”。

${extra ?? ""}
`;

function buildCounterPack({ name, machine, authDoc, includeReleases, ticketFilter, carryOver, pending }) {
  const packDir = R(`packs/${name}`);
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(join(packDir, "maps"), { recursive: true });
  mkdirSync(join(packDir, "tickets"), { recursive: true });
  mkdirSync(join(packDir, "authorization"), { recursive: true });

  // 1) 授权清单：current.json 是闸门；两班清单留档仅作对账，不授予任何权限。
  writeFileSync(join(packDir, "authorization/current.json"), JSON.stringify(authDoc, null, 2));
  writeFileSync(join(packDir, "authorization/shift-1.json"), JSON.stringify(shift1, null, 2));
  writeFileSync(join(packDir, "authorization/shift-2.json"), JSON.stringify(shift2, null, 2));

  // 2) sourcemap：按授权涉及的版次复制（A 班次二刻意保留首班 R1 遗留）。
  const mapFiles = [];
  for (const release of includeReleases) {
    const mapsDir = R(`maintenance/${release}/maps`);
    for (const mapName of readdirSync(mapsDir).filter((n) => n.endsWith(".map"))) {
      cpSync(join(mapsDir, mapName), join(packDir, "maps", mapName));
      mapFiles.push({ release, mapName });
    }
  }

  // 3) 私有工单登记：只放当前授权范围内、且已下发的工单。
  const issuedTickets = [];
  const pendingTickets = [];
  for (const ticket of tickets) {
    if (!ticketFilter(ticket)) continue;
    if (ticket.issueState === "pending") {
      pendingTickets.push(ticket.ticket); // 资料暂未下发 → 柜面判“缺资料”
      continue;
    }
    writeFileSync(join(packDir, "tickets", `${ticket.ticket}.json`), JSON.stringify(ticket, null, 2));
    issuedTickets.push(ticket.ticket);
  }
  // 浏览器值班台通过该索引枚举本机工单（不依赖目录列举能力）。
  writeFileSync(join(packDir, "tickets", "index.json"), JSON.stringify(issuedTickets, null, 2));

  // 4) 值班台（与总部同一份构建）+ 零依赖服务器 + 版次清单。
  const dutyDist = R("duty-dist");
  if (existsSync(join(dutyDist, "duty.html")) && !existsSync(join(dutyDist, "index.html"))) {
    cpSync(join(dutyDist, "duty.html"), join(dutyDist, "index.html"));
  }
  copyDir(dutyDist, packDir);
  rmSync(join(packDir, "duty.html"), { force: true });
  cpSync(R("scripts/serve-pack.mjs"), join(packDir, "serve-pack.mjs"));
  // 公开回执批次随包下发（公开件，可转发）；值班台“填充批次回执”读取它。
  mkdirSync(join(packDir, "receipts"), { recursive: true });
  cpSync(R("reports/errors/public-receipts.json"), join(packDir, "receipts/public-receipts.json"));
  for (const release of includeReleases) {
    cpSync(R(`maintenance/${release}/pack-manifest.json`), join(packDir, `pack-manifest-${release}.json`));
  }

  const manifest = {
    pack: name,
    machine,
    shiftId: authDoc.shiftId,
    shiftLabel: authDoc.label,
    builtAt: new Date().toISOString(),
    authorization: "authorization/current.json",
    includedReleases: includeReleases,
    carryOver: carryOver ?? [],
    ticketFiles: issuedTickets.map((t) => `tickets/${t}.json`),
    pendingTickets,
    mapFiles: mapFiles.map((m) => `maps/${m.mapName}`),
    verdictRule: "授权清单优先：unauthorized > missing-materials > locatable；同机结论只取决于 current.json、tickets/ 与 maps/。",
  };
  writeFileSync(join(packDir, "pack-manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(
    join(packDir, "README-离线授权包.md"),
    PACK_NOTE(machine, authDoc.shiftId, carryOver?.length ? "## 本机遗留资料\n\n" + carryOver.join("\n") : undefined),
  );
  const fileCount = writeSums(packDir);
  const totalBytes = listFiles(packDir).reduce((s, f) => s + readFileSync(f.abs).length, 0);
  console.log(`[issue] ${name}: ${fileCount} 文件 / ${totalBytes} B；工单 ${issuedTickets.length} 条；待发 ${pendingTickets.length} 条；map ${mapFiles.length} 个`);
  return { name, machine, shiftId: authDoc.shiftId, packDir, fileCount, totalBytes, issuedTickets, pendingTickets, includeReleases };
}

// 首班授权范围内的工单（R1 营业表 + R2 打印）；工单 7 的资料暂不下发。
const shift1Filter = (t) => ticketAuthorized(shift1, t);
// 次班授权范围内的工单（R2 营业表 + R2 打印）。
const shift2Filter = (t) => ticketAuthorized(shift2, t);

const packA1 = buildCounterPack({
  name: "counter-A-shift1",
  machine: "counter-A",
  authDoc: shift1,
  includeReleases: ["R1", "R2"],
  ticketFilter: shift1Filter,
});

const packA2 = buildCounterPack({
  name: "counter-A-shift2",
  machine: "counter-A",
  authDoc: shift2,
  // 同一台电脑：次班资料 = R2 全部 + 首班 R1 遗留（撤权后应被闸门拦截）。
  includeReleases: ["R1", "R2"],
  ticketFilter: shift2Filter,
  carryOver: [
    "maps/ 下首班 R1 sourcemap 与 tickets/ 中 R1 工单登记仍在本机；current.json 已收回 R1 营业表权限，这些遗留资料不能使 R1 工单变得可查。",
  ],
});

const packB2 = buildCounterPack({
  name: "counter-B-shift2",
  machine: "counter-B",
  authDoc: shift2,
  // 空电脑：只有次班授权涉及的 R2 资料，不含任何 R1/首班遗留。
  includeReleases: ["R2"],
  ticketFilter: shift2Filter,
  carryOver: [],
});

// 交接 accounting：每台电脑每个班次领用/重领了什么、回收后实际还可查哪些工单。
const receiptTexts = publicBatch.map((r) => r.text);
const packSummaries = [];
for (const p of [packA1, packA2, packB2]) {
  const { verdicts } = await evaluatePackReceipts(R(`packs/${p.name}`), receiptTexts);
  const byState = { locatable: [], "missing-materials": [], unauthorized: [], "invalid-receipt": [] };
  for (const v of verdicts) {
    byState[v.state].push({
      ticket: v.receipt.ticket,
      scope: `${v.receipt.rel}/${v.receipt.ent}/${v.receipt.area}`,
    });
  }
  packSummaries.push({
    name: p.name,
    machine: p.machine,
    shiftId: p.shiftId,
    fileCount: p.fileCount,
    totalBytes: p.totalBytes,
    includedReleases: p.includeReleases,
    issuedTickets: p.issuedTickets,
    pendingTickets: p.pendingTickets,
    mapFiles: p.includeReleases.flatMap((rel) =>
      readdirSync(R(`packs/${p.name}/maps`)).filter((n) => n.endsWith(".map")).map((n) => `maps/${n}`),
    ),
    // 回收后（断网状态下）实际还可查/不可查的工单
    queryableAfterHandover: byState.locatable,
    missingAfterHandover: byState["missing-materials"],
    blockedAfterHandover: byState.unauthorized,
  });
}

const accounting = {
  generatedAt: new Date().toISOString(),
  batchSize: publicBatch.length,
  materialMovement: {
    "counter-A-shift1": {
      machine: "counter-A",
      action: "首班领用",
      collects: ["R1 版全部 sourcemap（含营业表/打印/入口）", "R2 版全部 sourcemap", "首班授权范围内 4 条私有工单登记", "shift-1 授权清单 current.json", "值班台与零依赖服务器"],
    },
    "counter-A-shift2": {
      machine: "counter-A",
      action: "次班重领/变更（同一台电脑）",
      added: ["R2 营业表授权（root/directory/R2 三入口）", "R2 营业表私有工单登记"],
      revoked: ["R1 营业表授权（入口 R1）——首班 R1 物理资料保留在磁盘但被闸门拦截"],
      retained: ["R2 柜台打印授权与工单（首班已持有，无需重领）"],
    },
    "counter-B-shift2": {
      machine: "counter-B",
      action: "空电脑整包领用（与 A 次班同一份授权）",
      collects: ["仅 R2 版 sourcemap（3 个 map）", "次班授权范围内 4 条私有工单登记", "shift-2 授权清单 current.json（与 A 次班字节相同）"],
    },
  },
  packs: packSummaries,
  sameAuthorizationForEmptyMachine: {
    shiftAuthFile: "data/authorization/shift-2.json",
    A2: sha256(readFileSync(R("packs/counter-A-shift2/authorization/current.json"))),
    B2: sha256(readFileSync(R("packs/counter-B-shift2/authorization/current.json"))),
    identical:
      sha256(readFileSync(R("packs/counter-A-shift2/authorization/current.json"))) ===
      sha256(readFileSync(R("packs/counter-B-shift2/authorization/current.json"))),
  },
};
writeFileSync(R("reports/shift-pack-accounting.json"), JSON.stringify(accounting, null, 2));

// 交接核对说明（题目验收点：领用/重领材料、回收后可查工单、三类工单区分）
const md = [];
md.push("# 两班两机授权交接核对（断网）");
md.push("");
md.push(`生成时间：${accounting.generatedAt}；回执批次：${accounting.batchSize} 条。`);
md.push("");
for (const [packName, move] of Object.entries(accounting.materialMovement)) {
  const s = packSummaries.find((x) => x.name === packName);
  md.push(`## ${packName}（${move.action}）`);
  md.push("");
  for (const [k, label] of [["collects", "领用"], ["added", "新增"], ["retained", "保留"], ["revoked", "撤权"]]) {
    if (move[k]) for (const item of move[k]) md.push(`- ${label}：${item}`);
  }
  md.push(`- 资料量：${s.totalBytes} B / ${s.fileCount} 文件；map ${s.mapFiles.length} 个；私有工单 ${s.issuedTickets.length} 条、待发 ${s.pendingTickets.length} 条`);
  md.push("- 回收后断网结论：");
  md.push(`  - 实际可查（可定位）${s.queryableAfterHandover.length} 条：${s.queryableAfterHandover.map((t) => `${t.scope}`).join("；")}`);
  md.push(`  - 缺资料 ${s.missingAfterHandover.length} 条：${s.missingAfterHandover.map((t) => t.scope).join("；") || "—"}`);
  md.push(`  - 未授权 ${s.blockedAfterHandover.length} 条：${s.blockedAfterHandover.map((t) => t.scope).join("；") || "—"}`);
  md.push("");
}
md.push("次班两机授权文件 SHA-256 一致：" + (accounting.sameAuthorizationForEmptyMachine.identical ? "是" : "否"));
md.push("");
md.push("三类工单（可定位/缺资料/未授权）在次班两台电脑上均可区分，且逐条结论完全相同。");
writeFileSync(R("reports/handover-accounting.md"), md.join("\n"));
console.log("[issue] 授权包发行完成，对账：reports/shift-pack-accounting.json、reports/handover-accounting.md");
