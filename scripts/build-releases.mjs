/**
 * 可重建的两版静态发布构建：
 *  1. 生成二维码材料（scripts/qr.mjs）；
 *  2. 分别以 VITE_RELEASE=R1 / R2 独立执行 Vite 构建（含 hidden sourcemap）；
 *  3. 部署为 site/ 下的自包含入口副本（根 /、/directory/、/R1/、/R2/）。
 * 任一版可单独重建：`VITE_RELEASE=R1 node scripts/build-releases.mjs --only R1`
 * 或直接 `npm run build:releases` 重建两版。
 */
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const onlyArg = process.argv.indexOf("--only");
const only = onlyArg >= 0 ? process.argv[onlyArg + 1] : null;
const releases = only ? [only] : ["R1", "R2"];

function run(cmd, args, env = {}) {
  const result = spawnSync(cmd, args, {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// 1) 二维码与生成模块（两版共用）
run(process.execPath, [resolve(repoRoot, "scripts/qr.mjs")]);

// 1b) 派生每版专属营业表 JSON（构建期按版注入）
run(process.execPath, [resolve(repoRoot, "scripts/gen-edition-data.mjs")]);

// 2) 两版各自独立构建
const viteBin = resolve(repoRoot, "node_modules/vite/bin/vite.js");
for (const release of releases) {
  console.log(`\n=== 构建发行版 ${release} ===`);
  run(process.execPath, [viteBin, "build", "--config", resolve(repoRoot, "vite.config.ts")], {
    VITE_RELEASE: release,
  });
}

// 3) 部署公开站点布局
run(process.execPath, [resolve(repoRoot, "scripts/deploy-site.mjs"), ...(only ? ["--only", only] : [])]);

console.log("\n[build-releases] 完成：", releases.join(", "));
