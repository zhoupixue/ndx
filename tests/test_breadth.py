import copy
import sys
import unittest
from pathlib import Path

import pandas as pd
from ndx_daily import breadth, card_breadth
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from build_site import with_current_breadth


class BreadthTests(unittest.TestCase):
    def test_nasdaq_state_ignores_a_stronger_spx(self):
        values = {'n50': [47.5], 'n200': [47.5], 's50': [65], 's200': [62.4]}
        pair = {k: pd.Series(v) for k, v in values.items()}
        card = card_breadth(pair, None)
        self.assertEqual(card['st'][0], '偏弱')
        self.assertEqual(card['v'], '47.5%')

    def test_missing_latest_is_not_replaced_by_a_yesterday_value(self):
        pair = {'n50': pd.Series([60, None]), 'n200': pd.Series([55, 56])}
        self.assertEqual(card_breadth(pair, None)['v'], '数据缺失')

    def test_denominator_is_full_universe_not_returned_columns(self):
        closes = pd.DataFrame({i: range(201) for i in range(59)})
        self.assertTrue(pd.isna(breadth(closes, 100)[200].iloc[-1]))
        closes[60] = range(201)
        self.assertEqual(breadth(closes, 100)[200].iloc[-1], 100)

    def test_legacy_public_card_and_overview_both_use_ndx(self):
        report = dict(date='2026-12-04', sources=[['宽度', 'Yahoo', '2026-12-04']],
                      br={'n50': [47.5], 'n200': [47.5], 's50': [65], 's200': [62.4]},
                      cards=[{'t':'01 价格','v':'-13.9%','st':['回调','bad']},
                             {'t':'02 宽度','v':'62% · 47%','st':['中性偏强','ok']}])
        before = copy.deepcopy(report)
        updated = with_current_breadth(report)
        self.assertEqual(report, before)
        self.assertEqual(updated['cards'][1]['st'][0], '偏弱')
        self.assertIn('宽度：偏弱', updated['overview'])
        report['sources'][0][2] = '2026-12-03'
        self.assertEqual(with_current_breadth(report)['cards'][1]['v'], '数据缺失')
