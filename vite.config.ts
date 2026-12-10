import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const repoRoot = dirname(fileURLToPath(import.meta.url));

// 构建期选择发行版：R1（旧印出版）或 R2（当前版）。
// 每个发行版是一次独立、可单独重建的 Vite 构建，只打包本版专属营业表。
const release = (process.env.VITE_RELEASE === "R1" ? "R1" : "R2") as "R1" | "R2";
const releaseSlug = release.toLowerCase();
const hoursFile = process.env.VITE_HOURS_FILE
  ? resolve(repoRoot, process.env.VITE_HOURS_FILE)
  : resolve(repoRoot, `data/generated/edition-hours-${releaseSlug}.json`);

export default defineConfig({
  plugins: [react()],
  // 相对基路径：同一份产物可放在 /、/directory/、/R1/、/R2/ 等任意静态前缀下。
  base: "./",
  define: {
    "import.meta.env.VITE_RELEASE": JSON.stringify(release),
  },
  resolve: {
    alias: {
      "@release/hours": resolve(repoRoot, `src/releases/${releaseSlug}/hours.ts`),
      "@edition-hours": hoursFile,
      "@qr-codes": resolve(repoRoot, `src/generated/qr-codes-${releaseSlug}.ts`),
    },
  },
  build: {
    outDir: resolve(repoRoot, process.env.BUILD_OUTDIR || `.build/${release}`),
    emptyOutDir: true,
    // 生成调试映射但不在 JS 末尾写 sourceMappingURL（hidden）：
    // 公开产物中不会出现任何 .map 引用；映射只进入值班维护包。
    sourcemap: "hidden",
    target: "es2020",
  },
});
