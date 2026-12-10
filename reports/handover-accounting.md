# 两班两机授权交接核对（断网）

生成时间：2026-12-10T22:05:14.601Z；回执批次：7 条。

## counter-A-shift1（首班领用）

- 领用：R1 版全部 sourcemap（含营业表/打印/入口）
- 领用：R2 版全部 sourcemap
- 领用：首班授权范围内 4 条私有工单登记
- 领用：shift-1 授权清单 current.json
- 领用：值班台与零依赖服务器
- 资料量：2149983 B / 23 文件；map 10 个；私有工单 4 条、待发 0 条
- 回收后断网结论：
  - 实际可查（可定位）4 条：R1/R1/hours；R2/root/print；R1/R1/hours；R2/R2/print
  - 缺资料 0 条：—
  - 未授权 3 条：R2/root/hours；R2/directory/hours；R2/root/hours

## counter-A-shift2（次班重领/变更（同一台电脑））

- 新增：R2 营业表授权（root/directory/R2 三入口）
- 新增：R2 营业表私有工单登记
- 保留：R2 柜台打印授权与工单（首班已持有，无需重领）
- 撤权：R1 营业表授权（入口 R1）——首班 R1 物理资料保留在磁盘但被闸门拦截
- 资料量：2150634 B / 23 文件；map 10 个；私有工单 4 条、待发 1 条
- 回收后断网结论：
  - 实际可查（可定位）4 条：R2/root/print；R2/root/hours；R2/directory/hours；R2/R2/print
  - 缺资料 1 条：R2/root/hours
  - 未授权 2 条：R1/R1/hours；R1/R1/hours

## counter-B-shift2（空电脑整包领用（与 A 次班同一份授权））

- 领用：仅 R2 版 sourcemap（3 个 map）
- 领用：次班授权范围内 4 条私有工单登记
- 领用：shift-2 授权清单 current.json（与 A 次班字节相同）
- 资料量：1217850 B / 20 文件；map 3 个；私有工单 4 条、待发 1 条
- 回收后断网结论：
  - 实际可查（可定位）4 条：R2/root/print；R2/root/hours；R2/directory/hours；R2/R2/print
  - 缺资料 1 条：R2/root/hours
  - 未授权 2 条：R1/R1/hours；R1/R1/hours

次班两机授权文件 SHA-256 一致：是

三类工单（可定位/缺资料/未授权）在次班两台电脑上均可区分，且逐条结论完全相同。