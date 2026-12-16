# Data Plan

## Context provenance
- `ndx投资看板可以copy过来吗，但是不依赖网址，直接接github，网址后面我要停用` (verbatim build request; the artifact must replicate the existing NDX dashboard but read the GitHub repo directly, never the ndx5s.pages.dev site)
- `用户自建了 NDX 投资看板 https://ndx5s.pages.dev（纳斯达克100 五大指标：价格/宽度/风险/资金价格/基本面，及 QDII 申购额度清单）；数据由用户放在 GitHub 上的一个脚本每天跑一次生成` (long-term memory; identifies repo zhoupixue/ndx5s as the data source and the five-module + QDII scope)
- `NDX5S 硬规矩：前端不重算指标、取数失败不覆盖上一版` (long-term memory; the client renders repo-computed values verbatim, and a failed refresh must keep the last good snapshot)
- `GitHub 已连接（账号 zhoupixue，2026-11-29），两个仓库均可访问：zhoupixue/ndx5s（公开，NDX 看板，脚本 ndx5s_daily.py + data/ 数据文件）` (long-term memory; repo is public, so raw.githubusercontent.com reads need no credentials)

## Tested sources
### GitHub repo zhoupixue/ndx — reports/latest.html (日报主数据)
**Used by**: refreshDashboard (fetch + parse + validate + cache), getDashboard (serves cached snapshot)
**Test command**: `curl -s https://raw.githubusercontent.com/zhoupixue/ndx/main/reports/latest.html` then regex-extract `const D=(.*?);\s*const \$` and JSON.parse (same extraction the repo's own scripts/build_site.py uses)
**Sample output**: date=2026-11-30, generated_at=2026-12-01T04:58:33Z, demo=false; overview `NDX 距历史高点 -13.3%。价格：回调；宽度：中性偏强；风险：紧张；资金价格：上行通道；基本面：盈利支撑。`; 5 cards (价格 -13.3%/回调, 宽度 61%·50%/中性偏强, 风险 VIX 22.0/紧张, 资金价格 2.78%/上行通道, 基本面 EPS 1,489/盈利支撑); dates 756 entries 2023-11-24→2026-11-30; series ndx/ma200/dd/vix/ry/ma20/ma60 each length 756; br {s50,s200,n50,n200} each 756; eps {mode:快照, 36 snapshot dates, ndx/eps 起点=100}; sources 5 rows with per-module observed dates; notes include coverage lines
**Processing**: server action fetches the raw file, extracts the embedded JSON, validates (demo===false, exactly 5 cards, dates sorted/unique, last date == date field, no future date, all series lengths match dates, all numbers finite) — any failure aborts the refresh and keeps the previous cached snapshot. No metric is recomputed client- or server-side; cards/overview/notes render verbatim. Width card display follows the original site rule (headline = latest NDX MA200 %, sub-line shows MA50 % + price-distance suffix).

### GitHub repo zhoupixue/ndx — data/spx_close.json (SPX 对照曲线)
**Used by**: refreshDashboard (merged into the cached snapshot), VIX chart right-axis series
**Test command**: `curl -s https://raw.githubusercontent.com/zhoupixue/ndx/main/data/spx_close.json | head -c 2000`
**Sample output**: {source:"Cboe official SPX CSV", observed_at:"2026-11-30", values:[{date:"2023-07-13",close:4510.04}, …]} — 850 rows
**Processing**: aligned to the report's dates array by date lookup (missing date → null gap); if the SPX series' last date doesn't cover the report date, the whole overlay is dropped (original build_site.py rule) rather than drawn stale.

### FEIXIA homepage https://feixia.org/ — QDII 申购额度（直读，2026-12-02 起取代 data/qdii.json 冻结快照）
**Used by**: refreshDashboard (fetched + parsed + validated server-side, cached alongside), QDII section of the page
**Test command**: `curl -s https://feixia.org/` (200, text/html, ~140 KB) parsed with the TypeScript port of the repo's scripts/update_qdii.py (reference copy at ~/workspace/qdii-watch/scripts/update_qdii.py); the port was run against the live homepage on 2026-12-02 and produced output identical to the known-good Python snapshot: 43 shares, 22 groups, source total ¥130, counts {limited:16, paused:27}, zero per-share diffs
**Sample output**: open table `table#fundTable` (16 limited rows; each row: /f/<6-digit code>.html link, name + A类/C类 badge in first div, second td carries data-value limit and "N元" label) + one 暂停申购 section (27 paused rows); page text carries 今日可申购总额度：130元 and 数据更新：2小时前
**Processing**: strict port of update_qdii.py — h1 must contain QDII; exactly one fundTable and one 暂停申购 section; per-row code/name/share-class validation (names must mention 纳斯达克/纳指/标普）; 不限购 rows must have zero/absent data-value, zero-value open rows count as unlimited, displayed label must equal data-value; duplicate codes rejected; sum of parsed limited amounts must equal the page's published 今日可申购总额度 within 0.001 or the whole read is rejected. A/C pairing uses the repo's data/qdii_groups.json mapping (embedded verbatim in actions.ts; unmapped funds become singleton groups, index from name). A share missing from the page must be absent on 3 consecutive successful parses before being dropped (counters persisted in the payload as qdiiMissingCounts). Any fetch/validation failure keeps the previous cached QDII block and never blocks the NDX refresh. The stored block keeps the repo qdii.json shape {fetched_at (this direct-read instant), source_update_label (page's own 数据更新 label, stored but no longer displayed), share_count, group_count, counts {limited, paused}, groups[]}. Rendered with the original qdii.js logic — per group, quota = 不限购 if any share unlimited, else max limit_yuan among limited shares, else 暂停申购； four sections: 纳指有额度 / 标普有额度 / 纳指无额度 / 标普无额度， groups sorted by name (zh-CN).

### Cboe official SPX history CSV — https://cdn.cboe.com/api/global/us_indices/daily_prices/SPX_History.csv （SPX 对照曲线全历史，2026-12-05 起）
**Used by**: refreshDashboard (primary SPX source; repo data/spx_close.json kept as fallback), VIX chart right-axis series
**Test command**: `curl -sL https://cdn.cboe.com/api/global/us_indices/daily_prices/SPX_History.csv`
**Sample output**: header `DATE,SPX`; 13,091 rows, 01/02/1975 → 12/04/2026, MM/DD/YYYY dates, strictly increasing, zero unparsable lines (verified 2026-12-05).
**Why**: the repo's data/spx_close.json declares this very source ("Cboe official SPX CSV") but only carries an 850-row rolling window (2023-07-19 →), so the risk chart's SPX line was blank for 2016–2023 in 5Y/10Y/全部 views — the user's 「spx数据不全」 complaint. Cross-check before adopting: all 850 repo rows equal the Cboe values byte-for-byte, and all 2520 report dates are present in the Cboe file. SPX is a reference overlay, not one of the five repo-computed indicators, so reading its full history from its own declared upstream does not touch the 前端不重算指标 rule.
**Processing**: server action fetches the CSV at refresh, strictly validates (header, per-line format, positive finite closes, strictly increasing dates, ≥1000 rows), aligns onto the report's dates by date lookup; the overlay is dropped unless it covers the report's first AND last dates and ≥99% of all dates. Any failure falls back to the previous repo-file alignment (which itself drops the overlay if its last date ≠ report date), and a double failure keeps the existing "SPX 数据缺失" note behavior.

### Repo structure probe (context)
**Test command**: `/opt/hatch/bin/github call-read-tool --name get_file_contents` on zhoupixue/ndx root + `curl -s https://api.github.com/repos/zhoupixue/ndx/contents/data`
**Sample output**: root has ndx_daily.py (the engine, untouched), web/ (original static UI: index.html/app.js/qdii.js/style.css — the layout being copied), data/ (ndx_fwd_eps.csv, publication_policy.json [mode: operator_directed], qdii.json, qdii_groups.json, qdii_status.json, spx_close.json), reports/latest.html. README confirms the repo's GitHub Actions regenerate reports/latest.html and data files daily after NYSE close; the website is only a static rendering of these files, so reading the repo fully replaces it.

## Long-term data behavior
- **Refresh policy**: refreshDashboard server action fetches the three raw files from raw.githubusercontent.com (main branch), validates, and replaces the single cached snapshot row only on success. Scheduled daily each morning (cron trigger from the build brief) plus a manual 刷新 button. First load is populated by the post-submit refreshDashboard call.
- **Growth**: one snapshot row, overwritten in place; payload is the full report JSON (~756 days × ~11 series + SPX + QDII), a few hundred KB of text — no per-day row growth.
- **Ordering**: series stay in the repo's ascending date order; QDII groups sorted by name at render, matching the original site.
- **Time semantics**: report `date` is the US market session date (America/New_York close); generated_at/fetched_at are UTC instants rendered in the viewer's timezone (Asia/Shanghai). Page shows 数据日期 and 取数时间 distinctly, as the original did.

## Rejected approaches
- **Tried**: scraping or embedding https://ndx5s.pages.dev / its /data.json
  **Why rejected**: the user explicitly said the site will be discontinued; the repo is the upstream source and contains everything the site renders.
- **Tried**: GitHub MCP connector (get_file_contents) as the runtime read path
  **Why rejected**: connector calls are agent-side tools, not available inside server actions; the repo is public, so plain fetch of raw.githubusercontent.com from the action is the direct equivalent and was verified working.
- **Tried**: reimplementing the five indicators from raw market data
  **Why rejected**: violates the user's standing rule 前端不重算指标 and the repo README's invariant that ndx_daily.py's calculations/thresholds stay authoritative.

Imagery not needed: the dashboard is charts and data tables rendered from repo series; the original site uses no photography, and its logo assets are not required for the copy.

## Edit 2026-12-02 — rename + layout optimization
- `NDX投资看板名字改为NDX看板，页面设计你不用完全照搬，可以按需优化` (verbatim edit request). Display name is "NDX看板" in space.json and the HTML title; no data source or computation changed.
- Layout changes (client only): overview gains a big-number headline (latest NDX close, daily change, drawdown — read straight from the report's own ndx/dd arrays, same values the overview paragraph already carried); the five indicator cards go 2-col on phone, 3-col on small screens, one 5-across row on desktop; chart is taller on desktop; the QDII section gains a client-side name search filter. The repo overview paragraph still renders verbatim.

## Edit 2026-12-02 — top simplified, footer sources panel
- `ndx看板顶部文字简化，底部不构成投资建议删除，其他相关来源和更新数据排班布局好看一点` (verbatim edit request). Client-only; no data source or computation changed.
- Top: the verbatim repo overview paragraph is replaced by five compact state chips (name + state from the same report cards) plus the overview's 需关注 alert sentence when present; the headline label drops "纳斯达克100" and the refresh button moves to the headline row.
- Footer: the "仅作市场观察，不构成投资建议。" line is removed. All provenance/update info (previously split between the top meta row and the footer) is consolidated into one bordered "数据与来源" panel: 数据更新 (report date + fetch time), 指标来源 (the report's own five source rows with observed dates), 数据署名 (attributions), and the repo link.
- QDII: the name-search filter added in the previous edit is removed at the user's follow-up request; the section again shows the full four-quadrant list with no search box.

## Edit 2026-12-02 — QDII title total, source time to footer
- `qdii申购额度的源站更新时间也放到底部，qdii申购额度下面小字删除，标题后面加括号（可申购总额度x元）` (verbatim edit request). Client-only; no data source changed.
- The small summary line under the QDII title (group/share counts + source update label) is deleted. The title now reads `QDII申购额度（可申购总额度X元）`, where X = sum of `limit_yuan` over all shares with status `limited` (unlimited shares excluded) — verified against data/qdii.json on 2026-12-02: 16 limited shares sum to ¥130, matching the previously confirmed 总额度. This is a plain sum of repo-published per-share limits, not a recomputed indicator.
- The QDII `source_update_label` (verbatim from qdii.json, e.g. "3小时前") moves to the footer 数据与来源 panel's 数据更新 block as "QDII 源站更新 …", shown only when the label is present.

## Edit 2026-12-02 — QDII 直读飞侠
- `改，看板 QDII 也直读飞侠` (verbatim edit request). The QDII block's source changes from the repo's frozen data/qdii.json snapshot (stuck at 2026-12-01 12:56 because the repo's own QDII workflow step is broken) to a direct read of https://feixia.org/ inside refreshDashboard — both the manual 刷新 button and the daily scheduled refresh use this path, since both call the same action. Parsing/validation/grouping mirror scripts/update_qdii.py (see the FEIXIA section above); the five indicators still come from the repo's reports/latest.html + data/spx_close.json, unchanged.
- Footer: the 数据更新 block's QDII line now shows this direct read's fetch time ("QDII 直读飞侠抓取 <fetched_at>") instead of the source page's relative update label; the QDII title's 可申购总额度 remains the sum of limited shares' limit_yuan (unlimited excluded), computed client-side from the stored groups as before.
- Incidental fix required for the direct read to land at all: the repo's current report (2026-12-01) omits the ry/ma20/ma60 series entirely because every 实际利率 source failed upstream (FRED timeout, Treasury 404; the engine marks the 资金价格 card 数据缺失 and drops its sources row). The artifact's validator previously rejected the whole report on the missing fields, which blocked every refresh — including this QDII read. validateReport now normalizes absent ry/ma20/ma60 to null-filled series of the report's date length before the (unchanged) strict checks; all other validations and the verbatim-rendering rule are untouched. Verified end-to-end in the sandbox: refresh stored report 2026-12-01 plus the FEIXIA block (43 shares / 22 groups / 16 limited / 27 paused, fetched_at = the refresh instant).

## Edit 2026-12-02 — 顶部卡片强调色 + 两行标题
- `ndx看板顶部卡片换个颜色区分，像红利低波一样加个标题？` (verbatim edit request). Client-only styling; no data source or computation changed.
- The top 市场概览 card now uses a new `--overview-bg` theme token (accent-blue gradient over `--surface-alt`, defined for both light and dark schemes) plus a 1px `--accent` border, so it reads as distinct from the five plain indicator cards below. Card contents (headline numbers, alert line, refresh button placement) unchanged.
- A two-line title is added at the top of that card, mirroring the 515450 board's header: first line 「纳斯达克100」 (bold), second line 「NDX」 in small secondary-gray text.

## Edit 2026-12-02 — 仓库改名 zhoupixue/ndx，清除看板内 ndx5s 字样
- `ndx看板里面还有ndx5s，包括其他最下面的来源说明文字你再审核一下` (verbatim edit request). The GitHub repo was renamed from zhoupixue/ndx5s to zhoupixue/ndx (verified live: `curl -s https://raw.githubusercontent.com/zhoupixue/ndx/main/reports/latest.html` returns 200 with the current report; the report JSON itself contains no "ndx5s" string). All artifact references now use the new name: server RAW_BASE fetch URL, the footer 数据仓库 link (URL + visible text), the empty-state copy, code comments, and the space.json cron purpose.
- Footer audit: 数据更新 / 指标来源 rows render the report's own verbatim data (unchanged); 数据署名 lines are the artifact's ATTRIBUTIONS constant and match the report's actual sources (Cboe VIX, Nasdaq NDX, Yahoo Finance, Slickcharts weights, Treasury/FRED real rate) — no stale wording found besides the repo name. The verbatim provenance quotes in the Context section above are kept as historical record of the original build request.

## Edit 2026-12-02 — 界面与交互向红利低波看板对齐（信息量不变）
- `按这版动手` (verbatim edit request, confirming the revised plan: 界面与交互设计优化 only — 信息量原样保留，不删减数据、不折叠 QDII、不收纳卡片信息；数据、指标口径、刷新链路一概不动；设计语言参照 515450-hong-li-di-bo-kan-ban). Client-only restyle of App.tsx + one animation block in theme.css; server, schema, and all data paths untouched.
- Visual system: four type tiers （大数字 34/24px、标题 17px、正文 14px、小灰字 12px）; indicator cards lose their individual borders/backgrounds (whitespace grid; selected card = accent-bg tint + 1.5px inset accent ring, no layout shift); status shown as a small tone-colored dot + neutral text, dot glows (halo ring) when its card is selected; accent color confined to the overview card, status dots, and the selected range pill.
- Layout: cards share one alignment grid (label / value / sub-lines in fixed positions, uniform padding); QDII stays fully expanded in the same four groups, now borderless hairline-divided lists with a semibold group heading and a unified status dot + right-aligned tabular quota per row; footer drops its bordered panel for a hairline-topped key-value layout with every provenance item kept.
- Interaction: range switcher becomes 515450-style pills (solid accent when active, press scale feedback); chart main series 2.5px / secondary 1.5–1.25px, grid opacity lowered to 0.3; tooltips replaced with a custom surface-card tooltip in the 515450 style (bold date, dim labels, right-aligned values) for both the main and drawdown charts; card switching cross-fades the chart area (.chart-in, disabled under prefers-reduced-motion); the overview refresh button (position unchanged, bottom-right) now has three states — 刷新中… while pending, 已更新 ✓ briefly on success, and the existing failure line on error.

## Edit 2026-12-02 — 全页设计系统统一（以红利低波看板为基准）
- `感觉整个页面的一致性还是不好` (verbatim edit request; 实现说明要求一次全页设计系统统一，不再局部打补丁；信息量、数据、指标口径、刷新链路不动；基准为 515450-hong-li-di-bo-kan-ban 的组件语言）. Client-only (App.tsx + theme.css); server, schema, data paths untouched.
- One card spec for every block, taken from the 515450 board's card: surface bg, 1px border, 20px radius (--radius token changed 12px → 20px), 20px padding (p-5), shadow `0 1px 3px rgba(16,20,26,0.06)`. Applied identically to: overview card (keeps its accent border + gradient identity, radius/padding/shadow now match), the five indicator cards (were p-3/xl:p-3.5 + shadow-sm), the chart area (previously bare on the page background — now wrapped in the same card), the four QDII group blocks (were px-4 py-3 + shadow-sm), the footer (previously a borderless hairline panel — now the same card), and the empty state.
- Spacing unified: card-grid gap 12px everywhere (indicator grid was 10px, QDII grid 16px), section gap 24px everywhere (was 20/28/40px mixed).
- Type ladder enforced per role: display numbers 34px (overview) / 24px (card values); section titles 17px semibold (chart title, QDII title, footer title — footer was 14px); card titles 15px semibold (indicator names — the xl:17px bump removed; QDII group names — was 14px); body 14px; small gray text 12px in --dim everywhere (chart note, help source line, footer observed dates, unavailable quotas were --muted; axis ticks were 11px --muted → 12px --dim, matching legend/labels; the overview subtitle NDX sits in the same 12px tier).
- Controls as one family: status dots 8px with the same tone mapping in cards and QDII rows; all pill buttons share one height — refresh, empty-state sync, and the range pills are all 36px tall, full radius (refresh/sync: 1px border, surface bg, accent text, keeping the refresh success/error states; range pills: solid accent when active, per the 515450 spec).

## Edit 2026-12-05 — 图表范围按指标数据长度筛档 + 「全部」+ 切换器照 515450
- `ndx看板可以加5y、10y吗 / 看指标而定，能开的就加，加不了的就不加 / 既然没数据，基本面的1y3y是不是也改一下 / 好 你按刚刚我们聊的改看板` + 两条补充（每图必带「全部」；样式/位置/手感照 515450-hong-li-di-bo-kan-ban；候选 1M/3M/6M/1Y/3Y/5Y/10Y 按序列实际长度筛）。Client-only (App.tsx); server, schema, 数据口径, 刷新链路不动 — 前端不重算指标，范围只是对仓库序列做 slice 显示。
- Live probe 2026-12-05: reports/latest.html (date 2026-12-04) 的 dates 与 ndx/ma200/dd/vix/ry/ma20/ma60/br.* 均为 756 点 (2023-11-30→2026-12-04, 非空 755–756)，eps 快照 40 点 (2026-10-09→2026-12-04)。因此当前快照下：价格/宽度/风险/资金价格显示 1M/3M/6M/1Y/3Y/全部，5Y/10Y 暂不显示；基本面只显示 1M/全部（原先对基本面禁用切换、其余图固定 3M/6M/1Y/3Y 的做法已废止）。
- 筛档规则按序列自身跨度而非共享 dates 长度：span = 该指标主序列首个非空点到末尾的点数（价格=ndx、宽度=max(n50,n200)、风险=vix、资金价格=ry、基本面=eps.dates 长度）；候选 n（交易日）1M=21、3M=63、6M=126、1Y=252、3Y=756、5Y=1260、10Y=2520，n ≤ span 才显示，「全部」(n=∞) 恒显示。仓库引擎日后把历史拉长时，价格/VIX/实际利率的 span 变长会自动放出 5Y/10Y，宽度早期点仍为空、span 约 4 年则不会出现 5Y/10Y — 无需再改前端。
- 基本面图此前忽略 range 且按钮 disabled；现在同样按 range 切片（快照模式下 1M=最近 21 个快照点，全部=40 点），快照注文案在非全部时去掉「采用全部快照日期」。
- 每个指标各自记住所选档位（默认长序列 1Y、基本面 全部）；记住的档位不在当前可达集合内时回退到「全部」。
- 切换器照 515450 的 BoardCard 实现逐项对齐：容器 `mb-2 flex flex-wrap items-center gap-1`、role=group aria-label「走势图时间范围」位于图表正上方；按钮 `min-h-8 rounded-full px-3 text-[13px] font-medium`，选中态内联样式 accent 底白字、未选 dim 字，无边框无缩放动画；aria-label 用 515450 同款「显示近 X走势 / 显示全部历史走势」；图例行右侧加同款 ml-auto 范围说明（近 X / 自 <起始日期> 起）。此前全页统一时定的 range pills 36px 高 + active:scale-95 被本次指定样式覆盖，仅限范围切换器，刷新/同步按钮不变。

## Edit 2026-12-05 — 「全部没反应 / 5Y·10Y 按钮没出来」排查（客户端无改动）
- `点全部都没有反应，有5y 10y数据的按钮也要加` (verbatim edit request)。排查结论：客户端逻辑无缺陷，根源在上游报告尚未换代。
- 实测（审计 probe 逐个点击）：价格图 1Y→全部、3Y→全部 均正常切换（pressed 态与右侧说明「近 1Y」→「自 2023-11-30 起」同步变化）；但当前数据恰为 756 点 = 3Y 满档，3Y 与「全部」画出的曲线逐像素相同，用户感知的「没反应」即此。5Y/10Y 不出现同理：按既定规则 n ≤ span 才显示，span=756 < 1260/2520。
- 上游状态（2026-12-05 实查）：仓库引擎放开 2520 的提交 57f0800 已于 02:32Z 推送，ndx_daily.py 现为 N_VIEW=2520、treasury_real 回溯 11 年、各模块 align 到价格全索引后切片（故新报告里所有序列仍等长 2520、宽度为前段 null，客户端校验与 span 规则可直接承接）；但 reports/latest.html 仍是 02:29Z 生成的 756 点旧报告（generated_at 2026-12-05T02:29:25Z）。原因：daily.yml 的 workflow_dispatch/push 路径走 update_daily.py --catch-up，catch_up_day 对已发布的交易日（2026-12-04）返回 None 直接跳过；QDII 每小时工作流的 catch-up 步骤同理。2520 点报告只能由 schedule 路径在新交易日收盘后生成——即 2026-12-07（周一）美股收盘后、北京时间 12-08 约 05:20 落盘，本看板 07:30 定时刷新拉入后，价格/VIX/资金价格自动出现 5Y/10Y、宽度到 3Y、基本面不变，无需再改前端。在此之前任何刷新拉到的仍是 756 点报告。
- 本次未改客户端/服务端代码（凭空加 5Y/10Y 按钮只会得到与 3Y 相同的假档位，违背用户定的「够不着的档不显示」规则）；若需提前拿到 10 年报告，须在仓库侧手动跑一次引擎并提交 reports/latest.html（属仓库运维线，不在本看板内）。

## Edit 2026-12-05 — 「全部≠10Y / 全部时无数据时段不显示 / SPX 不全」三联修复
- `全部不等于10年，前四个卡片我点了都和10年一样没变化；点全部时没有数据的时间就不显示了，包括风险等；其中市场风险模块，spx数据不全` (verbatim edit request) + 追问 `基本面你能取到多久的数据`。
- 诊断（证据包快照 + 线上仓库 + 探针实测三方一致）：当前报告恰为 2520 点（2016-11-25→2026-12-04），ndx/vix/ry 跨度正好 2520 = 10Y 满档，故 10Y 与「全部」是同一批数据、曲线必然相同；宽度 n50/n200 首个非空点在 2023-02-15/2023-09-21（955/805 点）；SPX 仓库文件只有 850 行（2023-07-19 起）；EPS 快照 40 点（2026-10-09 起）。
- 「没有数据的时间不显示」的实测根源：长区间（>500 点）X 轴刻度格式器只给 1 月的行留年份、其余返回空串，而 Recharts 实际挑中的刻度几乎不落在 1 月行上——探针截图里宽度/风险「全部」视图的时间轴完全空白，无任何年份。改法：长视图改用显式年份刻度（可见行内每个日历年的首个交易日作 tick，格式器恒显示年份），短视图不变。
- 「全部=10Y」的改法（客户端筛档规则收紧）：有限档位仅当 n < span（真能收窄视图）时才出现；n == span 的档位与「全部」逐点相同，不再挂出。当前数据下价格/风险/资金价格显示到 5Y＋全部（5Y 与全部明显不同），宽度仍 3Y＋全部，基本面仍 1M＋全部；仓库历史一旦超过 2520 点，10Y 自动回归且与「全部」天然不同。让「全部」真比 10Y 更长，须仓库引擎把报告窗口拉过 2520 点（价格源 Yahoo ^NDX 可回溯更久）——属仓库运维线，不在本看板内，本看板不重算、不造数。
- SPX 改法（服务端）：refreshDashboard 改为直读 Cboe 官方 SPX 历史 CSV 全量（见上 Tested sources 新条目），仓库 spx_close.json 降为兜底；对齐后 SPX 覆盖全部 2520 个报告日期，风险图「全部」下蓝线铺满全轴。署名行相应改为「VIX、SPX © Cboe Global Markets」。
- 宽度/SPX 起点注：长视图里某序列晚于时间轴起点才开始有数时，图下加一行注（宽度：「宽度数据自 2023-02-15 起，此前无成分股历史数据。」；SPX 同理），空段不再是无声空白。SPX 补全后该注在当前数据下不再触发，宽度注仍在。
- 基本面可取长度（回答用户追问）：仓库 EPS 只有每日快照一条路，快照自 2026-10-09 开始积累，现有 40 个交易日（约 2 个月），每天新增一个点；引擎的备用模式是分析师约 90 天修正趋势（5 个节点）。2026-10-09 之前没有 EPS 历史数据存在，取不到更长——不是看板截断。

## Edit 2026-12-05 — 来源与日期进卡片、页脚只留署名一行
- `把数据来源和更新日期直接放入5个指标卡片内，底部只留署名与许可` (verbatim edit request)。Client-only (App.tsx)；服务端、数据口径、刷新链路不动。
- 五卡各加一行来源标注，取自报告自带的 sources 行（按 SOURCE_NAMES 与卡片一一对应）：`来源 {来源} · 更新 {该指标观测日期}`；盈利预期卡（Forward EPS）日期措辞用「报告归属」：`来源 … · 报告归属 {日期}`。日期按各自来源的实际观测日期，不统一写报告日期——当前报告（2026-12-04）：价格 Yahoo ^NDX·2026-12-04、宽度 Yahoo 成分股日线自行计算·2026-12-04、VIX CBOE 官方 CSV·2026-12-04、实际利率 Treasury 实际收益率曲线·2026-12-03、Forward EPS Yahoo 成分股 forwardEps 调和加权（Slickcharts 权重）·2026-12-04。
- 资金价格卡原有的「观测日期 2026-12-03」子行与新来源行合并：渲染时过滤掉以「观测日期」开头的子行（仅当该卡 sources 行存在时），日期由实际利率 sources 行给出，不重复显示。
- 页脚「数据与来源」整段（数据更新、指标来源清单、数据署名、数据仓库链接）删除，只留一行：`数据来源：Yahoo Finance、CBOE、美国财政部、FRED、Slickcharts 等公开来源，版权归各自权利方所有并遵循其使用条款；本页仅供个人研究，不构成投资建议。` 服务端 payload 的 attributions 字段保留（schema 不变），仅不再渲染。帮助面板内的「最新观测：… · 来源：…」行已于 2026-12-05 按用户要求删除（来源与日期只在卡片内出现一次，帮助面板只保留指标解读规则）；QDII 区块、五卡数值与状态、图表与刷新行为不变。

## Edit 2026-12-05 — 结尾恢复原来的署名与仓库地址
- `结尾就用原来的署名和仓库地址` (verbatim edit request)。Client-only (App.tsx)；服务端、数据口径、刷新链路不动。
- 上一版页脚的一行「数据来源：Yahoo Finance、CBOE、…等公开来源，版权归各自权利方所有并遵循其使用条款；本页仅供个人研究，不构成投资建议。」删除，结尾改回原「数据与来源」面板里的署名与仓库地址两部分（原文经 2026-12-05T04-55 审计 document-text.txt 核对）：署名两行直接渲染 payload.attributions（服务端 ATTRIBUTIONS 常量，此前仅停止渲染、数据未删）——「VIX、SPX © Cboe Global Markets；NDX © Nasdaq, Inc.；行情及分析师数据：Yahoo Finance；权重：Slickcharts。」与「10Y 实际利率：U.S. Department of the Treasury / Federal Reserve H.15，via FRED。」；其后一行「数据仓库：github.com/zhoupixue/ndx」链接到 https://github.com/zhoupixue/ndx（新窗口打开）。卡片内的来源/日期行、帮助面板、QDII 与图表均不变；原面板的「数据更新 / 指标来源」清单不恢复（来源与日期已按上一版要求进卡片）。

## Edit 2026-12-05 — 没有数据就不要显示：时间轴按各图自身序列裁剪
- `没有数据就不要显示` (verbatim edit request，用户附市场宽度「全部」截图：轴从 2017 铺起、2023 年前整段空白）+ 父任务明确规则：每个图表的时间轴按它自己序列的首个非空点裁剪，无数据时段整段不显示、不留空白；尾端按最后一个非空点同理裁剪；范围档位逻辑（按长度筛、与全部相同则不挂）不变。Client-only (App.tsx)；服务端、数据口径、刷新链路不动。
- 实现：buildModel 新增 trimToData(rows, keys)——在按 range 切片之后，按该图展示序列（价格 ndx/ma200/dd、宽度 n50/n200、风险 vix/spx、资金价格 ry/ma20/ma60、基本面 ndxIdx/epsIdx）中任一非空的首/末行裁剪行集；序列全空时原样透传（保持既有缺失呈现）。效果：宽度「全部」轴自 2023-02-15（n50 首点）起；长报告进来后资金价格轴自 2003 年起、不跟全局 1985 年轴留空白；价格/风险/基本面同理按各自序列裁剪。图例行右侧原有「自 <起始日期> 起」说明保留，现显示裁剪后的真实起点。
- 宽度图原「宽度数据自 2023-02-15 起，此前无成分股历史数据。」注释删除——轴本身已说明起点。风险图 SPX 晚于轴起点时的「SPX 对照数据自 … 起」注保留（SPX 是对照线，VIX 主序列先行时仍需说明）。

## Edit 2026-12-05 — 页脚去掉数据仓库行，署名前加「数据署名：」
- `不要数据仓库，加"数据署名："换行接着来源` (verbatim edit request)。Client-only (App.tsx)；服务端、数据口径、刷新链路不动。
- 页脚删除「数据仓库：github.com/zhoupixue/ndx」链接行；署名两行之前新增一行「数据署名：」作为标题，紧接着换行渲染 payload.attributions 两行原文不变。卡片内来源/日期行、帮助面板、QDII 与图表均不变。

## Edit 2026-12-05 — 更正：署名合并为一行
- 用户更正上一条：署名只一行。页脚最后仅一行文字：「数据署名：」开头，原两行署名内容合并在同一行（去掉各行末尾句号、以分号衔接、末尾补句号），不换行、不分段；「数据仓库」行仍删除。Client-only (App.tsx) 页脚块，其他任何地方未动。

## Edit 2026-12-16 — QDII 改读仓库快照 data/qdii.json（取代直读飞侠）
- 飞侠 2026-12-16 起额度改验证后异步下发，直读拿不到数据；仓库 scripts/update_qdii.py 已换替代源（qdii.qinguanghui.com 公开 JSON，只取原 43 个代码、总额口径不变）并由每小时工作流写 data/qdii.json。看板前端随之改读该快照（fetchJson("data/qdii.json")，与 spx_close.json 同一模式），飞侠 HTML 解析与内嵌配对表、qdiiMissingCounts 计数全部删除——配对与缺失确认都在 update_qdii.py 里完成。
- 校验镜像 update_qdii.py 的 validate_snapshot：schema_version=1、source 为 FEIXIA（换源前旧快照）或 QINGUANGHUI（带 source_date）、份额代码唯一且数量与 share_count 一致、状态/额度一致性、counts 复算、限额合计与 source_total_yuan 差 ≤0.001、groups 成员与 funds 全等。任一失败保留上一版 QDII 块、不阻塞 NDX 刷新（不变）。
- 存储的 QDII 块形状不变 {fetched_at, source_update_label, share_count, group_count, counts {limited, paused}, groups[]}；fetched_at 与 source_update_label 改为快照自带值（采集时刻 / 数据源日期），不再是直读时刻 / 页面相对标签。五指标与 SPX 路径不变。
