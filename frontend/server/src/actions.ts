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
// The QDII quotas are read directly from the FEIXIA homepage
// (https://feixia.org/) at refresh time, parsed and validated with the
// same rules as the repo's scripts/update_qdii.py: A/C shares stay
// separate, and the parsed per-share limits must sum exactly to the
// total the source page publishes. A share that disappears from the
// page must be missing on 3 consecutive successful parses before it is
// dropped. Any fetch or validation failure keeps the previous QDII
// block — bad data never overwrites a good snapshot.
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
  // FEIXIA missing-share confirmation counters (see refreshDashboard).
  qdiiMissingCounts: z.record(z.string(), z.number()).optional(),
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
// FEIXIA direct read (port of the repo's scripts/update_qdii.py).
//
// Parses the public homepage https://feixia.org/ only — no login, no
// private endpoints. Every structural surprise throws, and the caller
// keeps the previous QDII snapshot instead of storing anything partial.
// ---------------------------------------------------------------------------

const FEIXIA_URL = "https://feixia.org/";
const QDII_MISSING_CONFIRMATIONS = 3;

type QdiiShare = z.infer<typeof qdiiShareSchema>;
type QdiiGroupParsed = z.infer<typeof qdiiSchema>["groups"][number];

// A/C share pairing, verbatim from the repo's data/qdii_groups.json.
const QDII_GROUPS: Array<{ id: string; name: string; index: string; codes: string[] }> = [
  { id: "019736", name: "宝盈纳斯达克100指数", index: "ndx", codes: ["019736", "019737"] },
  { id: "000834", name: "大成纳斯达克100ETF联接", index: "ndx", codes: ["000834", "008971"] },
  { id: "040046", name: "华安纳斯达克100ETF联接", index: "ndx", codes: ["040046", "014978"] },
  { id: "019524", name: "华泰柏瑞纳斯达克100ETF联接", index: "ndx", codes: ["019524", "019525"] },
  { id: "539001", name: "建信纳斯达克100指数", index: "ndx", codes: ["539001", "012752"] },
  { id: "017641", name: "摩根标普500指数", index: "spx", codes: ["017641", "019305"] },
  { id: "019172", name: "摩根纳斯达克100指数", index: "ndx", codes: ["019172", "019173"] },
  { id: "016452", name: "南方纳斯达克100指数", index: "ndx", codes: ["016452", "016453"] },
  { id: "019441", name: "万家纳斯达克100指数", index: "ndx", codes: ["019441", "019442"] },
  { id: "019547", name: "招商纳斯达克100ETF", index: "ndx", codes: ["019547", "019548"] },
  { id: "050025", name: "博时标普500ETF联接", index: "spx", codes: ["050025", "006075"] },
  { id: "270042", name: "广发纳斯达克100ETF联接", index: "ndx", codes: ["270042", "006479"] },
  { id: "017028", name: "国泰标普500ETF联接", index: "spx", codes: ["017028", "017030"] },
  { id: "160213", name: "国泰纳斯达克100指数", index: "ndx", codes: ["160213"] },
  { id: "018064", name: "华夏标普500ETF联接", index: "spx", codes: ["018064", "018065"] },
  { id: "015299", name: "华夏纳斯达克100ETF联接", index: "ndx", codes: ["015299", "015300"] },
  { id: "018966", name: "汇添富纳斯达克100ETF联接", index: "ndx", codes: ["018966", "018967"] },
  { id: "016532", name: "嘉实纳斯达克100联接", index: "ndx", codes: ["016532", "016533"] },
  { id: "007721", name: "天弘标普500指数", index: "spx", codes: ["007721", "007722"] },
  { id: "018043", name: "天弘纳斯达克100指数", index: "ndx", codes: ["018043", "018044"] },
  { id: "161125", name: "易方达标普500指数", index: "spx", codes: ["161125", "012860"] },
  { id: "161130", name: "易方达纳斯达克100ETF联接", index: "ndx", codes: ["161130", "012870"] },
];

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Text content of an HTML fragment, mirroring ' '.join(el.itertext()). */
function textOf(htmlFragment: string): string {
  return decodeEntities(htmlFragment.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseDecimal(raw: string | null): number | null {
  if (raw == null) return null;
  const t = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

function parseFeixiaRow(tr: string, paused: boolean): QdiiShare {
  const links = [...tr.matchAll(/<a\b[^>]*?href="(\/f\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
  if (links.length !== 1 || !links[0]) throw new Error("飞侠页面基金链接缺失或重复");
  const hrefMatch = /^\/f\/(\d{6})\.html$/.exec(links[0][1] ?? "");
  if (!hrefMatch || !hrefMatch[1]) throw new Error("飞侠页面基金代码无效");
  const code = hrefMatch[1];
  const anchorInner = links[0][2] ?? "";
  const divMatch = /<div\b[^>]*>([\s\S]*?)<\/div>/.exec(anchorInner);
  if (!divMatch || divMatch[1] == null) throw new Error("飞侠页面基金名称缺失");
  const divInner = divMatch[1];
  const badgeMatch = /<span\b[^>]*>([\s\S]*?)<\/span>/.exec(divInner);
  const badge = badgeMatch ? textOf(badgeMatch[1] ?? "") : "";
  const name = textOf(divInner.replace(/<span\b[^>]*>[\s\S]*?<\/span>/g, ""));
  if (!name || !["纳斯达克", "纳指", "标普"].some((k) => name.includes(k))) {
    throw new Error("飞侠页面出现未识别基金名称");
  }
  const share = badge ? badge.replace(/类$/, "") : "独立份额";
  if (!["A", "C", "独立份额"].includes(share)) throw new Error("飞侠页面份额类别变化");

  let amount: number | null = null;
  let label = "暂停申购";
  let status = "paused";
  if (!paused) {
    const cells = [...tr.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)];
    const cell = cells[1];
    label = cell ? textOf(cell[2] ?? "") : "";
    const dvMatch = cell ? /\bdata-value="([^"]*)"/.exec(cell[1] ?? "") : null;
    const rawValue = dvMatch ? (dvMatch[1] ?? null) : null;
    if (label === "不限购") {
      if (rawValue !== null && parseDecimal(rawValue) !== 0) {
        throw new Error("飞侠页面不限购与数值不一致");
      }
      status = "unlimited";
    } else {
      const v = parseDecimal(rawValue);
      if (v == null || v < 0) throw new Error("飞侠页面额度缺失或无效");
      if (v === 0) {
        // FEIXIA defines open rows with zero as unlimited, never paused.
        if (!["0元", "0.0元", "0.00元"].includes(label)) {
          throw new Error("飞侠页面零额度显示不一致");
        }
        status = "unlimited";
      } else {
        const shown = /^([\d,.]+)元$/.exec(label.replace(/\s/g, ""));
        if (!shown || !shown[1] || Number(shown[1].replace(/,/g, "")) !== v) {
          throw new Error("飞侠页面显示额度与数值不一致");
        }
        status = "limited";
        amount = v;
      }
    }
  }
  return { code, name, share_class: share, status, limit_yuan: amount, source_label: label };
}

function feixiaTableRows(segment: string): string[] {
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(segment);
  if (!tbody || tbody[1] == null) throw new Error("飞侠页面表格结构变化");
  return [...tbody[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[0]);
}

interface FeixiaParsed {
  funds: QdiiShare[];
  sourceTotalYuan: number;
  sourceUpdateLabel: string;
}

/** Parse and strictly validate the FEIXIA homepage, mirroring parse_homepage. */
function parseFeixiaHomepage(raw: string): FeixiaParsed {
  if (raw.length > 2_000_000) throw new Error("飞侠源页面体积异常");
  const h1Text = [...raw.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)]
    .map((m) => textOf(m[1] ?? ""))
    .join("");
  if (!h1Text.includes("QDII")) throw new Error("飞侠源页面不是 QDII 看板");

  const tableTag = /<table\b[^>]*\bid="fundTable"[^>]*>/.exec(raw);
  if (!tableTag) throw new Error("飞侠可申购表结构变化");
  const tableEnd = raw.indexOf("</table>", tableTag.index);
  if (tableEnd < 0) throw new Error("飞侠可申购表结构变化");
  const openTable = raw.slice(tableTag.index, tableEnd);

  const sections = [...raw.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/g)].map((m) => m[0]);
  const closedSections = sections.filter((s) => {
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(s);
    return h2 ? textOf(h2[1] ?? "").includes("暂停申购") : false;
  });
  if (closedSections.length !== 1 || !closedSections[0]) throw new Error("飞侠暂停表结构变化");

  const funds: QdiiShare[] = [];
  for (const tr of feixiaTableRows(openTable)) funds.push(parseFeixiaRow(tr, false));
  for (const tr of feixiaTableRows(closedSections[0])) funds.push(parseFeixiaRow(tr, true));

  if (funds.length === 0 || funds.length > 1000) throw new Error("飞侠基金数量异常");
  const codes = funds.map((f) => f.code);
  if (new Set(codes).size !== codes.length) throw new Error("飞侠页面重复基金代码");

  const pageText = textOf(raw);
  const summary = /今日可申购总额度[：:]\s*([\d,.]+)\s*元/.exec(pageText);
  if (!summary || !summary[1]) throw new Error("飞侠源站合计缺失");
  const total = Number(summary[1].replace(/,/g, ""));
  if (!Number.isFinite(total) || total < 0) throw new Error("飞侠源站合计无效");
  const actual = funds.reduce((sum, f) => sum + (f.limit_yuan ?? 0), 0);
  if (Math.abs(actual - total) > 0.001) throw new Error("飞侠份额额度合计与源站不一致");

  const updated = /数据更新[：:]\s*(\S+)/.exec(pageText);
  if (!updated || !updated[1]) throw new Error("飞侠源站更新提示缺失");
  return { funds, sourceTotalYuan: total, sourceUpdateLabel: updated[1] };
}

/** Pair A/C shares into groups, mirroring group_funds in update_qdii.py. */
function groupFeixiaFunds(funds: QdiiShare[]): QdiiGroupParsed[] {
  const byCode = new Map(funds.map((f) => [f.code, f]));
  const mapped = QDII_GROUPS.flatMap((g) => g.codes);
  if (new Set(mapped).size !== mapped.length) throw new Error("QDII 配对表重复代码");
  const used = new Set<string>();
  const result: QdiiGroupParsed[] = [];
  for (const g of QDII_GROUPS) {
    const members = g.codes
      .map((c) => byCode.get(c))
      .filter((f): f is QdiiShare => f != null);
    if (members.length === 0) continue;
    if (
      members.length > 1 &&
      new Set(members.map((m) => m.share_class)).size !== members.length
    ) {
      throw new Error("QDII 份额类别重复");
    }
    result.push({ id: g.id, name: g.name, index: g.index, shares: members });
    for (const m of members) used.add(m.code);
  }
  for (const f of funds) {
    if (!used.has(f.code)) {
      result.push({
        id: f.code,
        name: f.name,
        index: f.name.includes("标普") ? "spx" : "ndx",
        shares: [f],
      });
    }
  }
  if (result.reduce((n, g) => n + g.shares.length, 0) !== funds.length) {
    throw new Error("QDII 合并后份额不守恒");
  }
  return result;
}

async function fetchFeixiaQdii(): Promise<FeixiaParsed> {
  const res = await fetch(FEIXIA_URL, {
    headers: {
      "User-Agent": "NDX-QDII-monitor/1.0 (+https://github.com/zhoupixue/ndx)",
      Accept: "text/html",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`读取飞侠源站失败（HTTP ${res.status}）`);
  if (!(res.headers.get("content-type") ?? "").includes("text/html")) {
    throw new Error("飞侠源站响应异常（不是 HTML）");
  }
  return parseFeixiaHomepage(await res.text());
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
      "Fetches the latest NDX report from the GitHub repo zhoupixue/ndx, the full SPX history from Cboe's official CSV (repo spx_close.json as fallback), and the QDII quotas directly from the FEIXIA homepage (feixia.org), validates them, and replaces the cached snapshot only on success; a failed QDII read keeps the previous quotas.",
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

      // QDII 直读飞侠：抓取或校验失败时保留上一版额度，不用坏数据覆盖。
      const prev = await readSnapshot(ctx);
      let qdii: Payload["qdii"] = prev.payload?.qdii ?? null;
      let qdiiMissingCounts: Record<string, number> =
        prev.payload?.qdiiMissingCounts ?? {};
      try {
        const parsed = await fetchFeixiaQdii();
        // A share missing from the page must be absent on
        // QDII_MISSING_CONFIRMATIONS consecutive successful parses
        // before it is dropped (same rule as update_qdii.py).
        const prevCodes = new Set(
          (prev.payload?.qdii?.groups ?? []).flatMap((g) => g.shares.map((s) => s.code)),
        );
        const newCodes = new Set(parsed.funds.map((f) => f.code));
        const nextCounts: Record<string, number> = {};
        let unconfirmed = false;
        for (const code of prevCodes) {
          if (newCodes.has(code)) continue;
          const count = Math.min(
            (qdiiMissingCounts[code] ?? 0) + 1,
            QDII_MISSING_CONFIRMATIONS,
          );
          nextCounts[code] = count;
          if (count < QDII_MISSING_CONFIRMATIONS) unconfirmed = true;
        }
        qdiiMissingCounts = nextCounts;
        if (!unconfirmed) {
          const groups = groupFeixiaFunds(parsed.funds);
          const candidate = {
            fetched_at: new Date().toISOString(),
            source_update_label: parsed.sourceUpdateLabel,
            share_count: parsed.funds.length,
            group_count: groups.length,
            counts: {
              limited: parsed.funds.filter((f) => f.status === "limited").length,
              paused: parsed.funds.filter((f) => f.status === "paused").length,
            },
            groups,
          };
          const checked = qdiiSchema.safeParse(candidate);
          if (!checked.success) throw new Error("飞侠 QDII 解析结果未通过校验");
          qdii = checked.data;
        }
      } catch {
        // Keep the previous QDII block and the previous counters.
        qdiiMissingCounts = prev.payload?.qdiiMissingCounts ?? {};
      }

      const payload: Payload = {
        report,
        spx,
        qdii,
        qdiiMissingCounts,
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
