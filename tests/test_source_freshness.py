import datetime as dt
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import ndx_daily as engine

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from build_site import next_report_due
import update_daily


class SourceFreshnessTests(unittest.TestCase):
    def setUp(self):
        self.target = pd.Timestamp('2026-12-04')
        self.addCleanup(engine.SOURCES.pop, '价格', None)

    def test_stale_or_invalid_primary_falls_back_to_exact_close(self):
        old = self.target - pd.Timedelta(days=1)
        future = self.target + pd.Timedelta(days=1)
        for primary in (pd.Series([100], index=[old]), pd.Series([0], index=[self.target])):
            with self.subTest(primary=primary.to_dict()):
                backup = pd.Series([100, 101, 999], index=[old, self.target, future])
                s = engine.ndx_close(self.target, [('主源', lambda: primary), ('备用源', lambda: backup)])
                pd.testing.assert_series_equal(s, backup.iloc[:2])
                self.assertEqual(engine.SOURCES['价格'], ['备用源', '2026-12-04'])

    def test_all_stale_is_not_success(self):
        stale = pd.Series([99], index=[self.target - pd.Timedelta(days=1)])
        self.assertIsNone(engine.ndx_close(self.target, [('主源', lambda: stale), ('备用源', lambda: stale)]))

    def test_failed_refresh_keeps_published_artifacts(self):
        target = dt.date(2026, 12, 4)
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            existing = {'reports/latest.html': b'last report',
                        'data/ndx_fwd_eps.csv': b'last eps',
                        'data/spx_close.json': b'last spx'}
            for path, data in existing.items():
                (root / path).parent.mkdir(exist_ok=True)
                (root / path).write_bytes(data)
            def blank_session(args, **kwargs):
                self.assertIn('--session-date', args)
                self.assertEqual(args[args.index('--session-date') + 1], '2026-12-04')
                raise subprocess.CalledProcessError(1, args)
            with patch.object(sys, 'argv', ['update_daily.py']), \
                 patch.object(update_daily, 'ROOT', root), \
                 patch.object(update_daily, 'eligible', return_value=target), \
                 patch.object(update_daily.subprocess, 'run', side_effect=blank_session):
                with self.assertRaises(subprocess.CalledProcessError):
                    update_daily.main()
            for path, data in existing.items():
                self.assertEqual((root / path).read_bytes(), data)

    def test_next_expected_close_handles_holiday_weekend_and_early_close(self):
        self.assertEqual(next_report_due('2026-11-25'), '2026-11-27T18:15:00+00:00')
        self.assertEqual(next_report_due('2026-12-04'), '2026-12-07T21:15:00+00:00')
        self.assertEqual(next_report_due('2026-10-09'), '2026-10-12T20:15:00+00:00')
