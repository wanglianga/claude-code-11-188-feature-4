/**
 * 公开故障回执纯逻辑（浏览器 / Node 通用，零依赖、零类型语法）。
 * src/catalog/query.ts 做类型化再导出；Node 脚本（验收/值班 API）直接引用本文件。
 *
 * 安全口径：
 *  - 回执只含可对外字段，构造函数不接收门牌号、URL、堆栈；
 *  - 每条回执 UTF-8 字节硬上限 512；
 *  - auditFaultReceipt 供自动化断言“公开私有字段数为零”。
 */

export const PUBLIC_FAULT_NOTICE =
  "资料暂时无法打开，请把本回执交柜台或转发社区群，工作人员可凭回执核对。";

export const RECEIPT_MAX_BYTES = 512;

export function byteLengthUtf8(text) {
  return new TextEncoder().encode(text).length;
}

function randomTicketSegment() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 构造一条公开故障回执。
 * 输入刻意不含门牌号/URL/堆栈，从调用约定上杜绝居民输入与内部信息混入公开件。
 */
export function buildFaultReceipt(input) {
  const receipt = {
    v: 2,
    rel: input.release,
    ent: input.entryKind,
    area: input.area,
    outlet: input.outletId,
    ticket: `T-${randomTicketSegment()}`,
    n: input.sequence,
    at: (input.now ?? new Date()).toISOString(),
    msg: PUBLIC_FAULT_NOTICE,
  };
  const text = serializeFaultReceipt(receipt);
  if (byteLengthUtf8(text) > RECEIPT_MAX_BYTES) {
    throw new Error(`故障回执超过 ${RECEIPT_MAX_BYTES} 字节上限`);
  }
  return receipt;
}

/** 稳定序列化（键序固定，便于逐字节核对与 512B 计量）。 */
export function serializeFaultReceipt(receipt) {
  return JSON.stringify({
    v: receipt.v,
    rel: receipt.rel,
    ent: receipt.ent,
    area: receipt.area,
    outlet: receipt.outlet,
    ticket: receipt.ticket,
    n: receipt.n,
    at: receipt.at,
    msg: receipt.msg,
  });
}

const FORBIDDEN_RECEIPT_KEYS = [
  "doorplate",
  "address",
  "addr",
  "url",
  "href",
  "stack",
  "trace",
  "source",
  "map",
  "chunk",
  "file",
  "line",
  "column",
];

/** 回执安全审计：违规字段、字节数与泄露迹象。 */
export function auditFaultReceipt(raw) {
  const bytes = byteLengthUtf8(raw);
  let parsed = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }
  const keys = Object.keys(parsed);
  const forbiddenKeys = keys.filter((k) => FORBIDDEN_RECEIPT_KEYS.includes(k));
  const lower = raw.toLowerCase();
  const urlLeak = /https?:\/\//.test(raw) || lower.includes("location.href");
  const sourceLeak =
    lower.includes(".js:") ||
    lower.includes(".ts:") ||
    lower.includes("sourcemap") ||
    (lower.includes("at ") && /\n\s*at\s/.test(raw));
  return {
    bytes,
    withinLimit: bytes <= RECEIPT_MAX_BYTES,
    forbiddenKeys,
    privateFieldCount: forbiddenKeys.length,
    doorplateLeak: forbiddenKeys.includes("doorplate") || raw.includes("门牌号"),
    urlLeak,
    sourceLeak,
  };
}
