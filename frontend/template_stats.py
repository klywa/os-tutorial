"""Independent, server-local roster for the template statistics view."""
from threading import RLock
import re

import json_store
import reader_store
from site_access import state_dir

_lock = RLock()


def note_heroes(record, names):
    body = record['body']
    summary = reader_store.projection(record)['summary']
    # Explicit counter picks can also occur in composition metadata.
    excluded = set()
    counter_level = None
    for node in body['nodes']:
        if node['type'] == 'heading':
            level = node.get('level', 2)
            if '对策' in node.get('title', ''):
                counter_level = level
            elif counter_level is not None and level <= counter_level:
                counter_level = None
        if node['type'] == 'entry' and (counter_level is not None or
                re.match(r'^(?:【|\[|\*\*)?对策性?英雄', node.get('value', '').strip())):
            excluded.add(node.get('key'))
    heroes = (names.get(h, h) for h in summary['lineup_heroes'])
    return list(dict.fromkeys(h for h in heroes if h and h not in excluded
                              and h != '正文' and '对策' not in h and not h.startswith('card:')))


def seed(root, roster):
    names = {h['id']: h['name'] for h in json_store.read(root / 'entities/heroes.json', [])}
    rows, by_name, by_note = {}, {}, {}
    for item in roster:
        if item.get('deleted_at') or item.get('merged_into') or not item.get('enabled', True):
            continue
        name = item.get('display_name') or item['name']
        row = rows.setdefault(name, {'name': name, 'heroes': [], 'aliases': []})
        for alias in [name, item['name'], *item.get('aliases', [])]:
            if alias and alias != name and alias not in row['aliases']:
                row['aliases'].append(alias)
            by_name[alias] = row
        for uid in item.get('note_ids', []):
            by_note[uid] = row
    for note in reader_store.index(root)['notes']:
        if note.get('type') != 'lineup':
            continue
        record = json_store.load_record(root, note['id'], clone=False)
        if not record:
            continue
        meta = record['metadata']
        name = meta.get('lineup_name') or meta['title'].split('-')[0]
        row = by_note.get(note['id']) or rows.get(name) or by_name.get(name)
        if row is not None:
            row['heroes'] = list(dict.fromkeys(row['heroes'] + note_heroes(record, names)))
    return list(rows.values())


def board(server, change=None):
    path = state_dir(server) / 'template-statistics.json'
    with _lock:
        rows = json_store.read(path)
        if rows is None:
            from lineup_catalog import LineupCatalog
            rows = seed(server.root, LineupCatalog(server.root).roster())
            json_store.write_file(path, rows)
        if change is None:
            return rows
        name = change.get('name')
        if not isinstance(name, str) or not name.strip():
            raise ValueError('请填写阵容名称')
        name = name.strip()
        row = next((r for r in rows if r['name'] == name), None)
        if change.get('action') == 'add':
            if row is not None:
                raise ValueError('该阵容已在看板中')
            rows.extend(seed(server.root, [{'name': name}]))
        elif change.get('action') == 'save' and row is not None:
            heroes = change.get('heroes')
            if not isinstance(heroes, list) or not all(isinstance(h, str) for h in heroes):
                raise ValueError('请填写英雄名单')
            row['heroes'] = list(dict.fromkeys(h.strip() for h in heroes if h.strip()))
        else:
            raise ValueError('请选择看板中已有的阵容')
        json_store.write_file(path, rows)
        return rows
