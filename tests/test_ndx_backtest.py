import sys
import unittest
from pathlib import Path
from datetime import date, timedelta

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from backtest_ndx_drawdown import first_crossings, summary


class DrawdownBacktestTests(unittest.TestCase):
    def test_first_crossing_and_censored_windows(self):
        days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(7)]
        events = first_crossings(days, [100, 80, 92, 80, 100, 95, 93])
        self.assertEqual([e["band"] for e in events], [5, 10, 20, 5])
        self.assertEqual([e["duration"] for e in events], [3, 3, 3, 1])
        self.assertTrue(all(e["further"][60] is None for e in events))
        self.assertEqual(summary(events)[0]["censored"], 1)
        self.assertFalse(events[-1]["recovered"])

    def test_window_worst_is_relative_to_trigger_close(self):
        days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(24)]
        prices = [100, 95, 93, 88] + [100] * 20
        events = first_crossings(days, prices)
        first = events[0]
        self.assertAlmostEqual(first["further"][20], 100 * (1 - 88 / 95))
        self.assertEqual(first["duration"], 3)
