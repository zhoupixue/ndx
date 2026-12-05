# NDX · 纳指数据管线

纳斯达克100 五大指标日报与 QDII 申购额度的数据仓库。GitHub Actions 每日生成报告与数据快照并提交回仓库；查看端直接读仓库文件（`reports/latest.html`、`data/`）。原 Cloudflare Pages 站点已于 2026-12-02 停用。

## 五大指标（保留原口径）

`ndx_daily.py` 原文件及全部计算、阈值、数据源顺序保持不变（哈希锁定，不得改动）。任何展示端只读取报告里算好的值，不重新计算金融指标。EPS 每日首份快照保存在 `data/ndx_fwd_eps.csv`，不覆盖；新抓取（含同日重跑）另记入 `data/ndx_fwd_eps_audit.jsonl`，记录 UTC 取数时间、权重口径、有效权重比例与成分数。旧快照不补造取数时间；跨权重口径的快照不合并算趋势。

`scripts/update_daily.py` 检查 NYSE 交易日和收盘时间、调用原脚本、暂存成功结果后更新日报；`scripts/build_site.py` 校验真实数据并生成 `reports/latest.html`（含五模块切换、3M/6M/1Y/3Y 区间、图例曲线开关、触摸/悬停数值、指标规则与系统深色主题）；`web/` 是报告页面的静态界面资源。

报告保留数据日期、各模块原始最新观测日期、覆盖率及数据缺失/滞后提示。旧报告未记录取数完成时间时明确显示「原报告未记录取数完成时间」；自动日报记录真实取数完成时间。许可与署名文件由报告页脚链接提供。

## 前端

- `frontend/`：现行生产前端（Muse 空间「NDX看板」）的完整源码，2026-12-05 合入本仓库作为复刻基准；架构、数据契约与复刻验收清单见 `docs/FRONTEND.md`，接手者（含 Codex）先读该文件与 `frontend/DATA-PLAN.md`。
- `web/`：仓库报告页的旧静态界面资源，由 `scripts/build_site.py` 装配成 `dist/`；与 `frontend/` 是两套独立前端，不要互相覆盖。

## 自动更新

- `.github/workflows/daily.yml`：星期一至五 UTC 20:17、21:17、22:17（北京时间次日 04:17、05:17、06:17）启动，在 NYSE 交易日且收盘至少十五分钟后才取数；夏令时最早 04:17、冬令时最早 05:17，后续轮次用于补跑。夏令时、冬令时、交易所节假日和提前收盘由交易日历判断。GitHub 调度可能延迟。手动 Run workflow：交易日窗口内取新数据，否则用仓库中的最新真实报告重新构建。每次运行保存 EPS 快照及最新报告；取数、计算或验证失败会显示为 Actions 失败，且不覆盖上一版。
- `.github/workflows/qdii.yml`：全天每小时第 37 分钟检查 QDII 额度（见下），有变化才提交快照。
- Actions 不需要任何 Secret；仓库设置里若留有 `CLOUDFLARE_API_TOKEN` 可删除。

## QDII 额度

数据仅读取用户指定的 FEIXIA 公开首页（https://feixia.org/），A/C 分开保留各自代码、状态和额度，分组见 `data/qdii_groups.json`。脚本 `scripts/update_qdii.py` 带严格校验：份额额度合计必须与源站公布的总额一致才通过；份额缺失需连续确认 3 次才移除；失败保留上一版。快照存 `data/qdii.json`，状态存 `data/qdii_status.json`。完整口径、范围及限制见 `docs/QDII_INTEGRATION.md`。

## SPX 对照曲线

宽度状态和背离只按 NDX 的 MA50/MA200 比例判断；标普宽度只作对照。VIX 图含 SPX 实际收盘点位，左轴为 VIX、右轴为 SPX 点位，不做归一化或缩放。SPX 由独立脚本 `scripts/update_spx.py` 读取 Cboe 官方 CSV，失败时尝试原引擎 Yahoo/Stooq 获取函数；缺失或日期未覆盖日报时不绘制替代曲线。真实收盘序列保存于 `data/spx_close.json`，每日工作流同步更新。

## 本地构建

```sh
python -m venv venv
venv/bin/pip install -r requirements.txt
venv/bin/python scripts/build_site.py
venv/bin/python -m unittest discover -s tests -v
python3 -m http.server 8765 --directory dist
```

## 数据纪律

- 仓库为公开仓库，代码、`reports/latest.html` 与 EPS 快照均可公开访问。
- 禁止发布 `--demo` 结果；禁止非有限数值、不一致日期/长度与未来数据。
- 取数得到旧日期时自动更新失败，不覆盖上一版。
- `data/publication_policy.json`：按用户明确要求采用 `operator_directed` 公开模式；不宣称取得第三方许可。

## 审计与文档

- `docs/DATA_RIGHTS_AUDIT.md`：再分发条款检查，包含尚未得到数据方许可的限制。
- `web/THIRD_PARTY_NOTICES.txt`：Chart.js MIT 许可。

本项目与「有序」项目相互独立，互不修改对方的仓库与云资源。


[NDX 回撤分档历史回测](docs/NDX_DRAWDOWN_BACKTEST.md)：样本、统计口径、各年代结果与复跑命令。
