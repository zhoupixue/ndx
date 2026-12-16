#!/usr/bin/env python3
"""Read QDII quotas from qdii.qinguanghui.com's public JSON, filtered to the
original 43 tracked share codes (the former FEIXIA universe), so the total
and baseline stay on the same caliber. Read-only; no login, no bypassing
any verification gate. The source updates once a day (~09:30 CST); the
snapshot records the source date so a not-yet-updated read is never
mistaken for a change or a failure."""
import argparse
import copy
import math
from collections import Counter
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import urllib.request
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'https://qdii.qinguanghui.com/data/latest.json'
SOURCE_NAME = 'QINGUANGHUI'
TZ = ZoneInfo('Asia/Shanghai')

# Original 43 tracked shares (former FEIXIA universe), in baseline order.
# The alternative source lists more share classes (T/D/I/F etc.); filtering
# to these codes keeps the ¥ total and the change baseline unchanged.
TRACKED_CODES = (
    '019736', '019737', '000834', '008971', '270042', '006479', '160213',
    '019524', '019525', '012752', '539001', '017641', '019305', '019172',
    '019173', '016452', '016453', '019441', '019442', '050025', '006075',
    '017028', '017030', '040046', '014978', '018064', '018065', '015299',
    '015300', '018966', '018967', '016532', '016533', '007721', '007722',
    '018043', '018044', '161125', '012860', '161130', '012870', '019547',
    '019548',
)


def now():
    return dt.datetime.now(dt.timezone.utc)


def atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + '\n')
    os.replace(temp, path)


def _valid_limit(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value > 0)


def parse_source(raw):
    """Parse the source JSON (bytes or str) into tracked-share rows.

    Status mapping: 限大额+positive max_buy -> limited; 开放申购 without a
    disclosed limit -> unlimited; 暂停申购/封闭期 -> paused. A tracked
    share with an unknown status or an invalid limit is skipped and logged
    (not fatal) unless too many are abnormal, which fails the whole round
    and keeps the previous snapshot. A tracked code absent from the source
    entirely is left out here and handled by the missing-share
    confirmation logic in make_snapshot."""
    if isinstance(raw, (bytes, bytearray)):
        raw = raw.decode('utf-8')
    try:
        doc = json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError('源站 JSON 解析失败')
    if not isinstance(doc, dict) or not isinstance(doc.get('funds'), list):
        raise ValueError('源站数据结构变化')
    funds_all = doc['funds']
    if not 40 <= len(funds_all) <= 1000:
        raise ValueError('源站基金数量异常')
    source_date = doc.get('date')
    try:
        parsed_date = dt.date.fromisoformat(source_date)
    except (ValueError, TypeError):
        raise ValueError('源站数据日期缺失或无效')
    if parsed_date > dt.datetime.now(TZ).date() + dt.timedelta(days=1):
        raise ValueError('源站数据日期在未来')
    updated_at = doc.get('updated_at')
    if updated_at is not None:
        try:
            stamp = dt.datetime.fromisoformat(updated_at)
        except (ValueError, TypeError):
            raise ValueError('源站更新时间无效')
        if stamp.tzinfo is None:
            raise ValueError('源站更新时间缺时区')

    by_code = {}
    for entry in funds_all:
        if not isinstance(entry, dict):
            raise ValueError('源站基金条目结构变化')
        code = entry.get('code')
        if not isinstance(code, str) or not re.fullmatch(r'\d{6}', code):
            raise ValueError('源站基金代码无效')
        if code in by_code:
            raise ValueError('源站重复基金代码')
        by_code[code] = entry

    rows, skipped = [], []
    for code in TRACKED_CODES:
        entry = by_code.get(code)
        if entry is None:
            continue  # Absent entirely: missing-share confirmation decides.
        name = entry.get('name')
        if not isinstance(name, str) or not name.strip() or \
                not any(k in name for k in ('纳斯达克', '纳指', '标普')):
            raise ValueError('出现未识别基金名称')
        share = entry.get('share_class')
        if share in ('-', '', None):
            share = '独立份额'
        if share not in ('A', 'C', '独立份额'):
            raise ValueError('份额类别变化')
        raw_status = entry.get('status')
        max_buy = entry.get('max_buy')
        if raw_status in ('暂停申购', '封闭期'):
            state, amount, label = 'paused', None, '暂停申购'
        elif raw_status == '开放申购' and max_buy is None:
            state, amount, label = 'unlimited', None, '不限购'
        elif raw_status in ('限大额', '开放申购') and _valid_limit(max_buy):
            state, amount = 'limited', float(max_buy)
            label = f'{amount:g}元'
        else:
            reason = ('状态未知' if raw_status not in ('限大额', '开放申购')
                      else '额度缺失或无效')
            skipped.append(dict(code=code, name=name, share_class=share,
                                raw_value=max_buy, source_label=raw_status,
                                reason=reason))
            print(f'QDII 跳过异常份额 {code} {name}（{share}类）：'
                  f'status={raw_status!r} max_buy={max_buy!r} 原因={reason}',
                  file=sys.stderr)
            continue
        rows.append(dict(code=code, name=name, share_class=share, status=state,
                         limit_yuan=amount, source_label=label))
    if not rows:
        raise ValueError('跟踪份额全部缺失')
    # Tolerance cap: more than 3 skipped and over 10% of tracked shares
    # means the source changed wholesale; fail and keep the old snapshot.
    if len(skipped) > 3 and len(skipped) > 0.1 * len(TRACKED_CODES):
        raise ValueError(f'异常份额过多（{len(skipped)}/{len(TRACKED_CODES)}），保留上一版')
    reported_total = sum(float(e['max_buy']) for e in funds_all
                         if _valid_limit(e.get('max_buy'))
                         and e.get('status') not in ('暂停申购', '封闭期'))
    return dict(funds=rows, skipped=skipped,
                source_total_yuan=sum(r['limit_yuan'] or 0 for r in rows),
                source_total_yuan_reported=reported_total,
                source_date=source_date,
                source_updated_at=updated_at,
                source_update_label=source_date)


def group_funds(funds, mapping):
    by_code = {r['code']: r for r in funds}
    used = set()
    result = []
    mapped = [c for g in mapping for c in g['codes']]
    if len(mapped) != len(set(mapped)):
        raise ValueError('配对表重复代码')
    for g in mapping:
        members = [by_code[c] for c in g['codes'] if c in by_code]
        if not members:
            continue
        if len(members) > 1 and len({r['share_class'] for r in members}) != len(members):
            raise ValueError('份额类别重复')
        result.append(dict(id=g['id'], name=g['name'], index=g['index'], shares=members))
        used.update(r['code'] for r in members)
    for r in funds:
        if r['code'] not in used:
            index = 'spx' if '标普' in r['name'] else 'ndx'
            result.append(dict(id=r['code'], name=r['name'], index=index, shares=[r]))
    if sum(len(g['shares']) for g in result) != len(funds):
        raise ValueError('合并后份额不守恒')
    return result


def validate_snapshot(data):
    # FEIXIA snapshots from before the 2026-12-16 source switch stay valid.
    if data.get('schema_version') != 1 or data.get('source') not in ('FEIXIA', SOURCE_NAME):
        raise ValueError('QDII 数据版本或来源无效')
    stamp = dt.datetime.fromisoformat(data['fetched_at'])
    if stamp.tzinfo is None or stamp > now() + dt.timedelta(minutes=5):
        raise ValueError('采集时间无效')
    if data.get('source_date') is not None:
        dt.date.fromisoformat(data['source_date'])
    funds = data['funds']
    codes = [r['code'] for r in funds]
    if not funds or len(codes) != len(set(codes)) or data['share_count'] != len(funds):
        raise ValueError('QDII 份额数量不一致')
    for r in funds:
        if not re.fullmatch(r'\d{6}', r['code']):
            raise ValueError('QDII 基金代码无效')
        amount = r['limit_yuan']
        if r['status'] == 'limited':
            if isinstance(amount, bool) or not isinstance(amount, (int, float)) \
                    or not 0 < amount < float('inf'):
                raise ValueError('QDII 有限额度无效')
        elif r['status'] in ('paused', 'unlimited'):
            if amount is not None:
                raise ValueError('QDII 暂停或不限购不能具有有限额度')
        else:
            raise ValueError('QDII 状态无效')
    if dict(Counter(r['status'] for r in funds)) != data['counts']:
        raise ValueError('QDII 状态统计不一致')
    if not isinstance(data['source_total_yuan'], (int, float)) \
            or not math.isfinite(data['source_total_yuan']) or data['source_total_yuan'] < 0:
        raise ValueError('QDII 合计无效')
    if abs(sum(r['limit_yuan'] or 0 for r in funds) - data['source_total_yuan']) > .001:
        raise ValueError('QDII 合计不一致')
    members = [r for g in data['groups'] for r in g['shares']]
    if data['group_count'] != len(data['groups']) \
            or sorted(members, key=lambda r: r['code']) != sorted(funds, key=lambda r: r['code']):
        raise ValueError('QDII 合并丢失或重复份额')
    return data


MISSING_CONFIRMATIONS = 3


class UnconfirmedMissingFunds(ValueError):
    def __init__(self, counts):
        self.counts = counts
        pending = ', '.join(f'{code} ({count}/{MISSING_CONFIRMATIONS})'
                            for code, count in sorted(counts.items())
                            if count < MISSING_CONFIRMATIONS)
        super().__init__('待确认缺失份额，保留上一版：' + pending)


def make_snapshot(parsed, mapping, previous=None, captured=None, digest=None,
                  *, missing_counts=None):
    captured = captured or now().isoformat()
    funds = copy.deepcopy(parsed['funds'])
    groups = group_funds(funds, mapping)
    counts = Counter(r['status'] for r in funds)
    previous = previous or {}
    old = {r['code']: r for r in previous.get('funds', [])}
    missing_counts = missing_counts or {}
    skipped = parsed.get('skipped', [])
    absent = set(old) - {r['code'] for r in funds} - {r['code'] for r in skipped}
    counts_by_code = {code: min(missing_counts.get(code, 0) + 1, MISSING_CONFIRMATIONS)
                      for code in absent}
    if any(count < MISSING_CONFIRMATIONS for count in counts_by_code.values()):
        raise UnconfirmedMissingFunds(counts_by_code)
    history = previous.get('changes', [])[:200]
    for r in funds:
        last = old.get(r['code'])
        if not last:
            continue  # First collection establishes a baseline, not a change.
        if (last['status'], last['limit_yuan']) != (r['status'], r['limit_yuan']):
            history.insert(0, dict(code=r['code'], name=r['name'], observed_at=captured,
                                   previous_status=last['status'],
                                   previous_limit_yuan=last['limit_yuan'],
                                   status=r['status'], limit_yuan=r['limit_yuan']))
    return dict(schema_version=1, source=SOURCE_NAME, source_url=SOURCE,
                fetched_at=captured,
                source_update_label=parsed['source_update_label'],
                source_updated_at=parsed.get('source_updated_at'),
                source_date=parsed.get('source_date'),
                source_total_yuan=parsed['source_total_yuan'],
                source_total_yuan_reported=parsed.get('source_total_yuan_reported'),
                skipped_funds=skipped,
                source_sha256=digest,
                share_count=len(funds), group_count=len(groups),
                counts=dict(counts), funds=funds, groups=groups,
                changes=history[:200])


def eligible(moment=None):
    # 全天开放；保留函数和 --gate-only 供旧启动器兼容使用。
    return True


def fetch_snapshot():
    req = urllib.request.Request(
        SOURCE,
        headers={'User-Agent': 'NDX-QDII-monitor/1.0 (+https://github.com/zhoupixue/ndx)',
                 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=45) as res:
        if res.status != 200 or 'json' not in res.headers.get('Content-Type', ''):
            raise ValueError('源站响应异常')
        raw = res.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError('源数据体积异常')
    path = ROOT / 'data/qdii.json'
    previous = json.loads(path.read_text()) if path.exists() else None
    mapping = json.loads((ROOT / 'data/qdii_groups.json').read_text())
    status_path = ROOT / 'data/qdii_status.json'
    status = json.loads(status_path.read_text()) if status_path.exists() else {}
    return make_snapshot(parse_source(raw), mapping, previous,
                         digest=hashlib.sha256(raw).hexdigest(),
                         missing_counts=status.get('missing_counts'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--gate-only', action='store_true')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    if a.gate_only:
        value = 'true' if eligible() else 'false'
        print('eligible=' + value)
        if os.environ.get('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
                f.write('eligible=' + value + '\n')
        return
    attempted = now().isoformat()
    try:
        snapshot = validate_snapshot(fetch_snapshot())
        atomic(ROOT / 'data/qdii.json', snapshot)
        atomic(ROOT / 'data/qdii_status.json', dict(
            success=True, attempted_at=attempted,
            source_date=snapshot.get('source_date')))
        print(f"QDII 已核验：{snapshot['share_count']} 个份额，{snapshot['group_count']} 行，"
              f"总额 ¥{snapshot['source_total_yuan']:g}，数据源日期 {snapshot.get('source_date')}")
    except Exception as e:
        status = dict(success=False, attempted_at=attempted,
                      message='本次获取或校验失败，保留上次数据')
        if isinstance(e, UnconfirmedMissingFunds):
            status['missing_counts'] = e.counts
        atomic(ROOT / 'data/qdii_status.json', status)
        print('QDII 更新失败：' + str(e), file=sys.stderr)
        raise


if __name__ == '__main__':
    main()
