/**
 * 资料量计量（题目要求的三组数字，全部来自实际文件字节）：
 *  A. 柜台领走“单版”维护资料的资料量：packs/repair-maintenance-R1、R2 目录字节与文件数；
 *  B. 总部同时留存“两版”的总量：maintenance/ 下 R1+R2 全部字节；
 *  C. 旧版 R1 更正一个网点后柜台须重新领用的内容：读取 reports/correction-r1.json 的变更清单。
 * 同时按“两版共有查询模块 / 各自营业表 / 调试映射 / 值班台 / 工具文档 / 工单”分类统计。
 * 产出 reports/material-bytes.json 与 reports/material-accounting.md。
 */
import { writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { listFilesRecursive } from "./pack-io.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R = (p) => join(repoRoot, p);

const fmt = (n) => {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};

function treeStats(dir) {
  const files = listFilesRecursive(dir);
  return { bytes: files.reduce((s, f) => s + f.size, 0), count: files.length, files };
}

function tarSize(tarPath) {
  if (!existsSync(tarPath)) return null;
  return statSync(tarPath).size;
}

/** 把包内文件按资料角色分类（依据 pack-manifest 的 chunk 角色与目录约定）。 */
function categorizePack(release) {
  const packDir = R(`packs/repair-maintenance-${release}`);
  const manifest = JSON.parse(readFileSync(join(packDir, "pack-manifest.json"), "utf8"));
  const stats = treeStats(packDir);
  const categories = new Map();
  const add = (role, bytes, note = "") => {
    const cur = categories.get(role) ?? { role, bytes: 0, count: 0, note };
    cur.bytes += bytes;
    cur.count += 1;
    if (note) cur.note = note;
    categories.set(role, cur);
  };

  const mapRoleByFile = new Map();
  for (const chunk of manifest.chunks) {
    const mapName = chunk.mapFile.split("/").pop();
    mapRoleByFile.set(mapName, chunk.role);
    // map 字节
    const mapAbs = join(packDir, chunk.mapFile);
    if (existsSync(mapAbs)) add(`调试映射 · ${chunk.role}`, statSync(mapAbs).size, chunk.module ?? "");
    // 对应公开产物 chunk 不在维护包内（map 内已含 sourcesContent），不计公开 JS
  }

  for (const f of stats.files) {
    const rel = f.rel;
    if (rel.startsWith("maps/")) continue; // 已按 chunk 角色归类
    if (rel === "index.html" || rel.startsWith("assets/duty-")) add("值班台离线界面（React 构建）", f.size);
    else if (rel === "serve-pack.mjs") add("离线启动工具（零依赖 Node）", f.size);
    else if (rel.startsWith("README")) add("离线查错说明", f.size);
    else if (rel === "SHA256SUMS") add("校验和清单", f.size);
    else if (rel.startsWith("tickets/")) add("私有工单登记（含堆栈，维护回查用）", f.size);
    else if (rel.startsWith("authorization/")) add("班次授权清单（权限闸门）", f.size);
    else if (rel.startsWith("receipts/")) add("公开回执批次（公开件，零私有字段）", f.size);
    else if (rel.startsWith("errors/")) add("本版真实报错工单", f.size);
    else if (rel === "src/catalog/query.ts") add("两版共有查询模块源码", f.size, "版次识别/路由/二维码/回执");
    else if (rel === "data/outlets.json") add("两版共有网点资料", f.size);
    else if (rel.startsWith(`src/releases/${release.toLowerCase()}/`)) add(`${release} 专属营业表源码`, f.size);
    else if (rel.startsWith("data/generated/edition-hours-")) add(`${release} 专属营业表数据`, f.size);
    else if (rel.startsWith("src/print/")) add("两版共有柜台打印模块源码", f.size);
    else if (rel.startsWith("src/duty/") || rel.startsWith("src/shared/")) add("值班台/查错核心源码快照", f.size);
    else if (rel.startsWith("src/generated/")) add("本版二维码生成模块源码", f.size);
    else if (rel.startsWith("src/")) add("应用入口与样式源码快照", f.size);
    else if (rel.startsWith("data/")) add("数据快照（主营业表/更正定义）", f.size);
    else if (rel.endsWith(".json") && ["acceptance-report.json", "material-bytes.json", "shift-drill.json", "correction-r1.json", "final-pack-artifacts.json"].includes(rel)) {
      add("验收/计量记录（随包留存）", f.size);
    } else add("其他包内文件", f.size);
  }

  const materialBytes = [...categories.values()]
    .filter((c) => !c.role.startsWith("验收/计量记录"))
    .reduce((s, c) => s + c.bytes, 0);

  return {
    release,
    packDir: `packs/repair-maintenance-${release}`,
    packDirBytes: stats.bytes,
    fileCount: stats.count,
    packTarBytes: tarSize(R(`packs/repair-maintenance-${release}.tar.gz`)),
    materialBytes,
    categories: [...categories.values()].sort((a, b) => b.bytes - a.bytes),
    sharedQuerySourceBytes: manifest.sharedQueryModule?.bytes ?? null,
    editionHoursThrowLine: manifest.editionHoursTable?.throwLine ?? null,
  };
}

const packs = ["R1", "R2"].map(categorizePack);
const maintenanceStats = treeStats(R("maintenance"));
const hqR1 = treeStats(R("maintenance/R1"));
const hqR2 = treeStats(R("maintenance/R2"));
const hqTarTotal = packs.reduce((s, p) => s + (p.packTarBytes ?? 0), 0);

// 柜台班次授权包（断网交接件）计量
const counterPackNames = ["counter-A-shift1", "counter-A-shift2", "counter-B-shift2"];
const counterPacks = counterPackNames
  .filter((name) => existsSync(R(`packs/${name}`)))
  .map((name) => {
    const stats = treeStats(R(`packs/${name}`));
    const manifest = JSON.parse(readFileSync(R(`packs/${name}/pack-manifest.json`), "utf8"));
    return {
      name,
      machine: manifest.machine,
      shiftId: manifest.shiftId,
      bytes: stats.bytes,
      fileCount: stats.count,
      ticketCount: (manifest.ticketFiles ?? []).length,
      pendingCount: (manifest.pendingTickets ?? []).length,
      mapCount: (manifest.mapFiles ?? []).length,
      includedReleases: manifest.includedReleases,
      tarBytes: tarSize(R(`packs/${name}.tar.gz`)),
    };
  });

const sharedQueryFile = R("src/catalog/query.ts");
const sharedQueryBytes = statSync(sharedQueryFile).size;
const outletsBytes = statSync(R("data/outlets.json")).size;
const r1HoursBytes = statSync(R("src/releases/r1/hours.ts")).size;
const r2HoursBytes = statSync(R("src/releases/r2/hours.ts")).size;
const r1TableJsonBytes = statSync(R("data/generated/edition-hours-r1.json")).size;
const r2TableJsonBytes = statSync(R("data/generated/edition-hours-r2.json")).size;

let correction = null;
const correctionPath = R("reports/correction-r1.json");
if (existsSync(correctionPath)) correction = JSON.parse(readFileSync(correctionPath, "utf8"));

const material = {
  generatedAt: new Date().toISOString(),
  definitions: {
    singleEditionPack: "柜台从总部领走的某一版离线维护包目录字节（maps+源码快照+值班台+工具+工单）",
    hqTotal: "总部 maintenance/ 下 R1 与 R2 两版维护资料留存总量",
    refetch: "旧版 R1 更正一个网点后，柜台为恢复该版查错所须重新领用的变更文件字节合计",
  },
  packs,
  counterPacks,
  hq: {
    maintenanceRoot: "maintenance/",
    totalBytes: maintenanceStats.bytes,
    totalFileCount: maintenanceStats.count,
    R1Bytes: hqR1.bytes,
    R1FileCount: hqR1.count,
    R2Bytes: hqR2.bytes,
    R2FileCount: hqR2.count,
    twoTarGzTotalBytes: hqTarTotal || null,
  },
  sharedModules: {
    queryModule: { path: "src/catalog/query.ts", bytes: sharedQueryBytes, note: "两版构建共用同一份查询模块源码" },
    outletsData: { path: "data/outlets.json", bytes: outletsBytes },
    r1HoursSource: { path: "src/releases/r1/hours.ts", bytes: r1HoursBytes },
    r2HoursSource: { path: "src/releases/r2/hours.ts", bytes: r2HoursBytes },
    r1TableData: { path: "data/generated/edition-hours-r1.json", bytes: r1TableJsonBytes },
    r2TableData: { path: "data/generated/edition-hours-r2.json", bytes: r2TableJsonBytes },
  },
  correction: correction
    ? {
        ticket: correction.ticket,
        release: correction.release,
        outletId: correction.outletId,
        refetchTotalBytes: correction.refetchTotalBytes,
        refetchFileCount: correction.refetchFiles?.length ?? 0,
        refetchFiles: correction.refetchFiles,
        r2Unaffected: correction.r2Unaffected,
      }
    : null,
  relationships: {
    note: "两版包各自内含一份共有查询模块的源码与 app-index 映射（离线自包含所需）；但权威源码只有 src/catalog/query.ts 一份。R1 更正只改变 R1 营业表 chunk 及其引用它的 R1 入口 chunk/map，R2 包与 R2 工单定位不受影响。",
    r1PackVsR2PackDifference: packs[0].packDirBytes - packs[1].packDirBytes,
  },
};

writeFileSync(R("reports/material-bytes.json"), JSON.stringify(material, null, 2));

// 同时生成 Markdown 计量说明
const md = [];
md.push("# 维修网点目录 · 维护资料量计量报告");
md.push("");
md.push(`生成时间：${material.generatedAt}`);
md.push("");
md.push("## 1. 柜台领走单版资料量（离线维护包）");
md.push("");
md.push("| 版次 | 包目录字节 | 文件数 | tar.gz 交付字节 | 其中维护材料字节 |");
md.push("| --- | ---: | ---: | ---: | ---: |");
for (const p of packs) {
  md.push(`| ${p.release}（${p.release === "R1" ? "旧印出版" : "当前版"}） | ${fmt(p.packDirBytes)}（${p.packDirBytes} B） | ${p.fileCount} | ${p.packTarBytes == null ? "未打包" : fmt(p.packTarBytes)} | ${fmt(p.materialBytes)} |`);
}
md.push("");
md.push("单版包内分类字节：");
for (const p of packs) {
  md.push(`\n### ${p.release}`);
  md.push("");
  md.push("| 资料角色 | 字节 | 文件数 |");
  md.push("| --- | ---: | ---: |");
  for (const c of p.categories) md.push(`| ${c.role}${c.note ? `（${c.note}）` : ""} | ${fmt(c.bytes)} | ${c.count} |`);
}
md.push("");
md.push("## 2. 柜台班次授权包（断网交接件）");
md.push("");
md.push("| 授权包 | 电脑 | 班次 | 文件数 | 目录字节 | 私有工单 | 待发(缺资料) | map |");
md.push("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |");
for (const p of counterPacks) {
  md.push(`| ${p.name} | ${p.machine} | ${p.shiftId} | ${p.fileCount} | ${fmt(p.bytes)}（${p.bytes} B） | ${p.ticketCount} | ${p.pendingCount} | ${p.mapCount} |`);
}
md.push("");
md.push("## 3. 总部同时留存两版的总量");
md.push("");
md.push(`- \`maintenance/\` 合计：**${fmt(material.hq.totalBytes)}**（${material.hq.totalFileCount} 个文件）`);
md.push(`  - R1 维护资料：${fmt(material.hq.R1Bytes)}（${material.hq.R1FileCount} 文件）`);
md.push(`  - R2 维护资料：${fmt(material.hq.R2Bytes)}（${material.hq.R2FileCount} 文件）`);
md.push(`- 两个单版 tar.gz 分发包合计：${material.hq.twoTarGzTotalBytes == null ? "（由 finalize-packs 生成）" : fmt(material.hq.twoTarGzTotalBytes)}`);
md.push("");
md.push("## 4. 两版共有查询模块与各自营业表（源模块口径）");
md.push("");
md.push("| 模块 | 路径 | 字节 | 归属 |");
md.push("| --- | --- | ---: | --- |");
md.push(`| 共有查询模块 | \`src/catalog/query.ts\` | ${fmt(sharedQueryBytes)} | 两版共用 |`);
md.push(`| 共有网点资料 | \`data/outlets.json\` | ${fmt(outletsBytes)} | 两版共用 |`);
md.push(`| R1 专属营业表源码 | \`src/releases/r1/hours.ts\` | ${fmt(r1HoursBytes)} | R1 |`);
md.push(`| R2 专属营业表源码 | \`src/releases/r2/hours.ts\` | ${fmt(r2HoursBytes)} | R2 |`);
md.push(`| R1 营业表数据 | \`data/generated/edition-hours-r1.json\` | ${fmt(r1TableJsonBytes)} | R1 |`);
md.push(`| R2 营业表数据 | \`data/generated/edition-hours-r2.json\` | ${fmt(r2TableJsonBytes)} | R2 |`);
md.push("");
md.push("## 5. 旧版 R1 更正一个网点后，柜台须重新领用的内容");
md.push("");
if (correction) {
  md.push(`- 更正工单：${correction.ticket}`);
  md.push(`- 更正对象：${correction.outletName}（${correction.outletId}）\`${correction.field}\`：${correction.from} → ${correction.to}`);
  md.push(`- 须重新领用文件：**${correction.refetchFileCount} 个，合计 ${fmt(correction.refetchTotalBytes)}（${correction.refetchTotalBytes} B）**`);
  md.push("");
  md.push("| 须重新领用文件 | 字节 | 原因 |");
  md.push("| --- | ---: | --- |");
  for (const f of correction.refetchFiles) md.push(`| \`${f.path}\` | ${fmt(f.bytes)} | ${f.reason} |`);
  md.push("");
  md.push(`- R2 原工单隔离验证：${correction.r2Unaffected?.pass ? "✅ 通过" : "❌ 失败"} —— ${correction.r2Unaffected?.detail ?? ""}`);
} else {
  md.push("（尚未运行 scripts/correct-r1.mjs，运行 `npm run correct-r1` 后生成。）");
}
md.push("");
md.push("## 6. 结论口径");
md.push("");
md.push("- 偏远柜台只领走一个版次的维护包即可离线处理该版报错；单版资料量见第 1 节。");
md.push("- 总部同时保留 R1、R2 两版维护资料，总量见第 2 节；两版的共有查询模块在源码层面只维护一份。");
md.push("- 只更正旧版 R1 一个网点时，柜台只需重新领用第 4 节列出的 R1 变更映射/清单；R2 维护资料与 R2 原工单的离线定位不受影响（见 shift-drill 报告）。");
md.push("");
writeFileSync(R("reports/material-accounting.md"), md.join("\n"));

console.log(`[measure] R1 单版包 ${fmt(packs[0].packDirBytes)} / tar ${packs[0].packTarBytes ?? "—"}；R2 单版包 ${fmt(packs[1].packDirBytes)} / tar ${packs[1].packTarBytes ?? "—"}`);
console.log(`[measure] 总部两版总量 ${fmt(material.hq.totalBytes)}；更正重领 ${correction ? fmt(correction.refetchTotalBytes) : "未运行"}`);
console.log("[measure] 写出 reports/material-bytes.json 与 reports/material-accounting.md");
