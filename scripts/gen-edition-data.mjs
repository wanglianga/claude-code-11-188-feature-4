/**
 * 从主数据 data/edition-hours.json 派生每个发行版专属的营业表 JSON，
 * 供 Vite 别名 @edition-hours 在构建期只注入该版数据：
 *   data/generated/edition-hours-r1.json （仅 R1 表）
 *   data/generated/edition-hours-r2.json （仅 R2 表）
 * 旧版更正演练 scripts/correct-r1.mjs 会在 .work/ 生成补丁版单表，
 * 并通过 VITE_HOURS_FILE 让补丁构建只使用更正后的 R1 表。
 */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const master = JSON.parse(readFileSync(join(repoRoot, "data/edition-hours.json"), "utf8"));
const outDir = join(repoRoot, "data/generated");
mkdirSync(outDir, { recursive: true });

for (const release of ["R1", "R2"]) {
  const table = master[release];
  if (!table) throw new Error(`data/edition-hours.json 缺少 ${release}`);
  const out = join(outDir, `edition-hours-${release.toLowerCase()}.json`);
  writeFileSync(out, JSON.stringify(table, null, 2) + "\n");
  console.log(`[gen-hours] ${out.replace(repoRoot + "/", "")}（${Object.keys(table.stores).length} 个网点）`);
}
