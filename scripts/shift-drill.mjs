/**
 * 两班两机断网演练（题目验收核心）。
 *
 * 物料：
 *  - packs/counter-A-shift1  电脑 A 首班（R1 营业表 + R2 打印）
 *  - packs/counter-A-shift2  同一台电脑 A 次班（新增 R2 营业表、收回 R1 营业表，保留首班遗留）
 *  - packs/counter-B-shift2  空电脑 B 的同一份次班授权
 *
 * 断言：
 *  1. 首班：R1 营业表工单可定位；R2 营业表工单未授权；R2 打印工单可定位；
 *  2. 次班 A：R1 营业表工单未授权（即使 maps/tickets 遗留仍在本机，闸门优先）；
 *     R2 营业表/打印可定位；资料未下发的工单判“缺资料”；
 *  3. 次班 B（空电脑）对同一批回执的逐条结论与 A 完全一致；
 *  4. 三类工单（可定位/缺资料/未授权）在次班两机都能区分；
 *  5. 补齐缺料工单的私有登记后，同一条已发出回执无需改动即变为“可定位”。
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, cpSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePackReceipts } from "./pack-io.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R = (p) => join(repoRoot, p);

const batchDoc = JSON.parse(readFileSync(R("reports/errors/public-receipts.json"), "utf8"));
const texts = batchDoc.receipts.map((r) => r.text);
const ticketIndex = JSON.parse(readFileSync(R("reports/errors/ticket-index.json"), "utf8")).tickets;
const byTicket = new Map(ticketIndex.map((t) => [t.ticket, t]));

function scopeOf(text) {
  const r = JSON.parse(text);
  return `${r.rel}/${r.ent}/${r.area}`;
}

async function evaluatePack(name) {
  const { shiftId, verdicts } = await evaluatePackReceipts(R(`packs/${name}`), texts);
  return { name, shiftId, verdicts: verdicts.map((v) => ({ ticket: v.receipt?.ticket, scope: scopeOf(texts.find((t) => JSON.parse(t).ticket === v.receipt?.ticket) ?? "{}"), state: v.state, reason: v.reason, location: v.lookup?.primary ? `${v.lookup.primary.source}:${v.lookup.primary.line}` : null })) };
}

const schedules = [];
const A1 = await evaluatePack("counter-A-shift1");
const A2 = await evaluatePack("counter-A-shift2");
const B2 = await evaluatePack("counter-B-shift2");

// ---- 首班期望 ----
{
  const checks = [];
  for (const v of A1.verdicts) {
    const t = byTicket.get(v.ticket);
    let expected;
    if (t.release === "R1" && t.area === "hours") expected = "locatable";
    else if (t.release === "R2" && t.area === "print") expected = "locatable";
    else expected = "unauthorized"; // 首班没有 R2 营业表权限
    checks.push({ ...v, expected, pass: v.state === expected });
  }
  const pass = checks.every((c) => c.pass);
  schedules.push({ id: "shift1-counter-A", name: "首班 · 电脑 A（R1 营业表 + R2 打印）", tickets: checks, pass });
}

// ---- 次班 A 期望（含撤权遗留检查）----
{
  const checks = [];
  for (const v of A2.verdicts) {
    const t = byTicket.get(v.ticket);
    let expected;
    if (t.release === "R1" && t.area === "hours") expected = "unauthorized"; // 已收回
    else if (t.issueState === "pending") expected = "missing-materials";
    else expected = "locatable";
    checks.push({ ...v, expected, pass: v.state === expected });
  }
  // 遗留物理检查：A 次班包内 R1 map 与 R1 工单仍在，但结论仍是未授权
  const r1MapLeft = existsSync(R("packs/counter-A-shift2/maps")) &&
    readFileSync(R("packs/counter-A-shift2/SHA256SUMS"), "utf8").includes("maps/") &&
    JSON.stringify(readFileSync(R("packs/counter-A-shift2/pack-manifest.json"), "utf8")).includes("R1");
  const carryOverBlocked = checks.filter((c) => c.ticket && byTicket.get(c.ticket).release === "R1").every((c) => c.state === "unauthorized");
  const pass = checks.every((c) => c.pass) && r1MapLeft && carryOverBlocked;
  schedules.push({
    id: "shift2-counter-A",
    name: "次班 · 同一台电脑 A（增 R2 营业表、收 R1 营业表，首班资料遗留）",
    tickets: checks,
    carryOver: { r1MaterialsStillOnDisk: r1MapLeft, blockedByAuthorization: carryOverBlocked },
    pass,
  });
}

// ---- 次班 B（空电脑）与 A 逐条一致 ----
{
  const checks = [];
  for (let i = 0; i < B2.verdicts.length; i++) {
    const a = A2.verdicts[i];
    const b = B2.verdicts[i];
    checks.push({ ticket: b.ticket, scope: b.scope, stateB: b.state, stateA: a.state, pass: a.state === b.state });
  }
  const states = new Set(B2.verdicts.map((v) => v.state));
  const threeClasses = ["locatable", "missing-materials", "unauthorized"].every((s) => states.has(s));
  const pass = checks.every((c) => c.pass) && threeClasses;
  schedules.push({
    id: "shift2-counter-B",
    name: "次班 · 空电脑 B（同一份次班授权，无任何首班遗留）",
    tickets: checks,
    threeClassesDistinguishable: threeClasses,
    deterministicEqualsA: checks.every((c) => c.pass),
    pass,
  });
}

// ---- 补领沿用：把缺料工单登记补进 A 次班包副本，同一条回执应直接可定位 ----
{
  const refilledDir = R(".work/counter-A-shift2-refilled");
  cpSync(R("packs/counter-A-shift2"), refilledDir, { recursive: true });
  mkdirSync(join(refilledDir, "tickets"), { recursive: true });
  const pending = ticketIndex.filter((t) => t.issueState === "pending");
  for (const t of pending) {
    writeFileSync(join(refilledDir, "tickets", `${t.ticket}.json`), JSON.stringify(t, null, 2));
  }
  const index = JSON.parse(readFileSync(join(refilledDir, "tickets/index.json"), "utf8"));
  writeFileSync(join(refilledDir, "tickets/index.json"), JSON.stringify([...index, ...pending.map((t) => t.ticket)], null, 2));
  const refilled = await evaluatePackReceipts(refilledDir, texts);
  const checks = refilled.verdicts.map((v) => ({ ticket: v.receipt?.ticket, state: v.state, pass: v.state === "locatable" }));
  // 除被撤权的 R1 外，其余全部可定位（含原缺料工单），且回执文本一字未改
  const r1Blocked = refilled.verdicts
    .filter((v) => v.receipt?.rel === "R1")
    .every((v) => v.state === "unauthorized");
  const othersOk = refilled.verdicts
    .filter((v) => v.receipt?.rel !== "R1")
    .every((v) => v.state === "locatable");
  schedules.push({
    id: "refill-reuse-receipt",
    name: "补齐资料后已发出回执直接沿用（无需居民重新复制）",
    tickets: checks,
    r1StillBlocked: r1Blocked,
    pass: r1Blocked && othersOk,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  batchSize: texts.length,
  note: "全部评估在断网目录上本地执行；结论只取决于 authorization/current.json、tickets/ 与 maps/，确定性可重复。",
  schedules,
  overallPass: schedules.every((s) => s.pass),
};
writeFileSync(R("reports/shift-drill.json"), JSON.stringify(report, null, 2));

for (const s of schedules) {
  console.log(`[shift] ${s.name}: ${s.pass ? "PASS" : "FAIL"}`);
  for (const t of s.tickets ?? []) console.log(`        ${t.ticket} ${t.scope ?? ""} -> ${t.state ?? t.stateB} ${t.pass ? "✓" : "✗"}`);
}
if (!report.overallPass) process.exit(1);
console.log("[shift] 写出 reports/shift-drill.json");
