// Actions for the NDX investment dashboard.
//
// The five indicators come straight from the public GitHub repo
// zhoupixue/ndx (the user's own data pipeline): the daily report JSON
// embedded in reports/latest.html. No financial metric is recomputed
// here — the repo's ndx_daily.py output is rendered verbatim. The SPX
// overlay line on the risk chart is a reference series, not an
// indicator: it is read from Cboe's official SPX history CSV (the
// source the repo's data/spx_close.json declares; that file is only an
// 850-row window of it), with the repo file as fallback.
//
// The QDII quotas come from the repo's own snapshot data/qdii.json,
// written by scripts/update_qdii.py on the repo's scheduled workflow
// (the only reader of the upstream source; it pairs A/C shares, applies
// the missing-share confirmation rule, and validates before committing).
// The snapshot is re-validated for internal consistency here, and any
// fetch or validation failure keeps the previous QDII block — bad data
// never overwrites a good snapshot.
//
// refreshDashboard validates a fresh fetch and only then replaces the
// cached snapshot; any failure keeps the previous good snapshot.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";

const RAW_BASE = "https://raw.githubusercontent.com/zhoupixue/ndx/main";

const numOrNull = z.number().nullable();
const series = z.array(numOrNull);

const cardSchema = z.object({
  t: z.string(),
  v: z.string(),
  s: z.array(z.string()),
  st: z.tuple([z.string(), z.string()]),
});

const reportSchema = z.object({
  date: z.string(),
  generated_at: z.string().nullable().optional(),
  overview: z.string(),
  cards: z.array(cardSchema),
  dates: z.array(z.string()),
  ndx: series,
  ma200: series,
  dd: series,
  vix: series,
  ry: series,
  ma20: series,
  ma60: series,
  br: z.object({ s50: series, s200: series, n50: series, n200: series }),
  eps: z
    .object({
      mode: z.string(),
      dates: z.array(z.string()),
      ndx: z.array(z.number()),
      eps: z.array(z.number()),
    })
    .nullable()
    .optional(),
  sources: z.array(z.tuple([z.string(), z.string(), z.string()])),
  notes: z.array(z.string()),
});

const qdiiShareSchema = z.object({
  code: z.string(),
  name: z.string(),
  share_class: z.string(),
  status: z.string(),
  limit_yuan: z.number().nullable(),
  source_label: z.string(),
});

const qdiiSchema = z.object({
  fetched_at: z.string(),
  source_update_label: z.string().nullable().optional(),
  share_count: z.number(),
  group_count: z.number(),
  counts: z.object({ limited: z.number(), paused: z.number() }),
  groups: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      index: z.string(),
      shares: z.array(qdiiShareSchema),
    }),
  ),
});

const payloadSchema = z.object({
  report: reportSchema,
  spx: z.array(numOrNull).nullable(),
  qdii: qdiiSchema.nullable(),
  attributions: z.array(z.string()),
});

type Payload = z.infer<typeof payloadSchema>;

const ATTRIBUTIONS = [
  "VIX、SPX © Cboe Global Markets；NDX © Nasdaq, Inc.；行情及分析师数据：Yahoo Finance；权重：Slickcharts。",
  "10Y 实际利率：U.S. Department of the Treasury / Federal Reserve H.15，via FRED。",
];

const dashboardResponse = z.object({
  hasData: z.boolean(),
  reportDate: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  payload: payloadSchema.nullable(),
});

type DashboardResponse = z.infer<typeof dashboardResponse>;

function isFiniteTree(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(isFiniteTree);
  if (v !== null && typeof v === "object") {
    return Object.values(v as Record<string, unknown>).every(isFiniteTree);
  }
  return true;
}

/** Validate the raw report the same way the repo's build_site.py does. */
function validateReport(raw: unknown): z.infer<typeof reportSchema> {
  if (raw === null || typeof raw !== "object") {
    throw new Error("仓库日报格式无效：不是 JSON 对象");
  }
  const d = raw as Record<string, unknown>;
  if (d.demo !== false) throw new Error("仓库日报是演示数据，已拒绝写入");
  // When every 实际利率 source fails upstream, the engine omits the
  // ry/ma20/ma60 series entirely and marks the 资金价格 card 数据缺失.
  // Normalize the absent series to nulls so the rest of the report —
  // which is complete and valid — is still accepted verbatim.
  if (Array.isArray(d.dates)) {
    for (const key of ["ry", "ma20", "ma60"] as const) {
      if (d[key] === undefined) d[key] = d.dates.map(() => null);
    }
  }
  const parsed = reportSchema.safeParse(d);
  if (!parsed.success) throw new Error("仓库日报字段不完整，已拒绝写入");
  const r = parsed.data;
  if (r.cards.length !== 5) throw new Error("仓库日报不是五大指标，已拒绝写入");
  const dates = r.dates;
  if (dates.length === 0) throw new Error("仓库日报没有日期序列");
  const sorted = [...dates].sort();
  if (JSON.stringify(sorted) !== JSON.stringify(dates) || new Set(dates).size !== dates.length) {
    throw new Error("仓库日报日期序列无效");
  }
  if (dates[dates.length - 1] !== r.date) throw new Error("仓库日报日期不一致");
  const todayUtc = new Date().toISOString().slice(0, 10);
  if (r.date > todayUtc) throw new Error("仓库日报包含未来日期，已拒绝写入");
  for (const key of ["ndx", "ma200", "dd", "vix", "ry", "ma20", "ma60"] as const) {
    if (r[key].length !== dates.length) throw new Error(`仓库日报 ${key} 序列长度不一致`);
  }
  for (const key of ["s50", "s200", "n50", "n200"] as const) {
    const arr = r.br[key];
    if (arr.length !== dates.length) throw new Error("仓库日报宽度序列长度不一致");
    if (arr.some((x) => x !== null && (x < 0 || x > 100))) throw new Error("仓库日报宽度数值越界");
  }
  if (r.eps) {
    if (!(r.eps.dates.length === r.eps.ndx.length && r.eps.ndx.length === r.eps.eps.length)) {
      throw new Error("仓库日报 EPS 序列长度不一致");
    }
  }
  if (!isFiniteTree(raw)) throw new Error("仓库日报包含非有限数值");
  return r;
}

async function fetchText(path: string): Promise<string> {
  const res = await fetch(`${RAW_BASE}/${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`读取 GitHub 仓库失败（${path}，HTTP ${res.status}）`);
  return res.text();
}

async function fetchJson(path: string): Promise<unknown> {
  const text = await fetchText(path);
  return JSON.parse(text) as unknown;
}

const CBOE_SPX_CSV_URL =
  "https://cdn.cboe.com/api/global/us_indices/daily_prices/SPX_History.csv";

/**
 * Full SPX history straight from Cboe's official daily-prices CSV — the
 * source the repo's data/spx_close.json itself declares ("Cboe official
 * SPX CSV"). The repo file is only an 850-row rolling window (from
 * 2023-07-19), which left the risk chart's SPX overlay blank for
 * 2016–2023; the Cboe CSV reaches back to 1975 and its values are
 * identical to the repo file's on every overlapping date (verified
 * 2026-12-05: 850/850 rows equal, and all 2520 report dates present).
 * Returns the closes aligned onto the report dates, or null on any
 * fetch/parse/coverage problem so the caller can fall back to the
 * repo file. The overlay is dropped (null) unless it covers the
 * report's first and last dates — same no-stale-overlay rule as the
 * repo-file path.
 */
async function fetchCboeSpx(dates: string[]): Promise<(number | null)[] | null> {
  try {
    const res = await fetch(CBOE_SPX_CSV_URL, {
      headers: {
        "User-Agent": "NDX-dashboard/1.0 (+https://github.com/zhoupixue/ndx)",
        Accept: "text/csv",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 2_000_000) return null;
    const lines = text.split(/\r?\n/);
    if ((lines[0] ?? "").trim() !== "DATE,SPX") return null;
    const byDate = new Map<string, number>();
    let lastDate = "";
    for (const line of lines.slice(1)) {
      const t = line.trim();
      if (!t) continue;
      const m = /^(\d{2})\/(\d{2})\/(\d{4}),(\d+(?:\.\d+)?)$/.exec(t);
      if (!m || !m[1] || !m[2] || !m[3] || !m[4]) return null;
      const iso = `${m[3]}-${m[1]}-${m[2]}`;
      const close = Number(m[4]);
      if (!Number.isFinite(close) || close <= 0) return null;
      if (iso <= lastDate) return null;
      lastDate = iso;
      byDate.set(iso, close);
    }
    if (byDate.size < 1000) return null;
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (!first || !last || !byDate.has(first) || !byDate.has(last)) return null;
    const aligned = dates.map((d) => byDate.get(d) ?? null);
    const covered = aligned.filter((v) => v != null).length;
    if (covered < dates.length * 0.99) return null;
    return aligned;
  } catch {
    return null;
  }
}

/** Align SPX closes onto the report dates; drop the overlay if it doesn't cover the report date. */
function alignSpx(raw: unknown, dates: string[]): (number | null)[] | null {
  if (raw === null || typeof raw !== "object") return null;
  const values = (raw as Record<string, unknown>).values;
  if (!Array.isArray(values) || values.length === 0) return null;
  const byDate = new Map<string, number>();
  let lastDate = "";
  for (const row of values as Array<Record<string, unknown>>) {
    const date = row.date;
    const close = row.close;
    if (typeof date !== "string" || typeof close !== "number" || !Number.isFinite(close) || close <= 0) {
      return null;
    }
    if (date <= lastDate) return null;
    lastDate = date;
    byDate.set(date, close);
  }
  if (lastDate !== dates[dates.length - 1]) return null;
  return dates.map((d) => byDate.get(d) ?? null);
}

// ---------------------------------------------------------------------------
// QDII quotas from the repo snapshot data/qdii.json.
//
// scripts/update_qdii.py (run by the repo's scheduled workflow) is the
// only reader of the upstream source; it validates, pairs A/C shares,
// applies the missing-share confirmation rule, and commits the snapshot.
// Here the snapshot's internal consistency is re-checked before it is
// cached, mirroring validate_snapshot in update_qdii.py. Snapshots from
// before the 2026-12-16 source switch carry source "FEIXIA"; current
// ones carry "QINGUANGHUI" plus source_date. Both stay acceptable — the
// workflow's next run replaces the file either way.
// ---------------------------------------------------------------------------

const qdiiSnapshotSchema = z.object({
  schema_version: z.literal(1),
  source: z.enum(["FEIXIA", "QINGUANGHUI"]),
  fetched_at: z.string(),
  source_update_label: z.string().nullable().optional(),
  source_date: z.string().nullable().optional(),
  source_total_yuan: z.number(),
  share_count: z.number(),
  group_count: z.number(),
  counts: z.record(z.string(), z.number()),
  funds: z.array(qdiiShareSchema),
  groups: qdiiSchema.shape.groups,
});

type Qdii = z.infer<typeof qdiiSchema>;

/** Validate the repo QDII snapshot and project it to the cached shape. */
function validateQdiiSnapshot(raw: unknown): Qdii {
  const parsed = qdiiSnapshotSchema.safeParse(raw);
  if (!parsed.success) throw new Error("仓库 QDII 快照字段不完整，已拒绝写入");
  const snap = parsed.data;

  const fetchedAt = Date.parse(snap.fetched_at);
  if (!Number.isFinite(fetchedAt) || fetchedAt > Date.now() + 5 * 60_000) {
    throw new Error("仓库 QDII 快照采集时间无效");
  }
  if (snap.source_date != null && !/^\d{4}-\d{2}-\d{2}$/.test(snap.source_date)) {
    throw new Error("仓库 QDII 快照数据源日期无效");
  }
  const funds = snap.funds;
  if (funds.length === 0 || funds.length > 1000) {
    throw new Error("仓库 QDII 快照份额数量异常");
  }
  const codes = funds.map((f) => f.code);
  if (new Set(codes).size !== codes.length || snap.share_count !== funds.length) {
    throw new Error("仓库 QDII 快照份额数量不一致");
  }
  for (const f of funds) {
    if (!/^\d{6}$/.test(f.code)) throw new Error("仓库 QDII 快照基金代码无效");
    if (f.status === "limited") {
      if (f.limit_yuan == null || !Number.isFinite(f.limit_yuan) || f.limit_yuan <= 0) {
        throw new Error("仓库 QDII 快照有限额度无效");
      }
    } else if (f.status === "paused" || f.status === "unlimited") {
      if (f.limit_yuan !== null) throw new Error("仓库 QDII 快照暂停或不限购不能具有有限额度");
    } else {
      throw new Error("仓库 QDII 快照状态无效");
    }
  }
  const recount: Record<string, number> = {};
  for (const f of funds) recount[f.status] = (recount[f.status] ?? 0) + 1;
  const countKeys = Object.keys(snap.counts);
  if (
    countKeys.length !== Object.keys(recount).length ||
    countKeys.some((k) => snap.counts[k] !== recount[k])
  ) {
    throw new Error("仓库 QDII 快照状态统计不一致");
  }
  if (!Number.isFinite(snap.source_total_yuan) || snap.source_total_yuan < 0) {
    throw new Error("仓库 QDII 快照合计无效");
  }
  const total = funds.reduce((sum, f) => sum + (f.limit_yuan ?? 0), 0);
  if (Math.abs(total - snap.source_total_yuan) > 0.001) {
    throw new Error("仓库 QDII 快照合计不一致");
  }
  const members = snap.groups.flatMap((g) => g.shares);
  const byCode = (a: { code: string }, b: { code: string }) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  if (
    snap.group_count !== snap.groups.length ||
    JSON.stringify([...members].sort(byCode)) !== JSON.stringify([...funds].sort(byCode))
  ) {
    throw new Error("仓库 QDII 快照合并丢失或重复份额");
  }

  return {
    fetched_at: snap.fetched_at,
    source_update_label: snap.source_update_label ?? null,
    share_count: snap.share_count,
    group_count: snap.group_count,
    counts: { limited: recount.limited ?? 0, paused: recount.paused ?? 0 },
    groups: snap.groups,
  };
}

async function fetchRepoQdii(): Promise<Qdii> {
  return validateQdiiSnapshot(await fetchJson("data/qdii.json"));
}

async function readSnapshot(ctx: Ctx): Promise<DashboardResponse> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.snapshots);
  const row = rows[0];
  if (!row) {
    return { hasData: false, reportDate: null, fetchedAt: null, payload: null };
  }
  let payload: Payload | null = null;
  try {
    const parsed = payloadSchema.safeParse(JSON.parse(row.payload) as unknown);
    if (parsed.success) payload = parsed.data;
  } catch {
    payload = null;
  }
  if (!payload) {
    return { hasData: false, reportDate: null, fetchedAt: null, payload: null };
  }
  return {
    hasData: true,
    reportDate: row.reportDate,
    fetchedAt: row.fetchedAt.toISOString(),
    payload,
  };
}

export const Actions = {
  getDashboard: defineAction({
    description: "Returns the cached NDX dashboard snapshot last fetched from the GitHub repo.",
    request: z.object({}),
    response: dashboardResponse,
    async handler(ctx): Promise<DashboardResponse> {
      return readSnapshot(ctx);
    },
  }),

  refreshDashboard: defineAction({
    description:
      "Fetches the latest NDX report and the QDII quota snapshot (data/qdii.json) from the GitHub repo zhoupixue/ndx, plus the full SPX history from Cboe's official CSV (repo spx_close.json as fallback), validates them, and replaces the cached snapshot only on success; a failed QDII read keeps the previous quotas.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      reportDate: z.string().nullable(),
      message: z.string(),
    }),
    async handler(ctx) {
      const html = await fetchText("reports/latest.html");
      const match = /const D=(.*?);\s*const \$/.exec(html);
      if (!match || !match[1]) throw new Error("仓库日报中没有找到数据（reports/latest.html 格式已变）");
      let rawReport: unknown;
      try {
        rawReport = JSON.parse(match[1]) as unknown;
      } catch {
        throw new Error("仓库日报 JSON 解析失败");
      }
      const report = validateReport(rawReport);

      // SPX overlay: full history from Cboe's official CSV first (the
      // repo file is only an 850-row window); the repo file remains the
      // fallback, and a double failure drops the overlay as before.
      let spx: (number | null)[] | null = await fetchCboeSpx(report.dates);
      if (!spx) {
        try {
          spx = alignSpx(await fetchJson("data/spx_close.json"), report.dates);
        } catch {
          spx = null;
        }
      }

      // QDII 读仓库快照 data/qdii.json：抓取或校验失败时保留上一版
      // 额度，不用坏数据覆盖。
      const prev = await readSnapshot(ctx);
      let qdii: Payload["qdii"] = prev.payload?.qdii ?? null;
      try {
        const candidate = await fetchRepoQdii();
        const checked = qdiiSchema.safeParse(candidate);
        if (!checked.success) throw new Error("仓库 QDII 快照未通过校验");
        qdii = checked.data;
      } catch {
        // Keep the previous QDII block.
      }

      const payload: Payload = {
        report,
        spx,
        qdii,
        attributions: ATTRIBUTIONS,
      };
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.snapshots)
        .values({ id: 1, payload: JSON.stringify(payload), reportDate: report.date, fetchedAt: now })
        .onConflictDoUpdate({
          target: schema.snapshots.id,
          set: { payload: JSON.stringify(payload), reportDate: report.date, fetchedAt: now },
        });
      ctx.invalidateQueries();
      return {
        ok: true,
        reportDate: report.date,
        message: `已同步 GitHub 仓库日报，数据日期 ${report.date}`,
      };
    },
  }),
} satisfies ActionsModule;
