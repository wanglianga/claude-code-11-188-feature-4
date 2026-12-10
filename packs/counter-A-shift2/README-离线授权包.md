# 柜台离线授权包 · counter-A · shift-2

本包在断网环境使用，不需要总部、不需要 npm install：

```sh
node serve-pack.mjs . 8811
# 浏览器打开 http://127.0.0.1:8811/ → 离线查错页粘贴公开故障回执
```

## 权限口径

- `authorization/current.json` 是本机当前班次的唯一权限闸门；
- 三态结论：**可定位 / 缺资料 / 未授权**，逐条独立、确定性输出；
- 撤权后即使本机仍留有旧 map 与旧工单登记，相关工单一律判“未授权”。

## 本机遗留资料

maps/ 下首班 R1 sourcemap 与 tickets/ 中 R1 工单登记仍在本机；current.json 已收回 R1 营业表权限，这些遗留资料不能使 R1 工单变得可查。
