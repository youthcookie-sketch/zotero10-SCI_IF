"""Shared offline journal matching; no network/client initialization."""
import hashlib
import json
import os
import re
from pathlib import Path

MANAGED = re.compile(r'^\s*(JCR分区|影响因子|中科院分区|中科院Top|分区数据来源)\s*[:：]')

def norm(value):
    return re.sub(r'[^a-z0-9\u4e00-\u9fff]', '', str(value or '').lower().replace('&', 'and'))

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def save(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Exclusive creation: never overwrite an earlier run or backup.
    with path.open('x', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())

def read_table(path, required):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        found = []
        for ws in wb.worksheets:
            rows = iter(ws.values)
            for _ in range(20):
                row = next(rows, None)
                if row is None:
                    break
                headers = [str(v).strip() if v is not None else '' for v in row]
                if set(required) <= set(headers):
                    found.append([dict(zip(headers, r)) for r in rows if any(v is not None for v in r)])
                    break
        if len(found) != 1:
            raise ValueError(f'{path}: expected exactly one worksheet with headers {required}; found {len(found)}')
        return found[0]
    finally:
        wb.close()

class Tables:
    def __init__(self, config):
        self.config = config
        self.jcr = read_table(config['jcr_file'], ['期刊名', 'ISSN号', 'eISSN号', '2025影响因子', '分区', 'Wos学科信息'])
        self.cas = read_table(config['cas_file'], ['Journal', '分区', 'Top'])
        self.sources = {k: {'path': config[k], 'sha256': sha(config[k])} for k in ('jcr_file', 'cas_file')}
        self.jnames = self.index(self.jcr, ['期刊名'], norm)
        self.cnames = self.index(self.cas, ['Journal'], norm)
        self.issns = self.index(self.jcr, ['ISSN号', 'eISSN号'], norm)

    @staticmethod
    def index(rows, fields, normalizer):
        index = {}
        for row in rows:
            for key in set(normalizer(row.get(f)) for f in fields):
                if key:
                    index.setdefault(key, []).append(row)
        return index

    def match(self, data):
        name = data.get('publicationTitle', '')
        alias = self.config.get('aliases', {}).get(name, name)
        by_name = self.jnames.get(norm(alias), [])
        by_issn = []
        for code in re.findall(r'\b\d{4}-?\d{3}[\dXx]\b', data.get('ISSN', '')):
            by_issn += self.issns.get(norm(code), [])
        candidates = by_issn or by_name
        identities = {norm(r['期刊名']) for r in candidates}
        if len(identities) > 1 or (by_issn and by_name and identities != {norm(r['期刊名']) for r in by_name}):
            return None, None, 'ambiguous JCR identity or ISSN/title conflict'
        # If ISSN matches, use canonical JCR title to match CAS too.
        cas = self.cnames.get(norm(candidates[0]['期刊名'] if candidates else alias), [])
        if not cas:
            cas = self.cnames.get(norm(alias), [])
        return candidates, cas, None

    def enrich(self, data):
        if data.get('itemType') != 'journalArticle' or not data.get('publicationTitle'):
            return None, 'skipped: not a journalArticle or no journal title'
        jcr, cas, error = self.match(data)
        if error:
            return None, 'review: ' + error
        values = {}
        warnings = []
        if jcr:
            impacts = {str(r['2025影响因子']).strip() for r in jcr if r.get('2025影响因子') is not None}
            if len(impacts) != 1 or any(r.get('2025影响因子') is None for r in jcr):
                return None, 'review: inconsistent/missing impact factor'
            impact = next(iter(impacts))
            try:
                if not 0 <= float(impact) < float('inf'):
                    raise ValueError()
            except ValueError:
                return None, 'review: nonnumeric impact factor'
            qs = {str(r.get('分区', '')).strip() for r in jcr}
            if not qs <= {'Q1', 'Q2', 'Q3', 'Q4'}:
                return None, 'review: invalid JCR quartile'
            if len(qs) == 1:
                quartile = next(iter(qs))
            else:
                groups = {q: sorted({str(r.get('Wos学科信息', '')).strip() for r in jcr if str(r['分区']).strip() == q}) for q in sorted(qs)}
                if any(not s for subjects in groups.values() for s in subjects):
                    return None, 'review: missing JCR category'
                quartile = '；'.join(q + '（' + '；'.join(subjects) + '）' for q, subjects in groups.items())
            values.update({'JCR分区': quartile, '影响因子': impact})
        else:
            warnings.append('JCR not found in local table')
        if cas:
            zones = {str(r.get('分区')).replace('.0', '').strip() for r in cas}
            tops = {str(r.get('Top')).strip() for r in cas}
            if len(zones) != 1 or not zones <= {'1', '2', '3', '4'} or len(tops) != 1 or not tops <= {'是', '否'}:
                return None, 'review: ambiguous/invalid CAS values'
            values.update({'中科院分区': next(iter(zones)) + '区', '中科院Top': next(iter(tops))})
        else:
            warnings.append('CAS not found in local table')
        if not values:
            return None, 'unmatched: local tables only; existing Extra preserved'
        # Replace only successfully matched fields, never erase unmatched old values.
        keys = set(values) | {'分区数据来源'}
        original = data.get('extra', '')
        kept = [line for line in original.split('\n') if not (MANAGED.match(line) and MANAGED.match(line).group(1) in keys)]
        source = []
        if jcr:
            source.append(Path(self.config['jcr_file']).name + '（2025影响因子列）')
        if cas:
            source.append(Path(self.config['cas_file']).name)
        values['分区数据来源'] = '；'.join(source)
        extra = '\n'.join(k + ': ' + v for k, v in values.items())
        if original and kept:
            extra += '\n' + '\n'.join(kept)
        return extra, '; '.join(warnings) or 'matched'

