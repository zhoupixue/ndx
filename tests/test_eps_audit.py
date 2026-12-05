import datetime as dt
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import ndx_daily as engine

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import update_daily
from build_site import load_report

FIRST = dict(eps=1500.0, pe=18.0, cov=0.956, wsrc='Slickcharts 权重', n=98)
LATER = dict(eps=1600.0, pe=16.875, cov=0.88, wsrc='市值近似权重', n=91)
STAMP = dt.datetime(2026, 12, 5, 5, tzinfo=dt.timezone.utc)
DAY = pd.Timestamp('2026-12-04')


class EpsAuditTests(unittest.TestCase):
    def test_same_session_preserves_first_snapshot_and_logs_rerun(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / engine.EPS_DAILY
            engine.update_snapshots(path, DAY, 27000, FIRST, fetched_at=STAMP)
            original = path.read_bytes()
            rows, res, meta = engine.update_snapshots(path, DAY, 27000, LATER,
                                                      fetched_at=STAMP + dt.timedelta(hours=1))
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(len(rows), 1)
            self.assertEqual((res['eps'], res['wsrc'], res['n']), (1500, 'Slickcharts 权重', 98))
            self.assertEqual(meta['fetched_at'], STAMP.isoformat())
            self.assertTrue(meta['rerun_archived'])
            a, b = [json.loads(i) for i in path.with_name(engine.EPS_AUDIT).read_text().splitlines()]
            self.assertEqual((a['kind'], b['kind']), ('first', 'rerun'))
            self.assertEqual((b['fwd_eps'], b['effective_count']), (1600, 91))
            self.assertEqual(b['fetched_at'], (STAMP + dt.timedelta(hours=1)).isoformat())

    def test_legacy_preserved_and_unknown_timestamp_not_backfilled(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / engine.EPS_DAILY
            old = b'date,ndx,fwd_eps,fwd_pe,coverage,weight_src\n2026-12-04,27000,1500,18,0.95,Slickcharts\n'
            path.write_bytes(old)
            _, _, info = engine.update_snapshots(path, DAY, 27000, LATER, fetched_at=STAMP)
            self.assertEqual(path.read_bytes(), old)
            self.assertIsNone(info['fetched_at'])
            self.assertIsNone(info['effective_count'])
            engine.update_snapshots(path, DAY + pd.Timedelta(days=3), 27000, LATER, fetched_at=STAMP)
            self.assertTrue(path.read_bytes().startswith(old))
            with self.assertRaisesRegex(ValueError, '回填'):
                engine.update_snapshots(path, DAY, 27000, LATER, fetched_at=STAMP)

    def test_no_mixing_across_weights_even_after_return_to_old_basis(self):
        d = pd.date_range(end=DAY, periods=30)
        values = pd.DataFrame({'date': d, 'ndx': range(26000, 26030), 'fwd_eps': range(1480,1510),
                               'weight_src': ['official-ish'] * 21 + ['approx'] * 4 + ['official-ish'] * 5})
        ndx = pd.Series(values.ndx.to_numpy(), index=d)
        card, chart = engine.card_eps(FIRST, values, None, ndx)
        self.assertEqual(card['st'][0], '暂不判断')
        self.assertIn('同口径快照不足', card['s'][-1])
        self.assertIsNone(chart)
        self.assertEqual(len(engine.same_weight_regime(values)[0]), 5)
        values['weight_src'] = 'same'
        card, chart = engine.card_eps(FIRST, values, None, ndx)
        self.assertEqual(card['st'][0], '样本内估算 EPS 上升')
        self.assertEqual(len(chart['dates']), 30)

    def test_runner_keeps_audit_across_staging_and_publishes_new_rows(self):
        original_report = ROOT / 'reports' / 'latest.html'
        day = dt.date.fromisoformat(load_report(original_report)['date'])
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root/'data').mkdir()
            audit = root/'data'/engine.EPS_AUDIT
            audit.write_text('previous event\n')
            def fake_engine(args, **kwargs):
                target = Path(args[args.index('--out') + 1])
                target.mkdir()
                shutil.copyfile(original_report, target/'latest.html')
                staged_audit = Path(args[args.index('--data') + 1])/engine.EPS_AUDIT
                self.assertEqual(staged_audit.read_text(), 'previous event\n')
                staged_audit.write_text('previous event\nnew event\n')
            def fake_spx(day, output):
                Path(output).write_text('{"values":[]}')
            with patch.object(sys,'argv',['update_daily.py','--skip-build']), \
                 patch.object(update_daily,'ROOT',root), patch.object(update_daily,'eligible',return_value=day), \
                 patch.object(update_daily.subprocess,'run',side_effect=fake_engine), \
                 patch('update_spx.fetch_spx',side_effect=fake_spx):
                update_daily.main()
            self.assertEqual(audit.read_text(), 'previous event\nnew event\n')
