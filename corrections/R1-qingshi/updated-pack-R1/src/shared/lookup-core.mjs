/**
 * 离线查错与授权判定核心（浏览器 / Node 通用的纯逻辑层）。
 *
 * 两类输入：
 *  1. 公开故障回执（v2，≤512 字节，零私有字段）：只含 rel/ent/area/outlet/ticket/n/at/msg；
 *  2. 私有工单登记（维护资料，不公开）：按 ticket 保存完整堆栈、入口路径与复现开关。
 *
 * 三态判定（对每条回执，纯函数、确定性）：
 *  - locatable          ：授权清单包含该（版次×区域×入口），且本地资料（工单登记+sourcemap）齐全并完成定位；
 *  - missing-materials  ：已授权，但本地缺少该工单登记或对应 sourcemap（补齐资料后同一条回执可直接沿用）；
 *  - unauthorized       ：授权清单不包含该范围——即使本机仍留着旧 map 也一律拒绝（撤权即失效）。
 *
 * 安全原则：sourcemap 只按私有堆栈中的产物 chunk 文件名选择；授权清单是唯一闸门，
 * 旧资料不能让本次未授权的工单变得可查。
 */

import { SourceMapConsumer } from "source-map";

export const SUPPORTED_RELEASES = ["R1", "R2"];
export const SUPPORTED_AREAS = ["hours", "print"];
export const SUPPORTED_ENTRIES = ["root", "directory", "R1", "R2"];

/** 授权范围键：版次|区域。入口用 "*" 表示该版次该区域下全部入口。 */
export function scopeKey(release, area) {
  return `${release}|${area}`;
}

export function parseScopeKey(key) {
  const [release, area] = String(key).split("|");
  return { release, area };
}

/* ----------------------- 公开回执解析 ----------------------- */

/**
 * 解析公开故障回执文本。
 * 兼容 v2 回执 JSON；对历史 v1（含 release/stack 的内部工单文档）返回 null，
 * 由调用方走私有堆栈通道。
 */
export function parsePublicReceipt(text) {
  if (typeof text !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.v !== 2) return null;
  if (!SUPPORTED_RELEASES.includes(parsed.rel)) return null;
  if (!SUPPORTED_AREAS.includes(parsed.area)) return null;
  if (!SUPPORTED_ENTRIES.includes(parsed.ent)) return null;
  if (typeof parsed.ticket !== "string" || !parsed.ticket) return null;
  return {
    v: 2,
    rel: parsed.rel,
    ent: parsed.ent,
    area: parsed.area,
    outlet: String(parsed.outlet ?? ""),
    ticket: parsed.ticket,
    n: Number(parsed.n ?? 0),
    at: String(parsed.at ?? ""),
    msg: String(parsed.msg ?? ""),
  };
}

export function detectReleaseInText(text) {
  if (typeof text !== "string") return null;
  const receipt = parsePublicReceipt(text);
  if (receipt) return receipt.rel;
  try {
    const parsed = JSON.parse(text);
    if (parsed && (parsed.release === "R1" || parsed.release === "R2")) return parsed.release;
    if (parsed && typeof parsed.stack === "string") return detectReleaseInText(parsed.stack);
  } catch {
    // 纯堆栈文本
  }
  const marker = text.match(/\[(R1|R2)\]/);
  if (marker) return marker[1];
  const receiptRelease = text.match(/"(?:rel|release)"\s*:\s*"(R1|R2)"/);
  if (receiptRelease) return receiptRelease[1];
  const pathRelease = text.match(/\/(R1|R2)\/assets\//);
  if (pathRelease) return pathRelease[1];
  return null;
}

/** 把各种来源的私有工单文本归一为堆栈字符串（支持 {stack} / 原始堆栈）。 */
export function extractStack(text) {
  if (typeof text !== "string") return String(text ?? "");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.stack === "string") return parsed.stack;
    if (parsed && typeof parsed.details === "string") return parsed.details;
  } catch {
    // 原始堆栈
  }
  return text;
}

const FRAME_RE =
  /^\s*at (?:(?<fn>[^\s()]+)\s+\()?(?<url>(?:https?:\/\/[^\s/]+)?[^\s()]+?):(?<line>\d+):(?<col>\d+)\)?\s*$/;

export function parseStackFrames(stackText) {
  const frames = [];
  for (const rawLine of String(stackText).split(/\r?\n/)) {
    const match = rawLine.match(FRAME_RE);
    if (!match) continue;
    let file = match.groups.url;
    try {
      file = new URL(match.groups.url, "http://placeholder.invalid").pathname;
    } catch {
      // 相对路径保持原样
    }
    const base = file.split("?")[0].split("#")[0].split("/").pop() ?? file;
    frames.push({
      functionName: match.groups.fn ?? null,
      url: match.groups.url,
      file: base,
      line: Number(match.groups.line),
      column: Number(match.groups.col),
    });
  }
  return frames;
}

/** D:/.../src/releases/r1/hours.ts 或 /workspace/.../src/App.tsx -> src/releases/r1/hours.ts */
export function normalizeSourcePath(source) {
  if (!source) return null;
  const normalized = source.replace(/\\/g, "/");
  const idx = normalized.indexOf("/src/");
  if (idx >= 0) return normalized.slice(idx + 1);
  if (normalized.startsWith("src/")) return normalized;
  const parts = normalized.split("/");
  const srcIdx = parts.lastIndexOf("src");
  if (srcIdx >= 0) return parts.slice(srcIdx).join("/");
  return normalized;
}

/**
 * 由若干 { chunkFile?, mapFileName?, mapPath?, map } 构建 chunk 文件名 -> consumer 索引。
 */
export async function createMapIndex(mapEntries) {
  const index = new Map();
  for (const entry of mapEntries) {
    if (!entry?.map) continue;
    let consumer;
    try {
      consumer = new SourceMapConsumer(entry.map);
    } catch (error) {
      index.set(entry.chunkFile || entry.mapFileName || "unknown", { error: String(error.message ?? error) });
      continue;
    }
    const keys = new Set();
    if (entry.chunkFile) keys.add(entry.chunkFile);
    if (entry.map.file) keys.add(entry.map.file);
    if (entry.mapPath) keys.add(entry.mapPath.split("/").pop());
    if (entry.mapFileName) keys.add(entry.mapFileName.replace(/\.map$/, ""));
    for (const key of keys) {
      if (key && !index.has(key)) index.set(key, { consumer, map: entry.map });
    }
  }
  return index;
}

/** 用已构建的 map 索引解析一段私有堆栈，返回逐帧映射与主定位结果。 */
export function resolveStackWithIndex(stackText, mapIndex, options = {}) {
  const errorRelease = detectReleaseInText(stackText);
  const frames = parseStackFrames(stackText);
  const mappedFrames = [];

  for (const frame of frames) {
    const hit = mapIndex.get(frame.file);
    if (!hit || hit.error || !hit.consumer) {
      mappedFrames.push({ ...frame, mapped: null });
      continue;
    }
    const pos = hit.consumer.originalPositionFor({ line: frame.line, column: frame.column });
    const sourcePath = normalizeSourcePath(pos.source);
    let sourceLineText = null;
    if (sourcePath && Array.isArray(hit.map.sources) && Array.isArray(hit.map.sourcesContent)) {
      const sourceIndex = hit.map.sources.findIndex((s) => normalizeSourcePath(s) === sourcePath);
      if (sourceIndex >= 0) {
        const content = hit.map.sourcesContent[sourceIndex];
        if (typeof content === "string") sourceLineText = content.split(/\r?\n/)[pos.line - 1] ?? null;
      }
    }
    mappedFrames.push({
      ...frame,
      mapped: pos.source
        ? {
            source: sourcePath,
            originalSource: pos.source,
            line: pos.line,
            column: pos.column,
            name: pos.name ?? null,
            sourceLineText,
          }
        : null,
    });
  }

  const primary = mappedFrames.find((f) => f.mapped && f.mapped.source && f.mapped.source.startsWith("src/")) ?? null;
  const packRelease = options.packRelease ?? null;
  let releaseMismatch = null;
  if (errorRelease && packRelease && errorRelease !== packRelease) {
    releaseMismatch = { errorRelease, packRelease };
  }

  return {
    resolved: Boolean(primary),
    errorRelease,
    packRelease,
    releaseMismatch,
    primary: primary?.mapped ?? null,
    primaryChunk: primary?.file ?? null,
    frames: mappedFrames,
    stack: stackText,
  };
}

/* ----------------------- 授权清单 ----------------------- */

/**
 * 规范化授权清单：
 * { shiftId, grants: [{release, area, entries:["*"|具体入口]}], revoked: [...同结构] }
 * 输出 Map<scopeKey, Set<entry 或 "*">>，revoked 优先于 grants。
 */
export function normalizeAuthorization(authDoc) {
  const grants = new Map();
  const add = (item, sign) => {
    if (!item || !SUPPORTED_RELEASES.includes(item.release) || !SUPPORTED_AREAS.includes(item.area)) return;
    const key = scopeKey(item.release, item.area);
    if (!grants.has(key)) grants.set(key, new Set());
    const set = grants.get(key);
    for (const entry of item.entries ?? ["*"]) {
      const token = `${sign}:${entry}`;
      set.add(token);
    }
  };
  for (const item of authDoc?.grants ?? []) add(item, "+");
  for (const item of authDoc?.revoked ?? []) add(item, "-");

  const result = new Map();
  for (const [key, tokens] of grants) {
    // 显式撤权优先：只要存在 "-:*" 或 "-:<entry>"，该入口即未授权。
    const denied = new Set();
    const allowed = new Set();
    for (const token of tokens) {
      const [sign, entry] = token.split(":");
      if (sign === "-") denied.add(entry);
      else allowed.add(entry);
    }
    result.set(key, { allowed, denied });
  }
  return result;
}

/** 判断授权清单是否覆盖某条回执的（版次×区域×入口）。 */
export function isAuthorized(authIndex, receipt) {
  const key = scopeKey(receipt.rel, receipt.area);
  const scope = authIndex.get(key);
  if (!scope) return false;
  if (scope.denied.has("*") || scope.denied.has(receipt.ent)) return false;
  return scope.allowed.has("*") || scope.allowed.has(receipt.ent);
}

/* ----------------------- 三态评估 ----------------------- */

/**
 * 评估一条公开回执。
 *
 * @param receiptText 公开回执 JSON 文本
 * @param context.authDoc       本机当前班次授权清单
 * @param context.ticketIndex   Map<ticket, 私有工单登记（含 stack）>
 * @param context.mapIndex      本机现有 sourcemap 索引（含历史遗留 map；授权闸门优先）
 * @param context.packReleases  本机资料包声明的版次（可选，用于版次不匹配提示）
 */
export function evaluateReceipt(receiptText, context) {
  const receipt = parsePublicReceipt(receiptText);
  if (!receipt) {
    return {
      state: "invalid-receipt",
      receipt: null,
      scope: null,
      authorized: false,
      reason: "无法解析为 v2 公开故障回执（缺少 v/rel/ent/area/ticket 等字段）。",
      lookup: null,
    };
  }
  const scope = scopeKey(receipt.rel, receipt.area);
  const authIndex = normalizeAuthorization(context.authDoc ?? null);
  const authorized = isAuthorized(authIndex, receipt);

  if (!authorized) {
    return {
      state: "unauthorized",
      receipt,
      scope,
      authorized: false,
      reason: `当前班次授权不包含 ${receipt.rel} 版${receipt.area === "hours" ? "营业表" : "柜台打印"}（入口 ${receipt.ent}）；即使本机留有旧资料也不得查此工单。`,
      lookup: null,
    };
  }

  const ticketRecord = context.ticketIndex?.get(receipt.ticket) ?? null;
  if (!ticketRecord || typeof ticketRecord.stack !== "string") {
    return {
      state: "missing-materials",
      receipt,
      scope,
      authorized: true,
      reason: `该范围已授权，但本机缺少工单 ${receipt.ticket} 的私有登记（含堆栈）；请领用/补领对应资料后，用同一条回执重新回查。`,
      lookup: null,
    };
  }

  const lookup = resolveStackWithIndex(ticketRecord.stack, context.mapIndex ?? new Map(), {
    packRelease: context.packReleases?.length === 1 ? context.packReleases[0] : receipt.rel,
  });
  if (lookup.releaseMismatch) {
    return {
      state: "missing-materials",
      receipt,
      scope,
      authorized: true,
      reason: `工单属于 ${lookup.releaseMismatch.errorRelease}，本机现有映射是 ${lookup.releaseMismatch.packRelease}；请领用 ${lookup.releaseMismatch.errorRelease} 对应资料。`,
      lookup,
    };
  }
  if (!lookup.resolved) {
    return {
      state: "missing-materials",
      receipt,
      scope,
      authorized: true,
      reason: `工单 ${receipt.ticket} 已授权且登记齐全，但本机缺少对应 chunk 的 sourcemap，无法定位源码位置。`,
      lookup,
    };
  }
  return {
    state: "locatable",
    receipt,
    scope,
    authorized: true,
    reason: "授权且资料齐全，已定位到源码模块与行号。",
    lookup,
    ticketRecord,
  };
}

/** 批量评估：逐条独立结论，连续独立故障不合并。 */
export function evaluateBatch(receiptTexts, context) {
  return receiptTexts.map((text) => evaluateReceipt(text, context));
}

/** 生成给人看的定位结论行（兼容旧的堆栈直查结果）。 */
export function formatLocation(result) {
  if (result.state === "unauthorized") return `未授权：${result.reason}`;
  if (result.state === "missing-materials") return `缺资料：${result.reason}`;
  if (result.state === "invalid-receipt") return `回执无效：${result.reason}`;
  if (result.releaseMismatch) {
    return `版次不匹配：报错属于 ${result.releaseMismatch.errorRelease}，当前维护资料是 ${result.releaseMismatch.packRelease}；请领用对应版维护包后再查。`;
  }
  if (!result.resolved || !result.primary) {
    return "未能在维护映射中找到对应源码位置（可能缺少该 chunk 的 sourcemap）。";
  }
  const p = result.primary;
  const snippet = p.sourceLineText ? `\n  源码行：${p.sourceLineText.trim()}` : "";
  return `定位成功：${p.source}:${p.line}（产物帧 ${result.primaryChunk}）${snippet}`;
}

/** 三态评估的人类可读结论行。 */
export function formatVerdict(verdict) {
  const head = {
    locatable: "可定位",
    "missing-materials": "缺资料",
    unauthorized: "未授权",
    "invalid-receipt": "回执无效",
  }[verdict.state] ?? verdict.state;
  const ticket = verdict.receipt ? `工单 ${verdict.receipt.ticket}（${verdict.receipt.rel}/${verdict.receipt.ent}/${verdict.receipt.area} #${verdict.receipt.n}）` : "非回执文本";
  let line = `[${head}] ${ticket}：${verdict.reason}`;
  if (verdict.state === "locatable" && verdict.lookup?.primary) {
    line += ` -> ${verdict.lookup.primary.source}:${verdict.lookup.primary.line}`;
  }
  return line;
}
