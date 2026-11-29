"""Schema6 inputs, slot planning, and field evidence for knowledge generation."""

from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import re
from urllib.parse import quote as uri_quote

from workflow.template_generation.run import read


NOTE_TYPES = {'player': 'players', 'lineup': 'lineups', 'other': 'other'}
CLAIM_KINDS = {'mechanic', 'general_strategy', 'conditional_strategy'}
SAFE_ID = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')
SAFE_TITLE = re.compile(r'[^\x00-\x1f]{1,120}\Z')
LINEUP_MODES = ('万象大赛', '万象速决')


def lineup_modes(values):
    if (not isinstance(values, list) or any(mode not in LINEUP_MODES for mode in values)
            or len(values) != len(set(values))):
        raise ValueError('适用模式须为不重复的万象大赛或万象速决列表')
    return values


def stable_id(*parts):
    return 'n-' + sha256('\0'.join(parts).encode()).hexdigest()[:20]


def filename(title):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f：]', '－', title).strip(' .')[:90]


def heading(node_id, level, title):
    return {'id': node_id, 'type': 'heading', 'level': level, 'title': title,
            'space': ' ', 'separator': '\n\n'}


def entry(node_id, key):
    return {'id': node_id, 'type': 'entry', 'key': key, 'show_key': key != '正文',
            'value': '', 'separator': '\n\n'}


def valid_identity(metadata):
    if not isinstance(metadata, dict):
        raise ValueError('笔记附件须为 JSON 对象')
    note_id, title, note_type = (metadata.get(k) for k in ('id', 'title', 'type'))
    if not isinstance(note_id, str) or not SAFE_ID.fullmatch(note_id):
        raise ValueError('笔记 ID 缺失或无效')
    if (not isinstance(title, str) or not SAFE_TITLE.fullmatch(title) or title != title.strip()
            or not re.search(r'[\u3400-\u9fff]', title)):
        raise ValueError(f'{note_id} 的笔记标题无效')
    if note_type not in NOTE_TYPES:
        raise ValueError(f'{note_id} 的笔记类型须为 player、lineup 或 other')
    if note_type in ('player', 'lineup') and not re.fullmatch(r'player:\d+', str(metadata.get('player_id'))):
        raise ValueError(f'{note_id} 须指定正式 player_id')
    seasons = metadata.get('seasons', ['S1'])
    if not isinstance(seasons, list) or not seasons or any(season not in ('S1', 'S2') for season in seasons):
        raise ValueError(f'{note_id} 须指定至少一个有效赛季（S1 或 S2）')
    if 'modes' in metadata:
        if note_type != 'lineup':
            raise ValueError('只有阵容笔记可设置适用模式')
        lineup_modes(metadata['modes'])


def validate_record(record):
    metadata, body = record['metadata'], record['body']
    valid_identity(metadata)
    if not isinstance(body, dict) or body.get('schema_version') != 6 or not isinstance(body.get('nodes'), list):
        raise ValueError(f'{metadata["id"]} 的正文必须是 schema6')
    top_titles, ids = [], set()
    for node in [*body['nodes'], *body.get('supporting_nodes', [])]:
        if not isinstance(node, dict) or not isinstance(node.get('id'), str) or not node['id'] or node['id'] in ids:
            raise ValueError(f'{metadata["id"]} 正文节点的 ID 缺失或重复')
        ids.add(node['id'])
        if node.get('type') == 'heading':
            if type(node.get('level')) is not int or not 1 <= node['level'] <= 6 or not isinstance(node.get('title'), str) or '\n' in node['title']:
                raise ValueError(f'{node["id"]} 的标题格式无效')
            if node['level'] == 1:
                top_titles.append(node['title'])
        elif node.get('type') == 'entry':
            if (not isinstance(node.get('key'), str) or not node['key'].strip()
                    or not isinstance(node.get('value'), str) or type(node.get('show_key')) is not bool
                    or not node['show_key'] and node['key'] != '正文'):
                raise ValueError(f'{node["id"]} 的条目格式无效')
        else:
            raise ValueError(f'{node["id"]} 的节点类型无效')
        for field in ('separator', 'prefix', 'key_suffix', 'space'):
            if field in node and not isinstance(node[field], str):
                raise ValueError(f'{node["id"]} 的格式字段无效')
    if top_titles != [metadata['title']]:
        raise ValueError(f'{metadata["id"]} 的一级标题与附件不一致')
    claims = metadata.get('claim_annotations', [])
    if (not isinstance(claims, list)
            or any(not isinstance(claim, dict) or claim.get('text_ref') not in ids for claim in claims)):
        raise ValueError(f'{metadata["id"]} 的证据指向未知节点')
    semantics = body.get('semantics', {})
    if not isinstance(semantics, dict):
        raise ValueError(f'{metadata["id"]} 的语义字段须为对象')
    if metadata['type'] == 'lineup' and semantics.get('players') != [metadata['player_id']]:
        raise ValueError(f'{metadata["id"]} 的阵容适用棋手必须与笔记绑定一致')

    def check_refs(value):
        if isinstance(value, dict):
            if '$text' in value and value['$text'] not in ids:
                raise ValueError(f'{metadata["id"]} 的语义字段指向未知节点')
            for child in value.values():
                check_refs(child)
        elif isinstance(value, list):
            for child in value:
                check_refs(child)

    check_refs(semantics)
    return record


def load_note(base, item):
    if not isinstance(item, dict) or not isinstance(item.get('path'), str):
        raise ValueError('输入笔记须声明 type 与 JSON 路径 path')
    path = (base / item['path']).resolve()
    content = read(path)
    if isinstance(content, dict) and isinstance(content.get('notes'), list):
        matches = [row for row in content['notes'] if isinstance(row, dict) and 'body' in row
                   and isinstance(row.get('metadata'), dict) and row['metadata'].get('type') == item.get('type')
                   and ('id' not in item or row['metadata'].get('id') == item['id'])]
        if len(matches) != 1:
            raise ValueError(f'请在 {path.name} 中用明确的 type 和 id 指定一篇输入笔记')
        record = {'body': matches[0]['body'], 'metadata': matches[0]['metadata']}
    elif isinstance(content, dict) and 'body' in content and 'metadata' in content:
        record = {'body': content['body'], 'metadata': content['metadata']}
    else:
        meta_path = (base / item['metadata_path']).resolve() if item.get('metadata_path') else path.with_name(path.stem + '.meta.json')
        record = {'body': content, 'metadata': read(meta_path)}
    validate_record(record)
    if item.get('type') != record['metadata'].get('type'):
        raise ValueError(f'{path.name} 声明的笔记类型与附件不符')
    if 'id' in item and item['id'] != record['metadata']['id']:
        raise ValueError(f'{path.name} 声明的笔记 ID 与附件不符')
    return record


def prepare_targets(root, base, items, targets):
    if not isinstance(items, list):
        raise ValueError('输入笔记 notes 须为数组')
    known = {}
    for item in items:
        note = load_note(base, item)
        nid = note['metadata']['id']
        if nid in known:
            raise ValueError(f'输入笔记重复：{nid}')
        known[nid] = note
    index_file = root / 'knowledge' / 'index.meta.json'
    index = read(index_file).get('notes', []) if index_file.is_file() else []
    outputs, seen_paths = [], set()
    for target in targets:
        if not isinstance(target, dict):
            raise ValueError('每个输出目标须为对象')
        note_type = target.get('type')
        if note_type not in NOTE_TYPES:
            raise ValueError('每份目标笔记须声明 type 为 player、lineup 或 other')
        note_id, title, player = (target.get(k) for k in ('id', 'title', 'player_id'))
        matching = [row for row in [*index, *(record['metadata'] for record in known.values())]
                    if note_id and row.get('id') == note_id or row.get('type') == note_type
                    and (note_type == 'player' and player and row.get('player_id') == player
                         or title and row.get('title') == title)]
        matching = list({row['id']: row for row in matching}.values())
        if len(matching) > 1:
            raise ValueError(f'目标匹配多篇已有笔记：{title}')
        if matching:
            row = matching[0]
            if note_id and row['id'] != note_id:
                raise ValueError(f'目标身份已存在，请使用已有 ID：{row["id"]}')
            note_id = row['id']
            if note_id not in known:
                known[note_id] = load_note(root, {'type': note_type, 'path': row['path']})
        if note_id in known:
            record = deepcopy(known[note_id])
            metadata = record['metadata']
            if (metadata['type'] != note_type or title and title != metadata['title']
                    or player and player != metadata.get('player_id')):
                raise ValueError(f'{note_id} 的目标身份与已有文件不符')
        else:
            if not isinstance(title, str) or not title:
                raise ValueError('新建目标必须明确标题')
            if note_type == 'player' and isinstance(player, str) and re.fullmatch(r'player:\d+', player):
                canonical = 'player-' + player.split(':', 1)[1]
                if note_id and note_id != canonical:
                    raise ValueError(f'新棋手笔记与 player_id 对应的 ID 是 {canonical}')
                note_id = canonical
            note_id = note_id or 'note-' + stable_id(note_type, title, player or '')[2:]
            metadata = {'id': note_id, 'type': note_type, 'title': title, 'player_id': player,
                        'path': f'knowledge/{NOTE_TYPES[note_type]}/{filename(title)}.json',
                        'seasons': target.get('seasons', ['S1']), 'claim_annotations': []}
            if any(str(row.get('path', '')).casefold() == metadata['path'].casefold() for row in index):
                raise ValueError(f'{title} 转成文件名后与已有笔记路径相同，请指定不同标题')
            record = {'body': {'schema_version': 6, 'leading': '',
                               'nodes': [heading(stable_id(note_id, 'title'), 1, title)]},
                      'metadata': metadata}
            if note_type == 'lineup':
                from frontend.server import workspace

                record['body']['semantics'] = {**workspace.default_meta({}), 'players': [player]}
        if 'modes' in target:
            record['metadata']['modes'] = lineup_modes(target['modes'])
        validate_record(record)
        if metadata['id'] in {r['metadata']['id'] for _, r in outputs} or metadata.get('path') in seen_paths and metadata.get('path'):
            raise ValueError(f'目标笔记重复：{metadata["id"]}')
        seen_paths.add(metadata.get('path'))
        outputs.append((target, record))
    return known, outputs


def sections(value):
    if not isinstance(value, list):
        raise ValueError('知识槽位须提供 sections 数组')
    result = []
    for row in value:
        if not isinstance(row, dict) or not isinstance(row.get('title'), str):
            raise ValueError('知识槽位须提供章节标题')
        path = [p.strip() for p in row['title'].split('／')]
        keys = row.get('keys', [])
        if (len(path) > 5 or any(not p or len(p) > 80 or '\n' in p for p in path)
                or not isinstance(keys, list) or any(not isinstance(k, str) or not k.strip() or '\n' in k or len(k) > 80 for k in keys)):
            raise ValueError('知识槽位的章节或字段名无效')
        result.append((tuple(path), [k.strip() for k in keys]))
    return result


def layout(nodes):
    headings, entries = {(): 0}, {}
    current = ()
    for index, node in enumerate(nodes):
        if node['type'] == 'heading':
            current = () if node['level'] == 1 else current[:node['level'] - 2] + (node['title'],)
            headings.setdefault(current, index)
        else:
            entries[node['id']] = current
    return headings, entries


def add_slots(body, note_id, required, additional):
    nodes = body['nodes']
    proposed = {}
    for path, keys in [*sections(required), *sections(additional)]:
        for length in range(1, len(path) + 1):
            proposed.setdefault(path[:length], [])
        proposed[path].extend(k for k in keys if k not in proposed[path])
    # Add each heading after the existing sibling before it, or before the next
    # known sibling. The original node sequence and identities stay untouched.
    for path in proposed:
        headings, _ = layout(nodes)
        if path in headings:
            continue
        parent = headings[path[:-1]]
        level = len(path) + 1
        following = [headings[p] for p in proposed if p[:-1] == path[:-1] and p in headings
                     and list(proposed).index(p) > list(proposed).index(path)]
        end = next((i for i, n in enumerate(nodes[parent + 1:], parent + 1)
                    if n['type'] == 'heading' and n['level'] < level), len(nodes))
        at = min((i for i in following if parent < i < end), default=end)
        nodes.insert(at, heading(stable_id(note_id, 'section', *path), level, path[-1]))
    for path, keys in proposed.items():
        headings, paths = layout(nodes)
        section_at = headings[path]
        at = next((i for i, n in enumerate(nodes[section_at + 1:], section_at + 1)
                   if n['type'] == 'heading'), len(nodes))
        existing_keys = {n['key'] for n in nodes[section_at + 1:at] if paths.get(n['id']) == path}
        for key in dict.fromkeys(keys):
            if key not in existing_keys:
                nodes.insert(at, entry(stable_id(note_id, 'field', *path, key), key))
                at += 1
    return layout(nodes)[1]


def protect(metadata, node_id, claims):
    return (metadata.get('node_annotations', {}).get(node_id, {}).get('origin') == 'manual'
            or any(c.get('origin') == 'manual' for c in claims))


def resolve_evidence(refs, sources):
    if not isinstance(refs, list) or not refs:
        raise ValueError('新增或改写正文须提供直接支持该段的证据')
    evidence = []
    for ref in refs:
        if not isinstance(ref, dict) or ref.get('source') not in sources:
            raise ValueError('证据引用未知来源')
        first, last = (ref.get(k) for k in ('first', 'last'))
        source = sources[ref['source']]
        if (type(first) is not int or type(last) is not int
                or not 1 <= first <= last <= len(source['segments'])):
            raise ValueError('证据段落范围不在已提供原文中')
        selected = source['segments'][first - 1:last]
        if source['source'].startswith('doc-'):
            item = {'type': 'document', 'source': source['source'],
                    'paragraph_start': first, 'paragraph_end': last}
        else:
            start, end = selected[0].get('start'), selected[-1].get('end')
            if (not all(type(t) in (float, int) and 0 <= t <= 86400 for t in (start, end)) or end < start):
                raise ValueError('证据缺少真实录像时间定位')
            item = {'source': source['source'], 'start': start, 'end': end}
        if item not in evidence:
            evidence.append(item)
    return evidence


def card_strings(value):
    """Collect text only from the effect/skill fields supplied for this card."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for child in value:
            yield from card_strings(child)
    elif isinstance(value, dict):
        for key, child in value.items():
            if isinstance(child, (dict, list)) or key in {'effect', 'description', 'desc'}:
                yield from card_strings(child)


def checked_value(value, reply, cards, links):
    quotes = reply.get('quotes', [])
    if not isinstance(quotes, list):
        raise ValueError('卡牌引文必须是数组')
    for quote in quotes:
        if not isinstance(quote, dict):
            raise ValueError('卡牌引文格式无效')
        season, entity, text = (quote.get(k) for k in ('season', 'entity', 'text'))
        card = cards.get(season, {}).get(entity) if isinstance(season, str) and isinstance(entity, str) else None
        attribute = quote.get('attribute')
        if attribute is None:
            supported = card and isinstance(text, str) and any(text in actual for actual in card_strings(card))
        else:
            supported = (card and isinstance(attribute, str) and any(
                isinstance(values, dict) and attribute in values and str(values[attribute]) == text
                for values in (card.get('stats'), card.get('attributes'))))
        if not supported or not isinstance(text, str) or not text.strip() or text not in value:
            raise ValueError('卡牌引文必须同时出现在本段和对应赛季卡牌效果中')

    def link(match):
        target = match.group(1)
        if target not in links:
            raise ValueError(f'关联知识指向未知笔记：{target}')
        href = re.sub(r'[\s()%#?]', lambda char: uri_quote(char.group(), safe=''), links[target]['filename'])
        return '](' + href + ')'

    return re.sub(r'\]\(note:([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\)', link, value)


def claim_update(update, claim, sources, *, same_value):
    kind, inference = (update.get(k) for k in ('kind', 'inference'))
    if kind not in CLAIM_KINDS or type(inference) is not bool:
        raise ValueError('改写须说明证据类型 kind 及是否为推导 inference')
    previous = claim.get('evidence', [])
    retain = update.get('retain', list(range(1, len(previous) + 1)) if same_value else [])
    if not isinstance(retain, list) or any(type(i) is not int or not 1 <= i <= len(previous) for i in retain):
        raise ValueError('旧证据编号无效')
    chosen = [previous[i - 1] for i in dict.fromkeys(retain)]
    direct = resolve_evidence(update['evidence'], sources) if update.get('evidence') else []
    evidence = chosen + [item for item in direct if item not in chosen]
    if not evidence:
        raise ValueError('段内每项结论须保留或提供实际证据')
    return {**claim, 'kind': kind, 'inference': inference, 'evidence': evidence}, bool(direct)


def field_result(reply, node, path, previous_claims, protected, sources, cards, links, *, is_hero=False):
    from .hero_fields import HERO_FIELD_REQUIREMENTS, has_content, normalize_hero_value

    approval = reply
    if is_hero and not protected and isinstance(reply, dict) and reply.get('action') == 'write':
        fields = reply.get('hero_fields')
        if isinstance(fields, dict):
            known = [f'{label}：{fields[label].strip()}' for label in (*HERO_FIELD_REQUIREMENTS, '其他作用')
                     if has_content(fields.get(label))]
            approval = {**reply, 'value': '　'.join(known)}
        if not has_content(approval.get('value')):
            approval = {'action': 'gap', 'reason': '英雄各项暂缺有据内容'}
        elif not approval.get('evidence') and not approval.get('claims'):
            original, _ = normalize_hero_value(node['value'])
            proposed, _ = normalize_hero_value(approval['value'])
            approval = ({'action': 'keep', 'reason': '保留原文'} if original == proposed else
                        {'action': 'gap', 'reason': '本次英雄更新未提供来源证据'})
    value, claims, reason = approved_field(approval, node, path, previous_claims, protected, sources, cards, links)
    if is_hero:
        display, gaps = normalize_hero_value(value)
        return (value if protected else display), claims, reason, gaps
    return value, claims, reason, []


def approved_field(reply, node, path, previous_claims, protected, sources, cards, links):
    if not isinstance(reply, dict) or reply.get('action') not in ('keep', 'write', 'gap'):
        raise ValueError('知识更新须返回 write、keep 或 gap')
    action = reply['action']
    if action != 'write' or protected:
        return node['value'], previous_claims, ('人工保护' if protected else reply.get('reason', action))
    value = reply.get('value')
    if not isinstance(value, str) or not value.strip():
        raise ValueError('改写须含有效的 value')
    value = checked_value(value, reply, cards, links)
    same_value = value == node['value']
    if same_value and not (reply.get('evidence') or reply.get('claims') or 'retain' in reply):
        return value, previous_claims, '保留原文'
    default = {
        'id': node['id'] + '-claim', 'text_ref': node['id'], 'display_ref': node['id'],
        'condition': '', 'version': None, 'origin': 'reviewed_synthesis',
        'section': path[-1] if path else '正文',
    }
    updates = reply.get('claims')
    if updates is None and len(previous_claims) <= 1:
        pairs = [(reply, previous_claims[0] if previous_claims else default)]
    else:
        if (not isinstance(updates, list) or len(updates) != len(previous_claims) or not previous_claims
                or any(not isinstance(c, dict) or not isinstance(c.get('claim_id'), str) for c in updates)):
            raise ValueError('该段有多个已有结论时，须逐项提供 claims 证据，或保留原文')
        mapped = {c['claim_id']: c for c in updates}
        if mapped.keys() != {c['id'] for c in previous_claims}:
            raise ValueError('改写证据必须沿用该段已有的全部结论 ID')
        pairs = [(mapped[old['id']], old) for old in previous_claims]
    claims, direct = zip(*(claim_update(update, claim, sources, same_value=same_value) for update, claim in pairs))
    if not same_value and not any(direct):
        raise ValueError('新增或改写正文须提供直接支持该段的新来源证据')
    return value, list(claims), '采用有据内容'
