/**
 * 一键全量构建与验证（README 中的 `npm run verify`）：
 *   1. 构建两版静态发布 + 值班台 + 分版维护包；
 *   2. 启动总部服务器（独立端口 VERIFY_PORT，默认 8137）；
 *   3. 发布验收（真实浏览器遍历全部入口 + 两条报错定位 + 泄露检查 + 值班/离线包 UI）；
 *   4. R1 单网点更正演练（隔离补丁构建 + 重领清单 + R2 隔离）；
 *   5. 两种班次工单演练；
 *   6. 资料量计量；
 *   7. 收尾打包（报告入包 + SHA256SUMS + tar.gz）；
 *   8. 浏览器验证值班台资料计量页。
 * 任一阶段失败则最终退出码非 0。
 */
import { spawnSync, spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const PORT = process.env.VERIFY_PORT || "8137";
const BASE = `http://127.0.0.1:${PORT}`;

const stages = [];
function stage(label, args, env = {}) {
  console.log(`\n########## ${label} ##########`);
  const result = spawnSync(node, args, {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  const ok = result.status === 0;
  stages.push({ label, ok, code: result.status });
  if (!ok) console.error(`[verify] 阶段失败：${label} (exit ${result.status})`);
  return ok;
}

function waitForServer(url, timeoutMs = 15_000) {
  const start = Date.now();
  return new Promise((resolveWait) => {
    const tick = async () => {
      try {
        const res = await fetch(`${url}/healthz`);
        if (res.ok) return resolveWait(true);
      } catch {
        // 未启动
      }
      if (Date.now() - start > timeoutMs) return resolveWait(false);
      setTimeout(tick, 300);
    };
    tick();
  });
}

// 1) 构建
if (!stage("构建：两版发布 + 值班台 + 维护包", [resolve(repoRoot, "scripts/build-all.mjs")])) {
  process.exit(1);
}

// 2) 启动服务器
const server = spawn(node, [resolve(repoRoot, "scripts/server.mjs")], {
  cwd: repoRoot,
  env: { ...process.env, PORT, HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (c) => (serverLog += c));
server.stderr.on("data", (c) => (serverLog += c));

const serverReady = await waitForServer(BASE);
if (!serverReady) {
  console.error("[verify] 服务器未就绪：\n" + serverLog.slice(-2000));
  server.kill("SIGKILL");
  process.exit(1);
}
console.log(`[verify] 总部服务器就绪：${BASE}`);

const shutdown = () => {
  try { server.kill("SIGTERM"); } catch { /* noop */ }
};
process.on("exit", shutdown);

// 3-8) 验证阶段（即使某阶段失败也继续跑完，最后统一汇总）
stage("发布验收（真实浏览器交错入口 + 7 条故障 + 实际剪贴板 + 泄露检查 + UI）", [
  resolve(repoRoot, "scripts/acceptance.mjs"), "--base", BASE,
]);
stage("两班两机柜台授权包发行（含撤权遗留与空电脑同授权）", [
  resolve(repoRoot, "scripts/issue-shift-packs.mjs"),
]);
stage("两机断网三态演练（撤权/缺资料/补领沿用/结论一致）", [
  resolve(repoRoot, "scripts/shift-drill.mjs"),
]);
stage("旧版 R1 单网点更正演练", [resolve(repoRoot, "scripts/correct-r1.mjs")]);
stage("资料量计量", [resolve(repoRoot, "scripts/measure.mjs")]);
stage("收尾打包（报告入包 + tar.gz）", [resolve(repoRoot, "scripts/finalize-packs.mjs")]);
stage("值班台授权与资料页浏览器验证", [
  resolve(repoRoot, "scripts/check-duty-materials.mjs"), "--base", BASE,
]);

shutdown();
await new Promise((r) => setTimeout(r, 800));

console.log("\n================ verify 阶段汇总 ================");
for (const s of stages) console.log(`${s.ok ? "PASS" : "FAIL"}  ${s.label}${s.ok ? "" : ` (exit ${s.code})`}`);
const failed = stages.filter((s) => !s.ok);
if (failed.length) {
  console.error(`[verify] ${failed.length} 个阶段失败`);
  process.exit(1);
}
console.log("[verify] 全部阶段通过。验收记录：reports/验收记录.md；计量：reports/material-accounting.md");
