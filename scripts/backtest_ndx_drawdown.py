#!/usr/bin/env python3
"""Reproduce the NDX drawdown study; no network calls or production writes."""
import argparse
import csv
import datetime as dt
import json
from pathlib import Path
import re
from statistics import median
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PIN = "dc3cf69de55c1109dcc559b513246a68fc53c7c7"
CUTOFF = "2026-12-04"
BANDS = (5, 10, 20)
ERAS = ((1985, 1999), (2000, 2009), (2010, 2019), (2020, 2026))


def read_report(html, cutoff):
    found = re.search(r"const D=(.*?);\s*const \$", html, re.S)
    if not found:
        raise ValueError("NDX report data not found")
    data = json.loads(found[1])
    if data["demo"] or len(data["dates"]) != len(data["ndx"]):
        raise ValueError("Not a real, aligned report")
    dates, prices = zip(*((d, p) for d, p in zip(data["dates"], data["ndx"]) if d <= cutoff))
    if (not dates or sorted(set(dates)) != list(dates)
            or any(p is None or not 0 < p < float("inf") for p in prices)):
        raise ValueError("Missing, invalid, duplicate or unordered observations")
    return dates, prices


def first_crossings(dates, prices):
    high, peak_i = prices[0], 0
    hits, events = {}, []
    def finish(end, recovered):
        for band, start in hits.items():
            p = prices[start]
            events.append(dict(
                band=band, year=int(dates[start][:4]), peak=dates[peak_i], entered=dates[start],
                duration=end - start, recovered=recovered,
                further={h: (max(0., (1-min(prices[start+1:start+h+1])/p)*100)
                             if start+h < len(prices) else None) for h in (20, 60)},
            ))
    for i, p in enumerate(prices[1:], 1):
        if p >= high:
            finish(i, True)
            hits = {}
            high, peak_i = p, i
        else:
            for band in BANDS:
                if p <= high * (1 - band / 100) + 1e-10:
                    hits.setdefault(band, i)
    finish(len(prices) - 1, False)
    return events


def median_recovery(rows):
    """Kaplan–Meier: time at which the cumulative recovery rate first reaches 50%."""
    at, survival = len(rows), 1.0
    for t in sorted({r["duration"] for r in rows}):
        group = [r for r in rows if r["duration"] == t]
        survival *= 1-sum(r["recovered"] for r in group)/at
        if survival <= .5:
            return t
        at -= len(group)
    return None


def summary(events):
    rows = []
    for band in BANDS:
        x = [e for e in events if e["band"] == band]
        row = dict(band=band, n=len(x), censored=sum(not e["recovered"] for e in x),
                   recovery=median_recovery(x), within252_yes=0, within252_known=0)
        for h in (20, 60):
            vals = [e["further"][h] for e in x if e["further"][h] is not None]
            row[h] = (len(vals), median(vals) if vals else None)
        for e in x:
            yes = e["recovered"] and e["duration"] <= 252
            row["within252_yes"] += yes
            row["within252_known"] += yes or e["duration"] >= 252
        rows.append(row)
    return rows


def table(rows):
    def fmt(v):
        n, x = v
        return f"{x:.2f}%（{n}）" if x is not None else "—"
    print("| 首次跨档 | 轮数 | 后 20 日最大再跌中位数（样本） | 后 60 日最大再跌中位数（样本） | 半数收复前高（交易日） | 252 日内收复前高 |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    for r in rows:
        recovery = r["recovery"] if r["recovery"] is not None else "未达到"
        print(f"| −{r['band']}% | {r['n']} | {fmt(r[20])} | {fmt(r[60])} | {recovery} | {r['within252_yes']}/{r['within252_known']} |")


def read_fred(path, cutoff, base_sessions):
    # For the pinned check the repository observation dates align to the Nasdaq calendar.
    # Compare the intersection only; do not fill FRED's missing session.
    with path.open(newline="", encoding="utf-8-sig") as f:
        observations = [(d, float(p)) for d, p, *_ in list(csv.reader(f))[1:]
                        if d in base_sessions and d <= cutoff and p not in ("", ".")]
    return zip(*sorted(observations))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, help="Override the pinned GitHub report with a local HTML file")
    parser.add_argument("--cutoff", default=CUTOFF, help="Last included date (YYYY-MM-DD)")
    parser.add_argument("--fred-csv", type=Path, help="Also reproduce the optional FRED cross-check")
    args = parser.parse_args()
    dt.date.fromisoformat(args.cutoff)
    html = args.report.read_text(encoding="utf-8") if args.report else subprocess.check_output(
        ["git", "show", f"{PIN}:reports/latest.html"], cwd=ROOT, encoding="utf-8")
    dates, prices = read_report(html, args.cutoff)
    events = first_crossings(dates, prices)
    print(f"NDX 收盘：{dates[0]} 至 {dates[-1]}，{len(dates):,} 个交易日。")
    print()
    table(summary(events))
    print("\n| 首次跨档年份 | −5% | −10% | −20% |\n| --- | ---: | ---: | ---: |")
    for lo, hi in ERAS:
        c = [sum(lo <= e["year"] <= hi and e["band"] == b for e in events) for b in BANDS]
        print(f"| {lo}–{hi} | {c[0]} | {c[1]} | {c[2]} |")
    if args.fred_csv:
        fdates, prices = read_fred(args.fred_csv, args.cutoff, set(dates))
        print(f"\nFRED 复核（共同交易日：{len(fdates):,}）")
        table(summary(first_crossings(fdates, prices)))


if __name__ == "__main__":
    main()
