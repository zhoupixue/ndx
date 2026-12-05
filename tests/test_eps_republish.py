import copy
import sys
import unittest
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from build_site import load_report
from republish_eps_display import refresh_display


class EpsRepublishTests(unittest.TestCase):
    def test_legacy_labels_republish_without_touching_observations(self):
        report = load_report(ROOT / "reports/latest.html")
        snap = pd.read_csv(ROOT / "data/ndx_fwd_eps.csv", parse_dates=["date"])
        if report["date"] != "2026-12-04":
            self.skipTest("Pinned regression snapshot is no longer latest")
        card = report["cards"][4]
        card["t"], card["st"] = "05 基本面", ["盈利支撑", "ok"]
        card["s"][0] = card["s"][0].replace("估算 Forward EPS", "Forward EPS").replace("估算 Forward PE", "Fwd PE")
        report["overview"] = report["overview"].replace("盈利预期：样本内估算 EPS 上升", "基本面：盈利支撑")
        report.pop("eps_provenance", None)
        before = copy.deepcopy(report)
        out = refresh_display(report, snap)
        self.assertEqual(report, before)
        self.assertEqual(out["cards"][4]["t"], "05 盈利预期")
        self.assertIn("盈利预期：样本内估算 EPS 上升", out["overview"])
        self.assertIn("估算 Forward PE 17.8", out["cards"][4]["s"][0])
        self.assertIsNone(out["eps_provenance"]["fetched_at"])
        for k in ("date", "generated_at", "sources", "dates", "ndx", "eps", "vix", "ry", "br"):
            self.assertEqual(report[k], out[k], k)
