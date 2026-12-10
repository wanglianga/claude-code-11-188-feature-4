import table from "@edition-hours";

/**
 * R1 旧版专有营业表。
 * R1 是 2026-01 印次柜台二维码对应的版次：即使总部当前版已调整松桥网点时间，
 * 旧二维码进入 /R1/ 时仍由本模块返回印出时的旧时间。
 * 两版共用 src/catalog/query.ts 与 data/outlets.json，只有本营业表为 R1 专有
 * （构建期 @edition-hours 别名只注入 data/generated/edition-hours-r1.json）。
 */

/** 返回 R1 版某网点的工作日接单/营业时间文本。 */
export function weekdayHours(outletId: string, injectFault = false): string {
  if (injectFault) {
    // 值班演练诊断点：生成带 [R1] 发行标识的真实浏览器报错，
    // 维护包中的 sourcemap 会把堆栈定位到本文件的 throw 行。
    throw new Error(`[R1] Directory schedule unavailable for outlet ${outletId}`);
  }
  return table.stores[outletId]?.weekday ?? table.stores.songqiao.weekday;
}

/** 返回 R1 版某网点的周末时间（营业表的一部分）。 */
export function weekendHours(outletId: string): string | undefined {
  return table.stores[outletId]?.weekend;
}

export const R1_NOTICE = table.notice;
export const R1_BATCH = table.printedBatch;
