import table from "@edition-hours";

/**
 * R2 当前版专有营业表。
 * 松桥网点营业表已由 R1 的 09:00–17:00 调整为 10:00–18:00；
 * 根路径 `/` 与目录前缀 `/directory/` 入口构建为本版，居民看到新时间。
 * 构建期 @edition-hours 别名只注入 data/generated/edition-hours-r2.json。
 */

/** 返回 R2 版某网点的工作日接单/营业时间文本。 */
export function weekdayHours(outletId: string, injectFault = false): string {
  if (injectFault) {
    // 值班演练诊断点：生成带 [R2] 发行标识的真实浏览器报错，
    // 维护包中的 sourcemap 会把堆栈定位到本文件的 throw 行。
    throw new Error(`[R2] Directory schedule unavailable for outlet ${outletId}`);
  }
  return table.stores[outletId]?.weekday ?? table.stores.songqiao.weekday;
}

/** 返回 R2 版某网点的周末时间（营业表的一部分）。 */
export function weekendHours(outletId: string): string | undefined {
  return table.stores[outletId]?.weekend;
}

export const R2_NOTICE = table.notice;
export const R2_BATCH = table.printedBatch;
