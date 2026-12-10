/**
 * 两版共有的柜台打印文案模块（对应 fixture 中跨版同哈希的 print/hours chunk）。
 * R1 与 R2 构建都会动态导入本模块，内容保持一致。
 */

export function printCaption(outletName: string, injectFault = false): string {
  if (injectFault) {
    throw new Error("[PRINT] 柜台打印资料暂时不可用");
  }
  return `柜台营业表 · ${outletName}`;
}
