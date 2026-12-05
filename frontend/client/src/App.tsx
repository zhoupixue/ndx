import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Area,
AreaChart,
CartesianGrid,
Line,
LineChart,
ReferenceLine,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Dash = ApiResponse<typeof api, "getDashboard">;
type Payload = NonNullable<Dash["payload"]>;
type Report = Payload["report"];
type Qdii = NonNullable<Payload["qdii"]>;
type QdiiGroup = Qdii["groups"][number];

const TITLES = ["价格走势", "市场宽度", "市场风险", "资金价格", "盈利与估值"];
const SOURCE_NAMES = ["价格", "宽度", "VIX", "实际利率", "Forward EPS"];
const RULES = [
  "价格沿用 NDX 收盘点位。回撤 =（价格 / 累计历史高点 − 1）× 100；同时观察 252 日高点和 MA200。回撤高于 −5% 为正常，−5% 至 −10% 为轻度回撤，−10% 至 −20% 为回调，其余为熊市区。MA200 相对 20 个交易日前的变化高于 0.3% 为上行，低于 −0.3% 为下行。",
  "图中仅展示 NDX 成分股站上 MA50、MA200 的比例；状态沿用原四项比例的综合平均口径。大于 70% 为强，大于 50% 为中性偏强，大于 30% 为偏弱，其余为弱。有效样本不足成分股的 60% 时标为缺失；价格距高点不足 3% 且宽度平均较 20 个交易日前下降超过 5 个百分点时提示背离。当前成分股回溯，不是历史成分股复原。",
  "VIX 小于 15 为低波动，小于 20 为正常，小于 30 为紧张，其余为恐慌。5 日、20 日变化按交易日比较；最近 10 日峰值较 10 个交易日前上升至少 25%，且现值较峰值回落至少 15%，标记冲高回落。",
  "10 年期实际利率采用原始观测序列计算均线和状态。MA20 高于 MA60 且现值高于 MA20 为上行通道；MA20 低于 MA60 且现值低于 MA20 为下行通道；其余为震荡。5 日、20 日变化换算为 bp（1 个百分点 = 100 bp）。图表按原逻辑对齐到 NDX 交易日并前向填充。",
  "成分股 Forward EPS / 价格按有效权重加权得到盈利收益率；NDX Forward EPS = NDX × 盈利收益率，Forward PE = 1 / 盈利收益率。至少 20 条快照后使用原快照趋势，否则采用分析师明年 EPS 的 90/60/30/7/0 天修正。EPS 下跌而价格上涨为盈利不支撑；EPS 下跌为盈利走弱；价格涨幅超过 EPS 增幅 3 个百分点为估值扩张；其余为盈利支撑。",
];
type RangeKey = "1M" | "3M" | "6M" | "1Y" | "3Y" | "5Y" | "10Y" | "ALL";

// Range switcher, aligned with the 515450 board (same keys, labels and
// slicing idea): candidates are trading-day counts (1M≈21 … 10Y≈2520)
// plus 全部. Which candidates a chart actually shows is decided per
// indicator from that series' own span — see availableRanges().
const ALL_RANGES: Array<{ key: RangeKey; label: string; n: number }> = [
  { key: "1M", label: "1M", n: 21 },
  { key: "3M", label: "3M", n: 63 },
  { key: "6M", label: "6M", n: 126 },
  { key: "1Y", label: "1Y", n: 252 },
  { key: "3Y", label: "3Y", n: 756 },
  { key: "5Y", label: "5Y", n: 1260 },
  { key: "10Y", label: "10Y", n: 2520 },
  { key: "ALL", label: "全部", n: Number.POSITIVE_INFINITY },
];

/** Span of a series: points from its first non-null value to the end. */
function seriesSpan(arr: Array<number | null> | undefined): number {
  if (!arr || arr.length === 0) return 0;
  const first = arr.findIndex((v) => v != null);
  return first < 0 ? 0 : arr.length - first;
}

/**
 * Effective data span for each indicator's own series. The report's
 * shared dates array is NOT the measure: when the engine lengthens
 * history, price/VIX/实际利率 can reach 5Y/10Y while 宽度 stays at
 * ~4Y (its early points stay null) and EPS keeps its own short
 * snapshot dates — the first-non-null span captures exactly that.
 */
function indicatorSpan(payload: Payload, cur: number): number {
  const r = payload.report;
  if (cur === 0) return seriesSpan(r.ndx);
  if (cur === 1) return Math.max(seriesSpan(r.br.n50), seriesSpan(r.br.n200));
  if (cur === 2) return seriesSpan(r.vix);
  if (cur === 3) return seriesSpan(r.ry);
  return r.eps?.dates.length ?? 0;
}

/**
 * Reachable tiers for this indicator + 全部, always. A finite tier is
 * offered only when it strictly narrows the view (n < span): a tier
 * whose length equals the series' full span would draw exactly the
 * same chart as 全部 — with a 2520-point report, 10Y ≡ 全部 on the
 * full-length series — so it stays hidden until the series grows
 * past it, at which point it reappears and 全部 ≠ that tier again.
 * Every offered button therefore visibly changes the chart.
 */
function availableRanges(
  payload: Payload,
  cur: number,
): Array<{ key: RangeKey; label: string; n: number }> {
  const span = indicatorSpan(payload, cur);
  return ALL_RANGES.filter((r) => r.key === "ALL" || r.n < span);
}

/** Status tones: the dot carries the color; text stays neutral. */
const TONE_HEX: Record<string, { light: string; dark: string }> = {
  ok: { light: "#1baf7a", dark: "#1baf7a" },
  warn: { light: "#b97e10", dark: "#e0a02e" },
  bad: { light: "#e34948", dark: "#e34948" },
};

function toneHex(tone: string, dark: boolean): string {
  const t = TONE_HEX[tone] ?? { light: "#898781", dark: "#898781" };
  return dark ? t.dark : t.light;
}

function useDark(): boolean {
  const [dark] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  return dark;
}

function fmt(v: number | null | undefined, unit: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return (
    v.toLocaleString("zh-CN", { maximumFractionDigits: unit === "点" ? 0 : 2 }) + unit
  );
}

type Row = Record<string, number | string | null>;

interface SeriesDef {
  key: string;
  label: string;
  color: string;
  unit: string;
  dash?: string;
  right?: boolean;
  /** Main series draw at 2.5, secondary series thinner. */
  width: number;
}

interface ChartModel {
  rows: Row[];
  series: SeriesDef[];
  unit: string;
  domain?: [number, number];
  refs?: number[];
  note?: string;
  drawdown?: boolean;
}

/**
 * Crop rows to this chart's own data span: the first and last rows
 * where at least one of the chart's displayed series is non-null.
 * Stretches with no data at all are not drawn — the axis starts and
 * ends with the series itself instead of following the report's
 * shared (longest) timeline and leaving blank years at either end.
 * If the series are entirely null, rows pass through unchanged.
 */
function trimToData(rows: Row[], keys: string[]): Row[] {
  let first = -1;
  let last = -1;
  rows.forEach((row, i) => {
    if (keys.some((k) => row[k] != null)) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first < 0) return rows;
  return rows.slice(first, last + 1);
}

function buildModel(
  payload: Payload,
  cur: number,
  range: number,
  colors: string[],
): ChartModel | null {
  const r = payload.report;
  if (cur === 4) {
    const e = r.eps;
    if (!e) return null;
    const allRows = e.dates.map((d, i) => ({
      date: d,
      ndxIdx: e.ndx[i] ?? null,
      epsIdx: e.eps[i] ?? null,
    }));
    const rows = trimToData(
      range === Number.POSITIVE_INFINITY ? allRows : allRows.slice(-range),
      ["ndxIdx", "epsIdx"],
    );
    return {
      rows,
      series: [
        { key: "ndxIdx", label: "NDX（起点=100）", color: colors[0] ?? "#2a78d6", unit: "", width: 2.5 },
        { key: "epsIdx", label: "Forward EPS（起点=100）", color: colors[1] ?? "#eb6834", unit: "", dash: "5 3", width: 1.5 },
      ],
      unit: "",
      note:
        e.mode === "快照"
          ? range === Number.POSITIVE_INFINITY
            ? "EPS 来自每日快照；采用全部快照日期。"
            : "EPS 来自每日快照。"
          : "快照不足 20 条，采用分析师约 90 天修正趋势，保留五个原始节点。",
    };
  }
  const all: Row[] = r.dates.map((d, i) => ({
    date: d,
    ndx: r.ndx[i] ?? null,
    ma200: r.ma200[i] ?? null,
    dd: r.dd[i] ?? null,
    vix: r.vix[i] ?? null,
    spx: payload.spx ? (payload.spx[i] ?? null) : null,
    ry: r.ry[i] ?? null,
    ma20: r.ma20[i] ?? null,
    ma60: r.ma60[i] ?? null,
    n50: r.br.n50[i] ?? null,
    n200: r.br.n200[i] ?? null,
  }));
  // Each chart's axis follows its own series' span, not the shared
  // timeline: 宽度 crops to its first breadth point, 资金价格 to its
  // first 实际利率 point, and so on — no empty leading/trailing years.
  const trimKeys =
    cur === 0
      ? ["ndx", "ma200", "dd"]
      : cur === 1
        ? ["n50", "n200"]
        : cur === 2
          ? ["vix", "spx"]
          : ["ry", "ma20", "ma60"];
  const rows = trimToData(all.slice(-range), trimKeys);
  if (cur === 0) {
    return {
      rows,
      series: [
        { key: "ndx", label: "NDX", color: colors[0] ?? "#2a78d6", unit: "点", width: 2.5 },
        { key: "ma200", label: "MA200", color: colors[1] ?? "#eb6834", unit: "点", dash: "5 3", width: 1.5 },
      ],
      unit: "点",
      drawdown: true,
    };
  }
  if (cur === 1) {
    // Rows are already cropped to the breadth series' own span (see
    // trimToData), so the axis itself shows where the data starts —
    // no explanatory note needed.
    return {
      rows,
      series: [
        { key: "n50", label: "NDX · MA50", color: colors[1] ?? "#eb6834", unit: "%", width: 2.5 },
        { key: "n200", label: "NDX · MA200", color: colors[1] ?? "#eb6834", unit: "%", dash: "5 3", width: 1.5 },
      ],
      unit: "%",
      domain: [0, 100],
      refs: [50],
    };
  }
  if (cur === 2) {
    const hasSpx = rows.some((row) => row.spx != null);
    const firstSpx = rows.find((row) => row.spx != null);
    const spxStartsLate =
      firstSpx && rows[0] && firstSpx.date !== rows[0].date;
    return {
      rows,
      series: [
        { key: "vix", label: "VIX", color: colors[3] ?? "#6250d6", unit: "", width: 2.5 },
        ...(hasSpx
          ? [{ key: "spx", label: "SPX", color: colors[0] ?? "#2a78d6", unit: "点", right: true, width: 1.5 } as SeriesDef]
          : []),
      ],
      unit: "",
      refs: [20, 30],
      note: !hasSpx
        ? "SPX 数据缺失，暂不展示对照曲线。"
        : spxStartsLate
          ? `SPX 对照数据自 ${String(firstSpx.date)} 起。`
          : undefined,
    };
  }
  return {
    rows,
    series: [
      { key: "ry", label: "10Y 实际利率", color: colors[0] ?? "#2a78d6", unit: "%", width: 2.5 },
      { key: "ma20", label: "MA20", color: colors[1] ?? "#eb6834", unit: "%", dash: "5 3", width: 1.5 },
      { key: "ma60", label: "MA60", color: colors[2] ?? "#1baf7a", unit: "%", dash: "2 3", width: 1.25 },
    ],
    unit: "%",
  };
}

/** Tooltip in the 红利低波 board's style: surface card, bold date, dim labels. */
function ChartTip({
  active,
  payload,
  label,
  units,
  fallbackUnit,
}: {
  active?: boolean;
  payload?: Array<{ name?: unknown; value?: unknown; color?: string }>;
  label?: unknown;
  units: Record<string, string>;
  fallbackUnit: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs shadow-md">
      <div className="font-semibold text-[var(--text)]">{String(label ?? "")}</div>
      <div className="mt-1 space-y-0.5">
        {payload.map((entry, i) => {
          const name = String(entry.name ?? "");
          const num = typeof entry.value === "number" ? entry.value : null;
          return (
            <div key={`${name}-${i}`} className="flex items-center gap-1.5 text-[var(--dim)]">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: entry.color ?? "var(--muted)" }}
              />
              <span>{name}</span>
              <span className="ml-auto pl-3 font-medium tabular-nums text-[var(--text)]">
                {fmt(num, units[name] ?? fallbackUnit)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function quotaOf(group: QdiiGroup): { available: boolean; label: string; tone: string } {
  if (group.shares.some((s) => s.status === "unlimited")) {
    return { available: true, label: "不限购", tone: "ok" };
  }
  const limits = group.shares
    .filter((s) => s.status === "limited")
    .map((s) => s.limit_yuan)
    .filter((v): v is number => v != null);
  if (limits.length > 0) {
    const max = Math.max(...limits);
    return {
      available: true,
      label: `${max.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}元`,
      tone: "warn",
    };
  }
  return { available: false, label: "暂停申购", tone: "muted" };
}

function QdiiSection({ qdii, dark }: { qdii: Qdii; dark: boolean }) {
  const sections = [
    { index: "ndx", label: "纳指", available: true },
    { index: "spx", label: "标普", available: true },
    { index: "ndx", label: "纳指", available: false },
    { index: "spx", label: "标普", available: false },
  ];
  const funds = qdii.groups
    .map((group) => ({ group, quota: quotaOf(group) }))
    .sort((a, b) => a.group.name.localeCompare(b.group.name, "zh-CN"));
  // 可申购总额度 = 所有限购份额的单日限额之和（不限购份额不计入）。
  const totalLimit = qdii.groups
    .flatMap((g) => g.shares)
    .filter((s) => s.status === "limited" && s.limit_yuan != null)
    .reduce((sum, s) => sum + (s.limit_yuan ?? 0), 0);
  return (
    <section aria-labelledby="qdii-title" className="mt-6">
      <h2 id="qdii-title" className="text-[17px] font-semibold">
        QDII额度（总
        {totalLimit.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}元）
      </h2>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {sections.map((section) => {
          const rows = funds.filter(
            (f) => f.group.index === section.index && f.quota.available === section.available,
          );
          return (
            <div
              key={`${section.index}-${section.available}`}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_1px_3px_rgba(16,20,26,0.06)]"
            >
              <h3 className="border-b border-[var(--border)] pb-2 text-[15px] font-semibold">
                {section.label} · {section.available ? "有额度" : "无额度"}
              </h3>
              <ul
                aria-label={`${section.label}${section.available ? "有额度" : "无额度"}`}
                className="divide-y divide-[var(--border)]"
              >
                {rows.length === 0 ? (
                  <li className="py-2.5 pb-0 text-sm text-[var(--dim)]">暂无基金</li>
                ) : (
                  rows.map(({ group, quota }) => (
                    <li
                      key={group.id}
                      className="flex items-baseline justify-between gap-3 py-2.5 last:pb-0"
                    >
                      <span className="min-w-0 text-sm leading-snug">{group.name}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: toneHex(quota.tone, dark) }}
                        />
                        <span
                          className={`whitespace-nowrap text-sm font-medium tabular-nums ${
                            quota.available ? "" : "text-[var(--dim)]"
                          }`}
                        >
                          {quota.label}
                        </span>
                      </span>
                    </li>
                  ))
                )}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const dark = useDark();
  const colors = dark
    ? ["#3987e5", "#d95926", "#199e70", "#9085e9"]
    : ["#2a78d6", "#eb6834", "#1baf7a", "#6250d6"];
  const [cur, setCur] = useState(0);
  // Each indicator remembers its own range; defaults mirror the 515450
  // board's habit (1Y for the long series, 全部 for the short EPS one).
  const [rangeByCur, setRangeByCur] = useState<Record<number, RangeKey>>({
    0: "1Y",
    1: "1Y",
    2: "1Y",
    3: "1Y",
    4: "ALL",
  });
  const [hidden, setHidden] = useState<string[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshOk, setRefreshOk] = useState(false);

  useEffect(() => {
    if (!refreshOk) return;
    const t = setTimeout(() => setRefreshOk(false), 2500);
    return () => clearTimeout(t);
  }, [refreshOk]);

  const dash = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const refresh = useMutation({
    mutationFn: async () => api.refreshDashboard({}),
    onSuccess: () => {
      setRefreshError(null);
      setRefreshOk(true);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => {
      setRefreshOk(false);
      setRefreshError(e instanceof Error ? e.message : "刷新失败，请稍后重试");
    },
  });

  const payload = dash.data?.payload ?? null;

  // Ranges offered for the current indicator: only the tiers its own
  // series can reach, plus 全部. If the remembered tier is not among
  // them (e.g. 1Y on the ~2-month EPS series), fall back to 全部.
  const ranges = useMemo(
    () => (payload ? availableRanges(payload, cur) : []),
    [payload, cur],
  );
  const storedRange = rangeByCur[cur] ?? "ALL";
  const rangeKey: RangeKey = ranges.some((r) => r.key === storedRange)
    ? storedRange
    : "ALL";
  const rangeOpt = ALL_RANGES.find((r) => r.key === rangeKey);
  const rangeN = rangeOpt?.n ?? Number.POSITIVE_INFINITY;
  const rangeLabel =
    rangeKey === "ALL" ? (rangeOpt?.label ?? "全部") : rangeKey;

  const model = useMemo(
    () => (payload ? buildModel(payload, cur, rangeN, colors) : null),
    [payload, cur, rangeN, colors],
  );

  const unitByKey = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of model?.series ?? []) map[s.label] = s.unit;
    return map;
  }, [model]);

  // Long views (>500 points) get explicit year ticks — the first
  // trading day of each calendar year in the visible rows. The old
  // formatter blanked every tick that wasn't a January row, and the
  // ticks Recharts happens to pick almost never land on one, so long
  // views rendered with a completely empty time axis.
  const isLongView = (model?.rows.length ?? 0) > 500;
  const xTicks = useMemo(() => {
    if (!model || model.rows.length <= 500) return undefined;
    const seen = new Set<string>();
    const ticks: string[] = [];
    const tickIdx: number[] = [];
    model.rows.forEach((row, i) => {
      const d = String(row.date);
      const year = d.slice(0, 4);
      if (!seen.has(year)) {
        seen.add(year);
        ticks.push(d);
        tickIdx.push(i);
      }
    });
    // A stub first year (the series starts 2016-11-25, so "2016" sits
    // ~25 trading days before "2017") makes the first two labels
    // collide — drop the stub; the 自…起 caption states the true start.
    if (tickIdx.length >= 2 && (tickIdx[1] ?? 0) - (tickIdx[0] ?? 0) < 60) {
      ticks.shift();
    }
    // Very long spans (资金价格 back to 2003, 价格 back further) carry
    // more year labels than a phone-width axis can hold — stride the
    // labels so neighbours never overlap; unticked years simply have
    // no label, the curve itself is unaffected.
    if (ticks.length > 12) {
      const step = Math.ceil(ticks.length / 12);
      return ticks.filter((_, i) => i % step === 0);
    }
    return ticks;
  }, [model]);

  const tickFmt = (d: string): string =>
    isLongView ? d.slice(0, 4) : d.slice(2, 7);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-[1240px] px-3.5 pb-10 pt-2 sm:px-5">
        {dash.isPending ? (
          <p className="py-16 text-center text-sm text-[var(--dim)]" role="status">
            正在加载…
          </p>
        ) : !payload ? (
          <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-5 py-16 text-center shadow-[0_1px_3px_rgba(16,20,26,0.06)]">
            <h2 className="text-[17px] font-semibold">数据缺失</h2>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
              还没有同步到日报。点下方按钮从 GitHub 仓库 zhoupixue/ndx 读取最新数据。
            </p>
            <button
              type="button"
              aria-label="从 GitHub 仓库同步数据"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
              className="mt-4 min-h-9 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--accent)] transition active:scale-95 disabled:opacity-50"
            >
              {refresh.isPending ? "同步中…" : "从 GitHub 同步"}
            </button>
            {refreshError ? (
              <p className="mt-3 text-sm text-[var(--bad)]">{refreshError}</p>
            ) : null}
          </div>
        ) : (
          <>
            <section
              aria-label="市场概览"
              className="relative rounded-[var(--radius)] border border-[var(--accent)] p-5 shadow-[0_1px_3px_rgba(16,20,26,0.06)]"
              style={{ background: "var(--overview-bg)" }}
            >
              <div className="mb-2.5">
                <h1 className="text-[17px] font-bold">纳斯达克100</h1>
                <div className="mt-0.5 text-xs font-medium text-[var(--dim)]">
                  NDX
                </div>
              </div>
              <OverviewHeadline report={payload.report} />
              <OverviewText report={payload.report} />
              {refreshError ? (
                <p className="mt-1.5 text-xs text-[var(--bad)]">
                  刷新失败，已保留上一版数据：{refreshError}
                </p>
              ) : null}
              <button
                type="button"
                aria-label="刷新数据"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
                className={`absolute bottom-5 right-5 min-h-9 rounded-full border px-4 text-sm font-medium transition active:scale-95 disabled:opacity-50 ${
                  refreshOk && !refresh.isPending
                    ? "border-[var(--ok)] text-[var(--ok)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--accent)]"
                }`}
              >
                {refresh.isPending ? "刷新中…" : refreshOk ? "已更新 ✓" : "刷新"}
              </button>
            </section>

            <section aria-label="五大指标" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {payload.report.cards.map((card, i) => {
                const selected = i === cur;
                const dot = toneHex(card.st[1], dark);
                // Per-card provenance line: this indicator's own source
                // and observed date from the report's sources rows.
                const src = payload.report.sources.find(
                  (s) => s[0] === SOURCE_NAMES[i],
                );
                return (
                  <button
                    key={card.t}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${card.t} ${card.st[0]}`}
                    onClick={() => {
                      setCur(i);
                      setHidden([]);
                      setHelpOpen(false);
                    }}
                    className={`flex cursor-pointer flex-col rounded-[var(--radius)] border px-2.5 py-3.5 text-left shadow-[0_1px_3px_rgba(16,20,26,0.06)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98] sm:p-5 ${
                      i === 4 ? "col-span-2 sm:col-span-1" : ""
                    } ${
                      selected
                        ? "border-[var(--accent)] bg-[var(--accent-bg)]"
                        : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--muted)]"
                    }`}
                  >
                    <span className="flex flex-nowrap items-center justify-between gap-x-0.5 sm:gap-x-1">
                      <span className="whitespace-nowrap text-sm font-semibold sm:text-[15px]">
                        <span className="mr-1 text-[var(--dim)]">
                          {card.t.slice(0, 2)}
                        </span>
                        {card.t.slice(3)}
                      </span>
                      <span className="flex shrink-0 items-center gap-0 whitespace-nowrap sm:gap-1">
                        <span
                          className="flex items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-1 text-xs font-semibold sm:gap-1.5 sm:px-2"
                          style={{ backgroundColor: `${dot}26`, color: dot }}
                        >
                          <span
                            aria-hidden="true"
                            className="inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: dot }}
                          />
                          {card.st[0]}
                        </span>
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={`h-2.5 w-2.5 shrink-0 text-[var(--muted)] transition-transform duration-200 sm:h-3.5 sm:w-3.5 ${
                            selected ? "rotate-180" : ""
                          }`}
                        >
                          <path d="M4 6l4 4 4-4" />
                        </svg>
                      </span>
                    </span>
                    <span className="mt-1.5 text-2xl font-semibold tabular-nums">
                      {card.v}
                    </span>
                    {card.s
                      .filter(Boolean)
                      // The 资金价格 card's own 「观测日期 …」 sub-line is
                      // merged into the provenance line below (same date,
                      // from the 实际利率 sources row) — never shown twice.
                      // Kept when the sources row itself is missing.
                      .filter((line) => !(src && line.startsWith("观测日期")))
                      .map((line) => (
                        <span
                          key={line}
                          className="text-xs leading-relaxed text-[var(--dim)]"
                        >
                          {line}
                        </span>
                      ))}
                    {src ? (
                      <span className="text-xs leading-relaxed text-[var(--dim)]">
                        {i === 4
                          ? `来源 ${src[1]} · 报告归属 ${src[2]}`
                          : `来源 ${src[1]} · 更新 ${src[2]}`}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </section>

            <section aria-labelledby="chart-title" className="mt-6">
              <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_1px_3px_rgba(16,20,26,0.06)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="chart-title" className="text-[17px] font-semibold">
                  {TITLES[cur]}
                </h2>
                <button
                  type="button"
                  aria-expanded={helpOpen}
                  aria-controls="indicator-help"
                  aria-label="如何理解这个指标"
                  onClick={() => setHelpOpen((v) => !v)}
                  className="text-sm text-[var(--accent)]"
                >
                  如何理解这个指标 {helpOpen ? "⌃" : "⌄"}
                </button>
              </div>
              {helpOpen ? (
                <div
                  id="indicator-help"
                  className="mt-1 border-t border-[var(--border)] pt-2.5 text-xs leading-relaxed text-[var(--dim)]"
                >
                  <p>{RULES[cur]}</p>
                </div>
              ) : null}

              <div
                className="mb-2 mt-2 flex flex-wrap items-center gap-1"
                role="group"
                aria-label="走势图时间范围"
              >
                {ranges.map((r) => {
                  const active = r.key === rangeKey;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      aria-label={`显示${r.label === "全部" ? "全部历史" : `近 ${r.label}`}走势`}
                      aria-pressed={active}
                      onClick={() =>
                        setRangeByCur((prev) => ({ ...prev, [cur]: r.key }))
                      }
                      className="min-h-8 rounded-full px-3 text-[13px] font-medium"
                      style={
                        active
                          ? { backgroundColor: "var(--accent)", color: "#ffffff" }
                          : { color: "var(--dim)" }
                      }
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>

              {model ? (
                <div key={cur} className="chart-in">
                  <div className="mt-1 flex flex-wrap items-center gap-x-3" aria-label="曲线显示开关">
                    {model.series.map((s) => {
                      const on = !hidden.includes(s.key);
                      return (
                        <button
                          key={s.key}
                          type="button"
                          aria-pressed={on}
                          aria-label={`曲线 ${s.label}`}
                          onClick={() =>
                            setHidden((h) =>
                              on ? [...h, s.key] : h.filter((k) => k !== s.key),
                            )
                          }
                          className={`flex items-center gap-1.5 text-xs text-[var(--dim)] ${
                            on ? "" : "line-through opacity-40"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="inline-block w-4 border-t-2"
                            style={{
                              borderColor: s.color,
                              borderTopStyle: s.dash ? "dashed" : "solid",
                            }}
                          />
                          {s.label}
                        </button>
                      );
                    })}
                    <span className="ml-auto text-xs text-[var(--dim)]">
                      {rangeKey === "ALL"
                        ? model.rows[0]?.date
                          ? `自 ${String(model.rows[0].date)} 起`
                          : "全部历史"
                        : `近 ${rangeLabel}`}
                    </span>
                  </div>
                  {model.note ? (
                    <p className="mt-1 text-xs text-[var(--dim)]">{model.note}</p>
                  ) : null}
                  <div
                    className="h-[230px] w-full sm:h-[300px] lg:h-[340px]"
                    role="img"
                    aria-label={`${TITLES[cur]}走势图`}
                  >
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={model.rows}
                        margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
                      >
                        <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.3} />
                        <XAxis
                          dataKey="date"
                          tickFormatter={tickFmt}
                          tick={{ fontSize: 12, fill: "var(--dim)" }}
                          tickLine={false}
                          axisLine={false}
                          minTickGap={40}
                          ticks={xTicks}
                          interval={xTicks ? 0 : undefined}
                        />
                        <YAxis
                          yAxisId="left"
                          domain={model.domain ?? ["auto", "auto"]}
                          tick={{ fontSize: 12, fill: "var(--dim)" }}
                          tickLine={false}
                          axisLine={false}
                          width={54}
                          tickFormatter={(v: number) => fmt(v, model.unit)}
                        />
                        {model.series.some((s) => s.right) ? (
                          <YAxis
                            yAxisId="right"
                            orientation="right"
                            domain={["auto", "auto"]}
                            tick={{ fontSize: 12, fill: "var(--dim)" }}
                            tickLine={false}
                            axisLine={false}
                            width={54}
                            tickFormatter={(v: number) => fmt(v, "点")}
                          />
                        ) : null}
                        <Tooltip
                          content={
                            <ChartTip units={unitByKey} fallbackUnit={model.unit} />
                          }
                        />
                        {(model.refs ?? []).map((v) => (
                          <ReferenceLine
                            key={v}
                            yAxisId="left"
                            y={v}
                            stroke="var(--muted)"
                            strokeDasharray="2 4"
                          />
                        ))}
                        {model.series
                          .filter((s) => !hidden.includes(s.key))
                          .map((s) => (
                            <Line
                              key={s.key}
                              yAxisId={s.right ? "right" : "left"}
                              type="monotone"
                              dataKey={s.key}
                              name={s.label}
                              stroke={s.color}
                              strokeWidth={s.width}
                              strokeDasharray={s.dash}
                              dot={false}
                              activeDot={{ r: 4 }}
                              connectNulls
                              isAnimationActive={false}
                            />
                          ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                  {model.drawdown ? (
                    <div
                      className="mt-1.5 h-20 w-full"
                      role="img"
                      aria-label="距历史高点回撤图"
                    >
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={model.rows}
                          margin={{ top: 2, right: 4, bottom: 0, left: 0 }}
                        >
                          <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.3} />
                          <XAxis dataKey="date" hide />
                          <YAxis
                            domain={["auto", 0]}
                            tick={{ fontSize: 12, fill: "var(--dim)" }}
                            tickLine={false}
                            axisLine={false}
                            width={54}
                            tickFormatter={(v: number) => fmt(v, "%")}
                          />
                          <Tooltip
                            content={<ChartTip units={{}} fallbackUnit="%" />}
                          />
                          <Area
                            type="monotone"
                            dataKey="dd"
                            name="距历史高点回撤"
                            stroke="#b74e4c"
                            strokeWidth={1.5}
                            fill="#b74e4c"
                            fillOpacity={0.1}
                            dot={false}
                            connectNulls
                            isAnimationActive={false}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="py-10 text-center">
                  <h3 className="text-[17px] font-semibold">数据缺失</h3>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    数据缺失：趋势数据不足
                  </p>
                </div>
              )}
              </div>
            </section>

            {payload.qdii ? <QdiiSection qdii={payload.qdii} dark={dark} /> : null}

            <footer className="mt-6 px-1">
              <div className="text-xs leading-relaxed text-[var(--dim)]">
                <p>数据署名：</p>
                <p>
                  {payload.attributions
                    .map((line) => line.replace(/。$/, ""))
                    .join("；")}
                  。
                </p>
              </div>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}

/** Big-number headline: latest NDX close, daily change, and drawdown from the report arrays. */
function OverviewHeadline({ report }: { report: Report }) {
  const ndx = report.ndx;
  const current = ndx[ndx.length - 1];
  const previous = ndx[ndx.length - 2];
  const dd = report.dd[report.dd.length - 1];
  if (typeof current !== "number" || !Number.isFinite(current)) return null;
  const change =
    typeof previous === "number" && Number.isFinite(previous) && previous > 0
      ? (current / previous - 1) * 100
      : null;
  return (
    <div className="mb-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-xs text-[var(--dim)]">
          {report.date} 收盘
        </span>
        <span className="text-[34px] font-semibold leading-none tabular-nums">
          {Math.trunc(current).toLocaleString("zh-CN")}
          <span className="ml-1 text-sm font-normal text-[var(--dim)]">点</span>
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 pr-20">
        {change != null ? (
          <span
            className={`text-sm font-semibold tabular-nums ${
              change < 0 ? "text-[var(--bad)]" : "text-[var(--ok)]"
            }`}
          >
            {change > 0 ? "+" : ""}
            {change.toFixed(2)}%
          </span>
        ) : null}
        {typeof dd === "number" && Number.isFinite(dd) ? (
          <span className="text-xs tabular-nums text-[var(--dim)]">
            距历史高点 {dd.toFixed(1)}%
          </span>
        ) : null}
      </div>
    </div>
  );
}

function OverviewText({ report }: { report: Report }) {
  // Top summary: only the repo overview's 需关注 alert when present. The five
  // indicator states are shown by the cards below, not repeated here.
  const alert = /需关注[^。]*。?/.exec(report.overview)?.[0] ?? null;
  if (!alert) return null;
  return (
    <p role="status" className="text-sm font-medium text-[var(--bad)]">
      {alert}
    </p>
  );
}
