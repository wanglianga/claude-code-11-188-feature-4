/**
 * 按版次组装值班维护资料（母版）：
 *   maintenance/R1/、maintenance/R2/ —— 总部留存的两版维护母版
 *     （maps 隐藏映射 + src/data 快照 + tickets 私有工单登记 + authorization 授权目录 + 清单）；
 *   packs/repair-maintenance-R1/、packs/repair-maintenance-R2/ —— 分版全量母包，
 *     内含值班台与零依赖服务器，是柜台分版/分入口授权包的发行来源。
 *
 * 柜台真正带走出勤的“按班次授权包”由 scripts/issue-shift-packs.mjs 在验收捕获
 * 真实工单之后组装（packs/counter-A-shift1、counter-A-shift2、counter-B-shift2）。
 *
 * 公开站点 site/ 不含任何 map/source；维护资料只在本脚本产物中。
 */
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const rmLoud = (p) => rmSync(p, { recursive: true, force: true });

function copyDir(src, dest) {
  if (!existsSync(src)) throw new Error(`缺少目录 ${src}，请先运行构建`);
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
}

function shaManifest(rootDir, relPaths) {
  const out = {};
  for (const rel of relPaths) {
    const abs = join(rootDir, rel);
    if (existsSync(abs)) out[rel] = sha256(readFileSync(abs));
  }
  return out;
}

/** 在源码中找到诊断 throw 的行号（与验收断言对照）。 */
function findThrowLine(sourceRel) {
  const content = readFileSync(join(repoRoot, sourceRel), "utf8");
  const lines = content.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.includes("throw new Error(`["));
  return idx >= 0 ? idx + 1 : null;
}

function classifyMap(map, release) {
  const sources = (map.sources ?? []).map((s) => s.replace(/\\/g, "/"));
  const joined = sources.join("\n");
  if (joined.includes(`src/releases/${release.toLowerCase()}/hours.ts`)) {
    return { kind: "edition-hours", module: `src/releases/${release.toLowerCase()}/hours.ts`, role: `${release} 专属营业表（版次差异所在）` };
  }
  if (joined.includes("src/print/hours.ts")) {
    return { kind: "shared-print", module: "src/print/hours.ts", role: "两版共有的柜台打印模块" };
  }
  if (joined.includes("src/App.tsx")) {
    return { kind: "app-index", module: "src/App.tsx", role: "应用入口 + 两版共有查询模块（catalog/query.ts 已打包在内）" };
  }
  return { kind: "other", module: sources[0] ?? null, role: "其他 chunk" };
}

const PACK_README = (release) => `# ${release} 版维修网点维护资料（分版母包）

本包只对应发行版 **${release}**，是总部发行、柜台按班次领用的资料母版。
柜台实际出勤带走的授权包（按“版次×区域×入口”授权）由总部从本母包裁剪组装。

## 包内内容

- \`pack-manifest.json\`：版次、chunk 与 sourcemap 的对应关系、期望源码行号。
- \`maps/\`：该版构建的隐藏 sourcemap（含 sourcesContent），仅用于查错，不属于公开交付内容。
- \`tickets/\`：私有工单登记（按工单编号保存完整堆栈与复现信息），不含居民门牌号。
- \`authorization/\`：授权清单目录；\`current.json\` 是本机当前班次的唯一权限闸门。
- \`src/\`、\`data/\`：该版源码与营业表快照（与构建映射一致），\`sources.json\` 为 SHA-256 清单。
- \`index.html\` + \`assets/\`：值班台（离线查错界面，与总部 /duty/ 同一份构建）。
- \`serve-pack.mjs\`：零依赖本地静态服务器。

## 离线使用

1. 进入本目录（无需联网、无需 npm install）。
2. \`node serve-pack.mjs . 8811\`，浏览器打开 http://127.0.0.1:8811/ 。
3. 在“离线查错”页粘贴居民交来的公开故障回执（≤512 字节），逐条得到三态结论：
   可定位 / 缺资料 / 未授权。

## 授权纪律

- 是否可查完全以 \`authorization/current.json\` 为准；撤权后即使旧 map 仍在本机，
  相关工单也一律判定“未授权”。
- 版次不匹配时不会把堆栈映射到不相干文件，而是提示领用对应版资料。
`;

function buildEdition(release) {
  const buildDir = join(repoRoot, ".build", release);
  const maintDir = join(repoRoot, "maintenance", release);
  const packDir = join(repoRoot, "packs", `repair-maintenance-${release}`);
  rmLoud(maintDir);
  rmLoud(packDir);
  mkdirSync(join(maintDir, "maps"), { recursive: true });
  mkdirSync(join(maintDir, "tickets"), { recursive: true });
  mkdirSync(join(maintDir, "authorization"), { recursive: true });
  mkdirSync(join(packDir, "maps"), { recursive: true });
  mkdirSync(join(packDir, "tickets"), { recursive: true });
  mkdirSync(join(packDir, "authorization"), { recursive: true });

  // 1) maps
  const mapNames = readdirSync(join(buildDir, "assets")).filter((n) => n.endsWith(".map"));
  const chunks = [];
  for (const name of mapNames) {
    const mapPath = join(buildDir, "assets", name);
    const map = JSON.parse(readFileSync(mapPath, "utf8"));
    const mapBytes = readFileSync(mapPath).length;
    cpSync(mapPath, join(maintDir, "maps", name));
    const cls = classifyMap(map, release);
    chunks.push({
      ...cls,
      jsChunk: map.file ?? name.replace(/\.map$/, ""),
      mapFile: `maps/${name}`,
      mapBytes,
      sources: (map.sources ?? []).map((s) => s.replace(/\\/g, "/")),
    });
  }

  // 2) 源码与数据快照
  copyDir(join(repoRoot, "src"), join(maintDir, "src"));
  copyDir(join(repoRoot, "data"), join(maintDir, "data"));
  const sourceRels = [];
  const walkRels = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walkRels(abs, rel);
      else sourceRels.push(rel);
    }
  };
  walkRels(join(maintDir, "src"), "src");
  walkRels(join(maintDir, "data"), "data");
  writeFileSync(join(maintDir, "sources.json"), JSON.stringify(shaManifest(maintDir, sourceRels), null, 2));

  // 3) 期望定位行号与清单
  const throwLine = findThrowLine(`src/releases/${release.toLowerCase()}/hours.ts`);
  const manifest = {
    pack: `repair-maintenance-${release}`,
    release,
    editionLabel: release === "R1" ? "旧版（柜台印出版次）" : "当前版",
    builtAt: new Date().toISOString(),
    repoRootHint: "构建机源码路径；映射按 src/ 相对路径归一化展示",
    publicEntry: release === "R1" ? "/R1/" : ["/", "/directory/", "/R2/"],
    entryKinds: release === "R1" ? ["R1"] : ["root", "directory", "R2"],
    sharedQueryModule: {
      source: "src/catalog/query.ts",
      bytes: readFileSync(join(repoRoot, "src/catalog/query.ts")).length,
      sha256: sha256(readFileSync(join(repoRoot, "src/catalog/query.ts"))),
      note: "两版共有查询模块（版次识别/哈希路由/二维码载荷/公开回执构造），已打包进 app-index chunk",
    },
    sharedOutletsData: {
      source: "data/outlets.json",
      bytes: readFileSync(join(repoRoot, "data/outlets.json")).length,
      sha256: sha256(readFileSync(join(repoRoot, "data/outlets.json"))),
    },
    editionHoursTable: {
      source: `src/releases/${release.toLowerCase()}/hours.ts`,
      data: "data/edition-hours.json",
      throwLine,
      marker: `[${release}]`,
    },
    chunks,
  };
  writeFileSync(join(maintDir, "pack-manifest.json"), JSON.stringify(manifest, null, 2));

  // 4) 授权留档（两班清单都存档；母版当前授权为总部全量，实际柜台包由 issue-shift-packs 裁剪）
  for (const shift of ["shift-1", "shift-2"]) {
    cpSync(
      join(repoRoot, "data/authorization", `${shift}.json`),
      join(maintDir, "authorization", `${shift}.json`),
    );
  }
  const hqAuth = {
    shiftId: "headquarters-full",
    label: "总部全量留存（两版资料齐全）",
    issuedAt: new Date().toISOString(),
    grants: [
      { release: "R1", area: "hours", entries: ["R1"] },
      { release: "R1", area: "print", entries: ["R1"] },
      { release: "R2", area: "hours", entries: ["root", "directory", "R2"] },
      { release: "R2", area: "print", entries: ["root", "directory", "R2"] },
    ],
    revoked: [],
  };
  writeFileSync(join(maintDir, "authorization", "current.json"), JSON.stringify(hqAuth, null, 2));

  // 5) 组装分版全量母包
  cpSync(join(maintDir, "maps"), join(packDir, "maps"), { recursive: true });
  cpSync(join(maintDir, "src"), join(packDir, "src"), { recursive: true });
  cpSync(join(maintDir, "data"), join(packDir, "data"), { recursive: true });
  cpSync(join(maintDir, "sources.json"), join(packDir, "sources.json"));
  cpSync(join(maintDir, "pack-manifest.json"), join(packDir, "pack-manifest.json"));
  cpSync(join(maintDir, "authorization"), join(packDir, "authorization"), { recursive: true });

  // 值班台构建作为离线查错界面（duty.html 产物改名为 index.html）
  const dutyDist = join(repoRoot, "duty-dist");
  if (!existsSync(join(dutyDist, "index.html")) && existsSync(join(dutyDist, "duty.html"))) {
    cpSync(join(dutyDist, "duty.html"), join(dutyDist, "index.html"));
  }
  copyDir(dutyDist, packDir);
  rmSync(join(packDir, "duty.html"), { force: true });

  cpSync(join(repoRoot, "scripts/serve-pack.mjs"), join(packDir, "serve-pack.mjs"));
  writeFileSync(join(packDir, "README-离线查错.md"), PACK_README(release));

  const packFiles = [];
  const walkPack = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walkPack(abs, rel);
      else packFiles.push({ rel, abs });
    }
  };
  walkPack(packDir, "");
  const sums = packFiles
    .map(({ rel, abs }) => `${sha256(readFileSync(abs))}  ${rel}`)
    .sort()
    .join("\n");
  writeFileSync(join(packDir, "SHA256SUMS"), sums + "\n");

  const totalBytes = packFiles.reduce((s, f) => s + readFileSync(f.abs).length, 0);
  console.log(`[packs] ${release}: maintenance/${release} + packs/repair-maintenance-${release}（${packFiles.length} 文件 / ${totalBytes} 字节；throw 行 ${throwLine}）`);
  return { release, packDir, maintDir, fileCount: packFiles.length, totalBytes, throwLine };
}

const results = ["R1", "R2"].map(buildEdition);
writeFileSync(
  join(repoRoot, "reports", "pack-build.json"),
  JSON.stringify({ builtAt: new Date().toISOString(), packs: results.map(({ release, fileCount, totalBytes, throwLine }) => ({ release, fileCount, totalBytes, throwLine })) }, null, 2),
);
console.log("[packs] 两版维护母版/母包组装完成（柜台班次授权包待 issue-shift-packs 生成）");
