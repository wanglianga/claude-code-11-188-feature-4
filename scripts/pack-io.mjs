/**
 * Node 侧维护包/授权目录读取助手（浏览器端不使用本文件）。
 *
 * 目录约定（离线授权包）：
 *   authorization/current.json   当前班次授权清单（唯一闸门；撤权以清单为准）
 *   authorization/shift-1.json、shift-2.json  历次授权留档（只供对账，不授予权限）
 *   tickets/*.json               私有工单登记（按 ticket 文件名；含完整堆栈与复现信息）
 *   maps/*.map                   隐藏 sourcemap（含 sourcesContent）
 *   pack-manifest.json           包清单（版次、chunk、资料指纹）
 */
import { readdirSync, statSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createMapIndex,
  resolveStackWithIndex,
  evaluateBatch,
  normalizeAuthorization,
  SUPPORTED_RELEASES,
  SUPPORTED_AREAS,
} from "../src/shared/lookup-core.mjs";

export async function readPackManifest(packDir) {
  const manifestPath = join(packDir, "pack-manifest.json");
  if (!existsSync(manifestPath)) return null;
  return JSON.parse(await readFile(manifestPath, "utf8"));
}

/** 读取目录下全部 *.map 并构建索引。 */
export async function loadMapIndex(mapsDir) {
  const entries = [];
  if (existsSync(mapsDir)) {
    const names = (await readdir(mapsDir)).filter((n) => n.endsWith(".map"));
    for (const name of names) {
      const mapPath = join(mapsDir, name);
      const map = JSON.parse(await readFile(mapPath, "utf8"));
      entries.push({
        mapPath,
        mapFileName: name,
        chunkFile: map.file ?? name.replace(/\.map$/, ""),
        map,
      });
    }
  }
  return createMapIndex(entries);
}

/** 读取 tickets/ 下全部私有工单登记，返回 ticket -> 记录 的索引。 */
export function loadTicketIndex(packDir) {
  const index = new Map();
  const dir = join(packDir, "tickets");
  if (!existsSync(dir)) return index;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const record = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (record?.ticket) index.set(record.ticket, record);
  }
  return index;
}

/** 读取本机当前班次授权清单（authorization/current.json）。 */
export function loadAuthorization(packDir) {
  const path = join(packDir, "authorization", "current.json");
  if (!existsSync(path)) return { shiftId: "none", grants: [], revoked: [] };
  return JSON.parse(readFileSync(path, "utf8"));
}

/** 构造总部全量授权（两版两区域全部入口）；仅总部在线模式使用。 */
export function headquartersAuthorization() {
  const allEntries = ["root", "directory", "R1", "R2"];
  return {
    shiftId: "headquarters-full",
    label: "总部全量留存（两版资料齐全）",
    grants: SUPPORTED_RELEASES.flatMap((release) =>
      SUPPORTED_AREAS.map((area) => ({ release, area, entries: allEntries })),
    ),
    revoked: [],
  };
}

/** 离线授权包：对一批公开回执做三态评估（逐条独立、确定性）。 */
export async function evaluatePackReceipts(packDir, receiptTexts) {
  const manifest = await readPackManifest(packDir);
  const authDoc = loadAuthorization(packDir);
  const ticketIndex = loadTicketIndex(packDir);
  const mapIndex = await loadMapIndex(join(packDir, "maps"));
  const context = {
    authDoc,
    ticketIndex,
    mapIndex,
    packReleases: manifest?.release ? [manifest.release] : [],
  };
  const verdicts = evaluateBatch(receiptTexts, context);
  return {
    packDir,
    shiftId: authDoc.shiftId,
    authIndex: normalizeAuthorization(authDoc),
    verdicts,
  };
}

/** 单条评估的便捷封装。 */
export async function evaluatePackReceipt(packDir, receiptText) {
  const { verdicts } = await evaluatePackReceipts(packDir, [receiptText]);
  return verdicts[0];
}

/**
 * 针对单个版次维护包解析私有堆栈文本（维护员私有回查通道）。
 * 与公开回执的区别：输入本身就是含堆栈的私有工单登记，不经过授权闸门，
 * 但仍做版次一致性校验，绝不跨版强行映射。
 */
export async function resolveAgainstPack(packDir, text, options = {}) {
  const manifest = await readPackManifest(packDir);
  const packRelease = options.packRelease ?? manifest?.release ?? null;
  const index = await loadMapIndex(join(packDir, "maps"));
  const stackText = extractStackText(text);
  const result = resolveStackWithIndex(stackText, index, { packRelease });
  if (!result.resolved && manifest) {
    result.packInfo = { pack: manifest.pack, release: manifest.release, chunks: manifest.chunks?.length ?? 0 };
  }
  return result;
}

/** 总部留存两版：合并 maintenance/R1 与 maintenance/R2 的映射后解析私有堆栈。 */
export async function resolveAgainstHeadquarters(maintenanceRoot, text) {
  const { detectReleaseInText } = await import("../src/shared/lookup-core.mjs");
  const errorRelease = detectReleaseInText(text);
  const entries = [];
  for (const release of ["R1", "R2"]) {
    const mapsDir = join(maintenanceRoot, release, "maps");
    if (!existsSync(mapsDir)) continue;
    for (const name of (await readdir(mapsDir)).filter((n) => n.endsWith(".map"))) {
      const mapPath = join(mapsDir, name);
      const map = JSON.parse(await readFile(mapPath, "utf8"));
      entries.push({ mapPath, mapFileName: name, chunkFile: map.file ?? name.replace(/\.map$/, ""), map });
    }
  }
  const index = await createMapIndex(entries);
  const result = resolveStackWithIndex(extractStackText(text), index, { packRelease: errorRelease });
  if (!result.resolved && errorRelease && !existsSync(join(maintenanceRoot, errorRelease, "maps"))) {
    result.missingPack = errorRelease;
  }
  return result;
}

/** 总部全量模式对公开回执做三态评估（两版工单登记 + 两版 map 都在本机）。 */
export async function evaluateAtHeadquarters(maintenanceRoot, receiptTexts) {
  const ticketIndex = new Map();
  const mapEntries = [];
  for (const release of ["R1", "R2"]) {
    const relDir = join(maintenanceRoot, release);
    for (const record of loadTicketIndex(relDir).values()) ticketIndex.set(record.ticket, record);
    const mapsDir = join(relDir, "maps");
    if (!existsSync(mapsDir)) continue;
    for (const name of (await readdir(mapsDir)).filter((n) => n.endsWith(".map"))) {
      const mapPath = join(mapsDir, name);
      const map = JSON.parse(await readFile(mapPath, "utf8"));
      mapEntries.push({ mapPath, mapFileName: name, chunkFile: map.file ?? name.replace(/\.map$/, ""), map });
    }
  }
  const mapIndex = await createMapIndex(mapEntries);
  const context = {
    authDoc: headquartersAuthorization(),
    ticketIndex,
    mapIndex,
    packReleases: [],
  };
  return evaluateBatch(receiptTexts, context);
}

function extractStackText(text) {
  if (typeof text !== "string") return String(text ?? "");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.stack === "string") return parsed.stack;
    if (parsed && typeof parsed.details === "string") return parsed.details;
    if (parsed?.receipt && typeof parsed.receipt.stack === "string") return parsed.receipt.stack;
  } catch {
    // 原始堆栈
  }
  return text;
}

/** 递归列出目录下全部文件（同步，供字节计量/打包使用）。 */
export function listFilesRecursive(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  const walk = (current, relPrefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else out.push({ abs, rel, size: statSync(abs).size });
    }
  };
  walk(dir, "");
  return out;
}

export function fileSize(abs) {
  return statSync(abs).size;
}
