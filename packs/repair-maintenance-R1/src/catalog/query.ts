import outletsData from "../../data/outlets.json";

/**
 * 两版目录（R1 旧印出版 / R2 当前版）共有的查询模块。
 * 两个发行版的构建都会原样打包本模块；版次差异只来自各自的营业表模块
 * （src/releases/r1/hours.ts、src/releases/r2/hours.ts）与构建期注入的 RELEASE。
 */

export type ReleaseId = "R1" | "R2";

export interface Outlet {
  id: string;
  name: string;
  street: string;
  address: string;
  phone: string;
  counter: string;
}

export interface EditionHoursRow {
  weekday: string;
  weekend?: string;
}

export interface EditionHoursTable {
  release: ReleaseId;
  label: string;
  printedBatch: string;
  notice: string;
  stores: Record<string, EditionHoursRow>;
}

export const OUTLETS = outletsData as Outlet[];

export const RELEASE_IDS: ReleaseId[] = ["R1", "R2"];

export function getOutlet(id: string | null | undefined): Outlet {
  return OUTLETS.find((item) => item.id === id) ?? OUTLETS[0];
}

export type EntryKind = "root" | "directory" | "R1" | "R2" | "unknown";

/**
 * 按部署路径判断居民入口类型：
 * - `/`            -> root（根路径，当前版 R2）
 * - `/directory/`  -> directory（带目录前缀的迁移入口，当前版 R2）
 * - `/R1/`         -> R1（旧二维码印出版入口）
 * - `/R2/`         -> R2（当前版次命名入口）
 */
export function detectEntryKind(pathname: string): EntryKind {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return "root";
  if (path === "/directory") return "directory";
  if (path === "/R1") return "R1";
  if (path === "/R2") return "R2";
  const match = path.match(/\/(R1|R2)(?:\/|$)/);
  if (match) return match[1] as ReleaseId;
  return "unknown";
}

/** 入口类型到发行版的映射：根路径与 /directory/ 前缀都服务当前版 R2。 */
export function releaseForEntry(kind: EntryKind, buildRelease: ReleaseId): ReleaseId {
  if (kind === "R1") return "R1";
  if (kind === "R2") return "R2";
  return buildRelease;
}

export type HashRoute = { name: "catalog" } | { name: "store"; outletId: string };

/** 哈希路由保证任意静态托管平台（无 SPA 回退）都能直接打开网点深链。 */
export function parseHashRoute(hash: string): HashRoute {
  const normalized = hash.replace(/^#/, "");
  const match = normalized.match(/^\/store\/([A-Za-z0-9_-]+)/);
  if (match) return { name: "store", outletId: match[1] };
  return { name: "catalog" };
}

export function storeHash(outletId: string): string {
  return `#/store/${outletId}`;
}

/** 构造柜台二维码编码的完整 URL（哈希段不会发送给静态服务器）。 */
export function buildQrUrl(origin: string, entryPath: string, outletId: string): string {
  const base = entryPath.endsWith("/") ? entryPath : `${entryPath}/`;
  return `${origin}${base}${storeHash(outletId)}`;
}

/* ------------------------------------------------------------------ */
/* 故障回执（公开件）——纯逻辑在 src/shared/receipt-core.mjs，这里做类型化再导出 */
/* ------------------------------------------------------------------ */

import {
  PUBLIC_FAULT_NOTICE as PUBLIC_FAULT_NOTICE_RAW,
  RECEIPT_MAX_BYTES as RECEIPT_MAX_BYTES_RAW,
  buildFaultReceipt as buildFaultReceiptRaw,
  serializeFaultReceipt as serializeFaultReceiptRaw,
  auditFaultReceipt as auditFaultReceiptRaw,
  byteLengthUtf8 as byteLengthUtf8Raw,
} from "../shared/receipt-core.mjs";

export type FaultArea = "hours" | "print";

/** 两版内容相同的公共故障提示（同版同入口的两处报错也显示同一句话）。 */
export const PUBLIC_FAULT_NOTICE: string = PUBLIC_FAULT_NOTICE_RAW;

/** 每条公开回执的硬上限：512 字节（UTF-8）。 */
export const RECEIPT_MAX_BYTES: number = RECEIPT_MAX_BYTES_RAW;

/** UTF-8 字节长度（浏览器与 Node 均可用）。 */
export const byteLengthUtf8 = byteLengthUtf8Raw as (text: string) => number;

/**
 * 公开故障回执（可复制、可转发到社区群）。
 *
 * 隐私与安全口径（强制）：
 *  - 不含居民输入的门牌号；
 *  - 不含完整查询地址（只保留入口“种类” ent，不含 host/路径/查询串/哈希）；
 *  - 不含堆栈、chunk 文件名、源码路径等内部源码信息；
 *  - 公开回执内私有字段数为 0——全部字段都可对外。
 *
 * 定位口径：
 *  - rel + ent + area + outlet 区分版次与受影响入口；
 *  - 每次独立故障都生成新的 ticket 与递增序号 n，连续故障各成一条、绝不合并；
 *    同版同入口的两处报错即使 msg 完全相同，ticket 不同，柜台仍可分别定位。
 */
export interface FaultReceipt {
  /** 回执格式版本。 */
  v: 2;
  /** 发行版次：R1 旧印出版 / R2 当前版。 */
  rel: ReleaseId;
  /** 受影响入口种类（不暴露实际 URL）。 */
  ent: EntryKind;
  /** 故障区域：hours 营业表 / print 柜台打印。 */
  area: FaultArea;
  /** 网点标识（公开目录内的网点 id，非门牌号）。 */
  outlet: string;
  /** 工单编号：仅含随机段，不含任何居民信息；维护员凭它在私有登记中回查。 */
  ticket: string;
  /** 同一会话内独立故障的递增序号（从 1 开始）。 */
  n: number;
  /** 发生时间（ISO，秒级精度足够对账，且不含额外环境信息）。 */
  at: string;
  /** 两版统一的公共故障提示（不含内部信息）。 */
  msg: string;
}

export interface ReceiptAudit {
  bytes: number;
  withinLimit: boolean;
  forbiddenKeys: string[];
  privateFieldCount: number;
  doorplateLeak: boolean;
  urlLeak: boolean;
  sourceLeak: boolean;
}

/**
 * 构造一条公开故障回执。
 * 输入刻意不接收门牌号/URL/堆栈，从类型上杜绝居民输入与内部信息混入公开件。
 */
export function buildFaultReceipt(input: {
  release: ReleaseId;
  entryKind: EntryKind;
  area: FaultArea;
  outletId: string;
  sequence: number;
  now?: Date;
}): FaultReceipt {
  return buildFaultReceiptRaw(input) as FaultReceipt;
}

/** 稳定序列化公开回执（键序固定，便于柜台逐字节核对与 512B 计量）。 */
export function serializeFaultReceipt(receipt: FaultReceipt): string {
  return serializeFaultReceiptRaw(receipt);
}

/** 回执安全审计：返回违规字段与字节数；验收与值班台都用它做“公开私有字段为零”的断言。 */
export const auditFaultReceipt = auditFaultReceiptRaw as (raw: string) => ReceiptAudit;

/* ------------------------------------------------------------------ */
/* 私有故障详情（仅维护侧，不进入公开回执、不写入剪贴板）                */
/* ------------------------------------------------------------------ */

/**
 * 私有故障详情：完整堆栈、入口路径等只保存在浏览器内存里，
 * 供维护员在值班台“私有回查”采集；它永远不会被复制到剪贴板或渲染进公开回执。
 * 门牌号同样不采集——居民输入的门牌只留在输入框本地状态中。
 */
export interface PrivateFaultDetail {
  ticket: string;
  release: ReleaseId;
  entryKind: EntryKind;
  area: FaultArea;
  outletId: string;
  sequence: number;
  /** 入口路径（不含查询串/哈希以外的居民输入），维护回查用。 */
  entryPath: string;
  /** 复现开关，维护员可据此重开原入口复现故障。 */
  reproFlag: "hoursError" | "printError";
  stack: string;
  capturedAt: string;
}

/* ------------------------------------------------------------------ */
/* 回执文本识别（值班台/CLI 共用）                                      */
/* ------------------------------------------------------------------ */

/** 从回执 JSON 或原始堆栈文本中识别发行版标识（兼容 v1 历史回执文本）。 */
export function detectReleaseInText(text: string): ReleaseId | null {
  try {
    const parsed = JSON.parse(text) as Partial<FaultReceipt> & { release?: string; rel?: string };
    if (parsed.rel === "R1" || parsed.rel === "R2") return parsed.rel;
    if (parsed.release === "R1" || parsed.release === "R2") return parsed.release as ReleaseId;
  } catch {
    // 不是回执 JSON，继续在堆栈文本里找 [R1]/[R2] 标记
  }
  const marker = text.match(/\[(R1|R2)\]/);
  if (marker) return marker[1] as ReleaseId;
  const receiptRelease = text.match(/"re[l]?"\s*:\s*"(R1|R2)"/);
  if (receiptRelease) return receiptRelease[1] as ReleaseId;
  const pathRelease = text.match(/\/(R1|R2)\/assets\//);
  if (pathRelease) return pathRelease[1] as ReleaseId;
  return null;
}
