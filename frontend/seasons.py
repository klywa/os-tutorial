from pathlib import Path
import re
from urllib.parse import parse_qs, quote, urlsplit

import json_store as store
import reader_store
from note_seasons import SEASONS, membership


def selected(url):
    values = parse_qs(urlsplit(url).query, keep_blank_values=True).get('season', ['S1'])
    if len(values) != 1 or values[0] not in SEASONS:
        raise ValueError('未知赛季')
    return values[0]


def matches(row, season):
    return season in membership(row)


def catalog(value, season):
    rows = [r for r in value['notes'] if matches(r, season)]
    return {**value, 'notes': rows, 'revision': store.digest([value['revision'], season])}


def members(root, season):
    index = reader_store.index(root)
    return {r['id']: r for r in index.get('notes', []) if matches(r, season)}


def ids(root, season):
    index = reader_store.index(root)
    current = {r['id'] for r in index.get('notes', []) if matches(r, season)}
    return current | {key for key, target in index.get('aliases', {}).items() if target in current}


def filter_links(value, allowed):
    result = dict(value)
    for field, key in (('related', 'id'), ('guide_related', 'note')):
        if field in result:
            result[field] = [item for item in result[field]
                             if (item.get(key) if isinstance(item, dict) else item) in allowed]
    return result


def note(root, nid, season, player=None):
    value = store.resolve_note(root, nid, player)
    if not value or not matches(value, season):
        return None
    result = filter_links(value, ids(root, season))
    current = members(root, season)
    result['related'] = [current[item] if isinstance(item, str) else item for item in result['related']
                         if not isinstance(item, str) or item in current]
    return result


def rows(root, values, season):
    allowed = ids(root, season) if store.enabled(root) else {r['id'] for r in values}
    return [filter_links(r, allowed) for r in values if matches(r, season)]


def dataset(root, season, resource, default):
    return store.read(Path(root) / 'website-data' / 'seasons' / season / (resource + '.json'), default)


def card_image_sources(root, season, shared):
    root = Path(root).resolve()
    folder = (root / 'website-data' / 'seasons' / season).resolve()
    sources = [(folder, 'images.json')] if folder.is_relative_to(root) else []
    return [(folder.resolve(), store.read(folder / manifest, {}))
            for folder, manifest in [*sources, *shared]]


def card_image_path(sources, identity, kind):
    for folder, manifest in sources:
        key = manifest.get('entities', {}).get(identity, {}).get(kind)
        relative = manifest.get('assets', {}).get(key, {}).get('path')
        if not isinstance(relative, str) or not key:
            continue
        path = Path(relative)
        if path.anchor or '..' in path.parts or path.suffix.lower() not in ('.img', '.png', '.jpg', '.jpeg', '.webp', '.gif'):
            continue
        target = (folder / path).resolve()
        if target.is_relative_to(folder) and target.is_file():
            return target
    return None


def card_image_fields(row, sources, season):
    images = {kind + '_url': f'/api/cards/{quote(row["id"], safe="")}/images/{kind}?season={season}'
              for kind in ('thumb', 'image') if card_image_path(sources, row['id'], kind)}
    return {**row, **images, 'image_status': 'ready'} if images else row


def send_card_image(handler, path):
    blob = path.read_bytes()
    if blob.startswith(b'\x89PNG\r\n\x1a\n'):
        mime = 'image/png'
    elif blob.startswith(b'\xff\xd8'):
        mime = 'image/jpeg'
    elif blob.startswith(b'RIFF') and blob[8:12] == b'WEBP':
        mime = 'image/webp'
    elif blob.startswith((b'GIF87a', b'GIF89a')):
        mime = 'image/gif'
    else:
        raise KeyError('图片格式无效')
    handler.send_response(200)
    handler.send_header('Content-Type', mime)
    handler.send_header('Content-Length', str(len(blob)))
    handler.send_header('Cache-Control', 'private, no-store')
    handler.send_header('X-Content-Type-Options', 'nosniff')
    handler.end_headers()
    handler.wfile.write(blob)


def cards(root, season, path, *, shared_images=()):
    values = dataset(root, season, 'cards', [])
    if path == '/api/cards/status':
        return {'version': store.digest(values), 'state': 'ready' if values else 'empty'}
    sources = card_image_sources(root, season, shared_images)
    if path == '/api/cards':
        return [card_image_fields(row, sources, season) for row in values]
    image = re.fullmatch(r'/api/cards/([^/]+)/images/(thumb|image)', path)
    if image:
        identity, kind = image.groups()
        if not any(row['id'] == identity for row in values):
            raise KeyError('卡牌不存在')
        target = card_image_path(sources, identity, kind)
        if target is None:
            raise KeyError('图片不存在')
        return target
    target = next((row for row in values if row['id'] == path.removeprefix('/api/cards/')), None)
    if target is None:
        raise KeyError('卡牌不存在')
    return card_image_fields(target, sources, season)


def options(root, season, sections):
    entities = dataset(root, season, 'entities', None)
    if entities is None:
        entities = [{k: row[k] for k in ('id', 'name', 'category', 'aliases') if k in row}
                    for row in dataset(root, season, 'cards', [])]
    players = [{k: row.get(k) for k in ('id', 'name', 'category', 'aliases')}
               for row in reader_store.entities(root) if row['category'] == 'players']
    return {'entities': entities, 'authoring_players': players,
            'factions': dataset(root, season, 'factions', []), 'sections': sections}


def search(root, query, season, cat):
    wanted = query.lower().split()
    entities = reader_store.entities(root) if season == 'S1' else dataset(root, season, 'entities', [])
    labels = {e['id']: ' '.join([e.get('name') or '', *(e.get('aliases') or [])]).lower() for e in entities}
    found = []
    for row in cat['notes']:
        projection = reader_store.cached(root, row)
        if projection and all(term in projection['text'] + ' ' + ' '.join(labels.get(ref, '') for ref in projection['refs']) for term in wanted):
            found.append(row['id'])
    return {'ready': cat['ready'], 'revision': cat['revision'], 'ids': found}


def template_read(root, season, path):
    if path == '/api/templates':
        value = dataset(root, season, 'templates', {'schema_version': 1, 'groups': [], 'events': []})
        return {**value, 'revision': store.digest(value)}
    if path == '/api/templates/warnings':
        return {'items': [], 'unseen_items': [], 'notification_revision': store.digest([]), 'unseen': False}
    raise KeyError('模板接口不存在')


def protected_write(path):
    return path.startswith(('/api/dashboard/usage/', '/api/cards/')) or path == '/api/cards'


def scoped_note_id(path):
    match = re.match(r'^/api/notes/([^/]+)(?:/|$)', path)
    return match[1] if match and match[1] not in ('catalog', 'search') else None
