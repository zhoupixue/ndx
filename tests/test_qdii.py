import copy, datetime as dt, json, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import update_qdii as q


def entry(code, status='限大额', max_buy=10.0, share='A', name='宝盈纳斯达克100指数A'):
    return dict(code=code, name=name, share_class=share, status=status,
                max_buy=max_buy)


def fixture(funds=None, date='2026-12-16'):
    if funds is None:
        funds = [entry('019736'),
                 entry('019737', '暂停申购', None, 'C', '宝盈纳斯达克100指数C')]
    # Pad with untracked shares so the source-size sanity check passes;
    # they must be filtered out of the tracked universe.
    funds = funds + [entry(f'9{i:05d}') for i in range(45)]
    return json.dumps(dict(date=date, updated_at=f'{date}T04:42:46+08:00',
                           count=len(funds), funds=funds), ensure_ascii=False)


class QDIITests(unittest.TestCase):
    def test_tracked_filter_and_status_mapping(self):
        d = q.parse_source(fixture())
        self.assertEqual([r['code'] for r in d['funds']], ['019736', '019737'])
        self.assertEqual([r['status'] for r in d['funds']], ['limited', 'paused'])
        self.assertEqual(d['source_total_yuan'], 10.0)
        self.assertEqual(d['source_date'], '2026-12-16')
        # Reported total covers the whole source page, tracked total does not.
        self.assertGreater(d['source_total_yuan_reported'], d['source_total_yuan'])

    def test_unlimited_and_closed_mapping(self):
        d = q.parse_source(fixture([
            entry('019736', '开放申购', None),
            entry('019737', '封闭期', None, 'C', '宝盈纳斯达克100指数C')]))
        self.assertEqual([r['status'] for r in d['funds']], ['unlimited', 'paused'])
        self.assertTrue(all(r['limit_yuan'] is None for r in d['funds']))

    def test_reject_bad_structure_and_duplicate_code(self):
        for raw in ['not json', '{"funds": []}',
                    fixture([entry('019736'), entry('019736')]),
                    fixture(date='2999-01-01')]:
            with self.assertRaises(ValueError):
                q.parse_source(raw)

    def test_merge_preserves_mixed_share_status_and_amounts(self):
        d = q.parse_source(fixture())
        g = q.group_funds(d['funds'], [dict(id='019736', name='宝盈纳斯达克100',
                                            index='ndx', codes=['019736', '019737'])])
        self.assertEqual(len(g), 1)
        self.assertEqual(g[0]['shares'], d['funds'])

    def test_first_baseline_is_not_a_change_and_later_change_is_recorded(self):
        d = q.parse_source(fixture())
        first = q.make_snapshot(d, [])
        self.assertEqual(first['changes'], [])
        self.assertEqual(first['source'], 'QINGUANGHUI')
        second = q.make_snapshot(
            q.parse_source(fixture([entry('019736', max_buy=5.0),
                                    entry('019737', '暂停申购', None, 'C',
                                          '宝盈纳斯达克100指数C')])),
            [], first)
        self.assertEqual(len(second['changes']), 1)
        self.assertEqual(second['changes'][0]['previous_limit_yuan'], 10)
        q.validate_snapshot(second)
        invalid = copy.deepcopy(second)
        invalid['groups'][0]['shares'] = []
        with self.assertRaises(ValueError):
            q.validate_snapshot(invalid)

    def test_missing_previous_fund_rejected_then_released_after_confirmations(self):
        first = q.make_snapshot(q.parse_source(fixture()), [])
        parsed = q.parse_source(fixture([entry('019736', max_buy=5.0)]))
        counts = {}
        for expected in (1, 2):
            with self.assertRaises(q.UnconfirmedMissingFunds) as rejected:
                q.make_snapshot(parsed, [], first, missing_counts=counts)
            counts = rejected.exception.counts
            self.assertEqual(counts, {'019737': expected})
        updated = q.make_snapshot(parsed, [], first, missing_counts=counts)
        q.validate_snapshot(updated)
        self.assertEqual([r['code'] for r in updated['funds']], ['019736'])

    def test_invalid_amount_share_is_skipped_not_fatal(self):
        for bad in (None, -5, 0, 'abc'):
            d = q.parse_source(fixture([
                entry('019736', max_buy=bad),
                entry('019737', '暂停申购', None, 'C', '宝盈纳斯达克100指数C')]))
            self.assertEqual([r['code'] for r in d['funds']], ['019737'])
            self.assertEqual([r['code'] for r in d['skipped']], ['019736'])
            snap = q.make_snapshot(d, [])
            q.validate_snapshot(snap)
            self.assertEqual(snap['source_total_yuan'], 0)

    def test_skipped_share_is_not_treated_as_missing(self):
        previous = q.make_snapshot(q.parse_source(fixture()), [])
        d = q.parse_source(fixture([
            entry('019736', max_buy=None),
            entry('019737', '暂停申购', None, 'C', '宝盈纳斯达克100指数C')]))
        snap = q.make_snapshot(d, [], previous)
        q.validate_snapshot(snap)
        self.assertEqual([r['code'] for r in snap['funds']], ['019737'])

    def test_many_invalid_amounts_still_fail(self):
        funds = [entry(code, max_buy=None) for code in q.TRACKED_CODES[:6]]
        with self.assertRaises(ValueError):
            q.parse_source(fixture(funds))

    def test_failed_fetch_preserves_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'data').mkdir()
            p = root / 'data/qdii.json'
            p.write_text('unchanged')
            with patch.object(q, 'ROOT', root), \
                    patch.object(q, 'fetch_snapshot', side_effect=ValueError('test failure')), \
                    patch.object(sys, 'argv', ['update_qdii.py', '--force']):
                with self.assertRaises(ValueError):
                    q.main()
            self.assertEqual(p.read_text(), 'unchanged')
            self.assertFalse(json.loads((root / 'data/qdii_status.json').read_text())['success'])

    def test_all_hours_are_eligible(self):
        for hour in range(24):
            self.assertTrue(q.eligible(dt.datetime(2026, 10, 12, hour, 0, tzinfo=q.TZ)))

    def test_real_snapshot_matches_mapping_and_summary(self):
        d = json.loads((ROOT / 'data/qdii.json').read_text())
        q.validate_snapshot(d)
        groups = q.group_funds(d['funds'],
                               json.loads((ROOT / 'data/qdii_groups.json').read_text()))
        self.assertEqual(groups, d['groups'])
        self.assertEqual(sum(len(g['shares']) for g in groups), d['share_count'])


if __name__ == '__main__':
    unittest.main()
