/** 一键构建全部交付物：两版站点发布 + 值班台 + 分版维护包。 */
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function step(label, cmd, args, env = {}) {
  console.log(`\n########## ${label} ##########`);
  const result = spawnSync(cmd, args, { cwd: repoRoot, env: { ...process.env, ...env }, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`[build-all] 阶段失败：${label} (exit ${result.status})`);
    process.exit(result.status ?? 1);
  }
}

const node = process.execPath;
const viteBin = resolve(repoRoot, "node_modules/vite/bin/vite.js");

step("二维码与两版静态发布（含部署 site/）", node, [resolve(repoRoot, "scripts/build-releases.mjs")]);
step("值班台构建（duty-dist/）", node, [viteBin, "build", "--config", resolve(repoRoot, "duty.vite.config.ts")]);
step("分版维护资料包（maintenance/ 与 packs/）", node, [resolve(repoRoot, "scripts/build-packs.mjs")]);

console.log("\n[build-all] 全部构建完成。下一步：npm start 启动总部服务器，或 npm run verify 全量验收。");
