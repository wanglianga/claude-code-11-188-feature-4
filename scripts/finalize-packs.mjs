/**
 * 收尾分版交付包：把验收/计量/班次/更正记录复制进对应单版包，
 * 重算 SHA256SUMS，并生成可领取的 tar.gz；写出 reports/final-pack-artifacts.json。
 * 注意：R1 基线包保持与线上 /R1/ 印出版一致；R1 更正的增量在 corrections/R1-qingshi/，
 * 不直接改写基线包（旧二维码原工单依赖旧哈希映射）。
 */
import { cpSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { listFilesRecursive } from "./pack-io.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R = (p) => join(repoRoot, p);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const DOC_COPIES = [
  ["reports/acceptance-report.json", "acceptance-report.json"],
  ["reports/验收记录.md", "验收记录.md"],
  ["reports/shift-drill.json", "shift-drill.json"],
  ["reports/material-bytes.json", "material-bytes.json"],
  ["reports/material-accounting.md", "material-accounting.md"],
];

const artifacts = [];
for (const release of ["R1", "R2"]) {
  const packName = `repair-maintenance-${release}`;
  const packDir = R(`packs/${packName}`);
  if (!existsSync(packDir)) throw new Error(`缺少包目录 ${packDir}，请先运行 build:packs`);

  for (const [srcRel, destName] of DOC_COPIES) {
    const src = R(srcRel);
    if (existsSync(src)) cpSync(src, join(packDir, destName));
  }
  if (release === "R1" && existsSync(R("reports/correction-r1.json"))) {
    cpSync(R("reports/correction-r1.json"), join(packDir, "correction-r1.json"));
    if (existsSync(R("corrections/R1-qingshi/REFETCH.md"))) {
      cpSync(R("corrections/R1-qingshi/REFETCH.md"), join(packDir, "correction-r1-refetch.md"));
    }
  }

  // 同步该版真实报错工单到包内 errors/（离线值班台“填充真实工单”使用）
  mkdirSync(join(packDir, "errors"), { recursive: true });
  const errorDoc = R(`reports/errors/${release}-error.json`);
  if (existsSync(errorDoc)) cpSync(errorDoc, join(packDir, "errors", `${release}-error.json`));

  // 重算校验和（不含 SHA256SUMS 自身）
  const files = listFilesRecursive(packDir).filter((f) => f.rel !== "SHA256SUMS");
  const sums = files
    .map((f) => `${sha256(readFileSync(f.abs))}  ${f.rel}`)
    .sort()
    .join("\n");
  writeFileSync(join(packDir, "SHA256SUMS"), sums + "\n");

  const dirBytes = files.reduce((s, f) => s + f.size, 0) + statSync(join(packDir, "SHA256SUMS")).size;
  const tarPath = R(`packs/${packName}.tar.gz`);
  if (existsSync(tarPath)) execFileSync("rm", ["-f", tarPath]);
  execFileSync("tar", ["-czf", tarPath, "-C", R("packs"), packName], { stdio: "pipe" });
  const tarBytes = statSync(tarPath).size;
  artifacts.push({ release, packDir: `packs/${packName}`, fileCount: files.length + 1, dirBytes, tarPath: `packs/${packName}.tar.gz`, tarBytes });
  console.log(`[finalize] ${packName}: ${files.length + 1} 文件 / 目录 ${dirBytes} B / tar.gz ${tarBytes} B`);
}

// 柜台班次授权包：复制对账报告、重算校验和并打 tar.gz（断网交接件）。
const COUNTER_PACKS = ["counter-A-shift1", "counter-A-shift2", "counter-B-shift2"];
for (const packName of COUNTER_PACKS) {
  const packDir = R(`packs/${packName}`);
  if (!existsSync(packDir)) {
    console.log(`[finalize] 跳过 ${packName}（尚未运行 issue-packs）`);
    continue;
  }
  for (const [srcRel, destName] of [
    ["reports/shift-drill.json", "shift-drill.json"],
    ["reports/shift-pack-accounting.json", "shift-pack-accounting.json"],
    ["reports/acceptance-report.json", "acceptance-report.json"],
  ]) {
    const src = R(srcRel);
    if (existsSync(src)) cpSync(src, join(packDir, destName));
  }
  const files = listFilesRecursive(packDir).filter((f) => f.rel !== "SHA256SUMS");
  const sums = files.map((f) => `${sha256(readFileSync(f.abs))}  ${f.rel}`).sort().join("\n");
  writeFileSync(join(packDir, "SHA256SUMS"), sums + "\n");
  const dirBytes = files.reduce((s, f) => s + f.size, 0) + statSync(join(packDir, "SHA256SUMS")).size;
  const tarPath = R(`packs/${packName}.tar.gz`);
  if (existsSync(tarPath)) execFileSync("rm", ["-f", tarPath]);
  execFileSync("tar", ["-czf", tarPath, "-C", R("packs"), packName], { stdio: "pipe" });
  const tarBytes = statSync(tarPath).size;
  artifacts.push({ release: packName, packDir: `packs/${packName}`, fileCount: files.length + 1, dirBytes, tarPath: `packs/${packName}.tar.gz`, tarBytes });
  console.log(`[finalize] ${packName}: ${files.length + 1} 文件 / 目录 ${dirBytes} B / tar.gz ${tarBytes} B`);
}

writeFileSync(R("reports/final-pack-artifacts.json"), JSON.stringify({ generatedAt: new Date().toISOString(), artifacts }, null, 2));
console.log("[finalize] 写出 reports/final-pack-artifacts.json");
