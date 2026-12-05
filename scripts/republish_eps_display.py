#!/usr/bin/env python3
"""Republish only the EPS presentation using already published observations."""
import argparse
from pathlib import Path
import sys
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from build_site import load_report
from ndx_daily import EPS_DAILY, card_eps, render_report


def refresh_display(report, snapshots):
    day = pd.Timestamp(report["date"])
    snap = snapshots[snapshots["date"] <= day].sort_values("date")
    if len(snap) < 20 or snap.iloc[-1]["date"] != day:
        raise ValueError("缺少匹配本日报的已有 EPS 快照；拒绝重发布")
    row = snap.iloc[-1]
    prices = pd.Series(report["ndx"], index=pd.to_datetime(report["dates"]))
    if abs(row.ndx - prices.iloc[-1]) >= .01:
        raise ValueError("已有快照与日报收盘不一致；拒绝重发布")
    current = report["cards"][4]
    new_card, _ = card_eps(dict(eps=row.fwd_eps, pe=row.fwd_pe), snap, None, prices)
    if new_card["v"] != current["v"] or new_card["s"][-1] != current["s"][-1]:
        raise ValueError("新卡片改变了数值或观察窗口；拒绝重发布")
    old_summary = "基本面：" + current["st"][0]
    new_summary = "盈利预期：" + new_card["st"][0]
    overview = report["overview"]
    if old_summary not in overview and new_summary not in overview:
        raise ValueError("找不到原盈利结论；拒绝重发布")
    revised = overview.replace(old_summary, new_summary, 1)
    for prefix in ("风险项：", "需关注："):
        revised = revised.replace(prefix + "基本面", prefix + "盈利预期")
    cards = [*report["cards"][:4], new_card]
    return {**report, "cards": cards, "overview": revised,
            "eps_provenance": report.get("eps_provenance") or {
                "date": report["date"], "weight_source": row.weight_src,
                "coverage": float(row.coverage), "fetched_at": None,
                "effective_count": None, "rerun_archived": False,
            }}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--report", type=Path, default=ROOT/"reports/latest.html")
    ap.add_argument("--snapshots", type=Path, default=ROOT/"data"/EPS_DAILY)
    ap.add_argument("--output", type=Path, required=True)
    args = ap.parse_args()
    data = refresh_display(load_report(args.report), pd.read_csv(args.snapshots, parse_dates=["date"]))
    args.output.write_text(render_report(data), encoding="utf-8")


if __name__ == "__main__":
    main()
