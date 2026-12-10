/**
 * 把 .build/<R> 的产物组装成公开静态站点 site/：
 *   site/                 <- R2（根路径入口，自包含副本）
 *   site/directory/       <- R2（带目录前缀的迁移入口，自包含副本）
 *   site/R2/              <- R2（当前版次命名入口，当前 dispatch 二维码）
 *   site/R1/              <- R1（旧二维码印出版入口）
 *   site/dispatch/        <- 服务车打印发行包
 * 公开目录只复制 HTML/JS/CSS/图片等运行产物，绝不复制 *.map；
 * 并写出 reports/build-manifest.json（文件字节/哈希、入口与期望营业文本）。
 */
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = join(repoRoot, "site");
const onlyArg = process.argv.indexOf("--only");
const only = onlyArg >= 0 ? process.argv[onlyArg + 1] : null;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function copyPublicBuild(buildRelease, targetRel) {
  const src = join(repoRoot, ".build", buildRelease);
  const dest = join(siteDir, targetRel);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  // 只复制公开运行所需文件；*.map 一律不进入公开包。
  cpSync(src, dest, {
    recursive: true,
    filter: (source) => !source.endsWith(".map"),
  });
  return dest;
}

// 全量构建时重建 site/；--only <R> 单独重建某一版时只替换该版入口副本，
// 保留另一版已部署入口（两版可各自单独重建、互不影响）。
if (!only) rmSync(siteDir, { recursive: true, force: true });
mkdirSync(siteDir, { recursive: true });

const layout = [];
if (!only || only === "R2") {
  layout.push({ release: "R2", target: "", entry: "/", role: "根路径当前版入口" });
  layout.push({ release: "R2", target: "directory", entry: "/directory/", role: "目录前缀迁移入口" });
  layout.push({ release: "R2", target: "R2", entry: "/R2/", role: "当前版次二维码入口" });
}
if (!only || only === "R1") {
  layout.push({ release: "R1", target: "R1", entry: "/R1/", role: "旧二维码印出版入口" });
}

for (const item of layout) {
  copyPublicBuild(item.release, item.target);
  console.log(`[deploy] ${item.release} -> site/${item.target || "(root)"}  (${item.entry} ${item.role})`);
}

// 打印发行包进入公开站点（只含公开信息与二维码）
const dispatchSrc = join(repoRoot, "dispatch");
if (existsSync(dispatchSrc)) {
  cpSync(dispatchSrc, join(siteDir, "dispatch"), { recursive: true });
}

// 汇总构建清单
const outlets = JSON.parse(readFileSync(join(repoRoot, "data/outlets.json"), "utf8"));
const hoursTables = JSON.parse(readFileSync(join(repoRoot, "data/edition-hours.json"), "utf8"));

function collectFiles(dir) {
  const files = [];
  const walk = (current, rel) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, relPath);
      else {
        const buf = readFileSync(abs);
        files.push({ path: relPath, bytes: buf.length, sha256: sha256(buf) });
      }
    }
  };
  walk(dir, "");
  return files;
}

const releasesMeta = {};
for (const release of ["R1", "R2"]) {
  const buildDir = join(repoRoot, ".build", release);
  if (!existsSync(buildDir)) continue;
  const allBuildFiles = collectFiles(buildDir);
  const mapFiles = allBuildFiles.filter((f) => f.path.endsWith(".map"));
  const publicFiles = allBuildFiles.filter((f) => !f.path.endsWith(".map"));
  releasesMeta[release] = {
    buildDir: relative(repoRoot, buildDir),
    mapFiles: mapFiles.map((f) => ({ path: f.path, bytes: f.bytes })),
    publicBuildBytes: publicFiles.reduce((sum, f) => sum + f.bytes, 0),
    expectedHours: Object.fromEntries(
      outlets.map((o) => [o.id, hoursTables[release].stores[o.id]?.weekday ?? null]),
    ),
    entries: layout.filter((l) => l.release === release).map((l) => ({ target: l.target, entry: l.entry, role: l.role })),
  };
}

// 公开站点安全扫描：不得存在 map / sourceMappingURL / sourcesContent 痕迹
const siteFiles = collectFiles(siteDir);
const mapLeakFiles = siteFiles.filter((f) => f.path.endsWith(".map")).map((f) => f.path);
const sourceMappingRefs = [];
for (const f of siteFiles) {
  if (/\.(js|css|html)$/.test(f.path)) {
    const content = readFileSync(join(siteDir, f.path), "utf8");
    if (content.includes("sourceMappingURL")) sourceMappingRefs.push(f.path);
  }
}
const internalSourceFiles = siteFiles.filter((f) => /\.(ts|tsx|mjs|map)$/.test(f.path)).map((f) => f.path);

const manifest = {
  generatedAt: new Date().toISOString(),
  siteDir: relative(repoRoot, siteDir),
  layout,
  releases: releasesMeta,
  securityScan: {
    mapFilesInSite: mapLeakFiles,
    sourceMappingUrlRefs: sourceMappingRefs,
    internalSourceLikeFiles: internalSourceFiles,
    publicInternalSourceBytes: siteFiles
      .filter((f) => /\.(ts|tsx|map)$/.test(f.path))
      .reduce((s, f) => s + f.bytes, 0),
    publicDebugMapBytes: mapLeakFiles.length
      ? siteFiles.filter((f) => f.path.endsWith(".map")).reduce((s, f) => s + f.bytes, 0)
      : 0,
  },
  siteTotalBytes: siteFiles.reduce((s, f) => s + f.bytes, 0),
  siteFileCount: siteFiles.length,
};
mkdirSync(join(repoRoot, "reports"), { recursive: true });
writeFileSync(join(repoRoot, "reports/build-manifest.json"), JSON.stringify(manifest, null, 2));
console.log(
  `[deploy] site/ 共 ${manifest.siteFileCount} 个文件 / ${manifest.siteTotalBytes} 字节；` +
    `map 泄漏 ${mapLeakFiles.length}，sourceMappingURL 引用 ${sourceMappingRefs.length}，内部源码类文件 ${internalSourceFiles.length}`,
);
if (mapLeakFiles.length || sourceMappingRefs.length || internalSourceFiles.length) {
  console.error("[deploy] 公开包发现内部源码/调试映射，部署失败");
  process.exit(1);
}
