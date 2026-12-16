# 前端复刻说明（给 Codex / 任何接手者）

本仓库有两套前端，不要混淆：

| 目录 | 是什么 | 状态 |
|---|---|---|
| `web/` | 仓库报告页的旧静态界面（原生 JS + Chart.js），`scripts/build_site.py` 用它把 `reports/latest.html` 装配成 `dist/` 站点 | 仍在每日工作流里使用 |
| `frontend/` | 现行生产前端：Muse 空间「NDX看板」的完整源码（React 19 + TypeScript），用户日常看的就是这一套 | 2026-12-05 由 Muse 空间合入本仓库，作为复刻基准 |

复刻站点 = 复刻 `frontend/` 这一套的界面与行为，数据继续只读本仓库与下列公开来源。

## 架构与数据流

```
ndx_daily.py（引擎，哈希锁定）→ GitHub Actions 每日生成 reports/latest.html（内嵌 JSON：const D=...）
frontend/server（actions.ts）
  refreshDashboard：抓 raw.githubusercontent.com/zhoupixue/ndx/main/reports/latest.html，
    正则提取内嵌 JSON → 严格校验 → 写入单行快照缓存（drizzle/SQLite，见 server/src/schema.ts）
    同时读仓库 data/qdii.json 的 QDII 额度快照（上游只由 scripts/update_qdii.py 在工作流里读；actions.ts 只复核快照内部一致性，口径与 Python 版 validate_snapshot 一致）
    SPX 对照曲线优先直读 Cboe 官方 CSV 全历史，失败回退仓库 data/spx_close.json
  getDashboard：只读缓存快照，不现算
frontend/client（App.tsx）：渲染快照原文，含五指标图（recharts）、时间范围切换、QDII 四分区、Widget 视图
```

完整数据契约（字段、校验规则、QDII 解析口径、SPX 对齐规则）在 `frontend/DATA-PLAN.md`，复刻前必读。

## 硬规矩（复刻时不得改变）

1. **前端不重算指标**：五卡的数值、状态、总览文案全部用报告里算好的值原样渲染；任何一端（client/server）都不重算金融指标。
2. **取数失败不覆盖上一版**：refresh 校验不过就整次放弃，继续展示上一份好快照；QDII 读取失败同理，且不阻塞 NDX 刷新。
3. **每张指标卡内有一行来源标注**：「来源 {该指标来源} · 更新 {该指标观测日期}」；盈利预期卡用「报告归属」；各卡日期用各自来源的观测日期（实际利率常比报告日期早一天），不要统一写报告日期；资金价格卡的来源行与观测日期合并为一行，不重复。
4. **「如何理解这个指标」面板内不再出现来源和日期**，只放指标解读规则。
5. **页脚只有署名**：「数据署名：」单独一行，下一行是署名内容合并成的一行（原文在 client 的 attributions 渲染处与 server 的 payload.attributions）；不放数据仓库地址、不放来源清单。
6. **QDII 分四区展示**：纳指有额度 / 标普有额度 / 纳指无额度 / 标普无额度；分组与 A/C 配对用快照自带的 groups（源头是 `data/qdii_groups.json`，由 update_qdii.py 配对写入快照）；每组额度 = 任一不限购则不限购，否则取限购份额最大值，否则暂停申购。
7. **时间范围档位**：按每条序列自身数据长度给档（1M/3M/6M/1Y/3Y/5Y/10Y/全部），够不着的档位不挂、与「全部」逐点相同的档位也不挂（死按钮规则）；每图恒带「全部」；每个指标独立记忆自己选的档位；每图时间轴按自身序列首末非空点裁剪，不留空白。
8. **卡片最后一行到底边的距离**与卡片其他三边一致（统一内边距，最后一行不另加行距）；QDII 卡片同样适用。

## 平台相关部分（离开 Muse 空间复刻时要替换的）

`frontend/` 原运行在 Muse 的 TypeScript 空间运行时上，以下是平台绑定，复刻到别处时用等价实现替换，数据契约不变：

- `package.json` 里的 `@hatch/space-sdk`（`file:` 本地依赖）：提供动作调用与运行时上下文。client 经 `client/src/api.ts` 调用 server 的两个动作（`getDashboard` / `refreshDashboard`），替换成普通 HTTP 接口或静态 JSON 读取即可。
- server 的快照存储：drizzle + SQLite 单行快照表（`server/src/schema.ts`、`frontend/drizzle/` 是迁移文件），可换成任意 KV/文件缓存，语义只有一个：**整份快照原子替换、失败不动旧值**。
- `space.json`、`client/src/spaceTarget.ts`、`client/src/Widget.tsx` 是空间外壳与小组件入口；独立站点可只保留 `client/src/main.tsx` + `App.tsx` 主界面。
- 其余依赖（react、react-dom、recharts、@tanstack/react-query、zod、tailwindcss 4）在 `frontend/package.json` 里，bun 安装。

## 复刻验收清单

- 五卡数值与状态与 `reports/latest.html` 内嵌 JSON 逐项一致（价格回撤、宽度、VIX、资金价格、盈利预期）。
- QDII 总额、43 份额 / 22 分组、限购/暂停计数与仓库 data/qdii.json 快照一致。
- 断网或源站异常时刷新失败，页面仍显示上一版快照与原数据日期。
- 每卡来源行日期 = 该指标 sources 里的观测日期；页脚只有「数据署名：」加一行署名。
