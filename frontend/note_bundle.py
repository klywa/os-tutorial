"""Translate a knowledge workflow export into private approval rows."""

from collections import defaultdict
from copy import deepcopy
import hashlib
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

import document_sources
import json_document
import json_store
from note_import import changes, proposal_item
from proposals import _authority, _entry, _section
from workspace import Conflict, filename, store_lock


IDENTITY = re.compile(r'[A-Za-z0-9_-]{1,128}')
PLACEHOLDERS = {'暂无已确认的通用策略', '暂无已确认结论', '未提供', '待确认', '尚待确认', '待补充'}


def needs_evidence(node):
    return node['value'].strip().rstrip('。') not in PLACEHOLDERS | {''}


def conflicts_with_note(metadata, index):
    kind = metadata['type']
    seasons = set(json_store.membership(metadata))
    return any(row['id'] == metadata['id'] or row['path'].casefold() == metadata['path'].casefold()
               or (row['type'] == kind and ((kind == 'player' and row.get('player_id') == metadata.get('player_id'))
                   or (row['title'] == metadata['title'] and seasons.intersection(json_store.membership(row)))))
               for row in index)


def conflicts_with_alias(root, nid):
    pending = json_store.pending_save(root)
    index = pending['index'] if pending else json_store.read(root / json_store.INDEX, {})
    return nid in index.get('aliases', {})


def valid_detail(detail):
    if detail is None:
        return None
    if (not isinstance(detail, dict) or detail.get('schema_version') != 1
            or not isinstance(detail.get('run_id'), str)
            or not isinstance(detail.get('notes'), dict) or not isinstance(detail.get('stages'), dict)):
        raise ValueError('知识生成溯源文件格式无效')

    def known_stage_ids(keys):
        return isinstance(keys, list) and all(isinstance(key, str) and key in detail['stages'] for key in keys)

    for trace in detail['notes'].values():
        if not isinstance(trace, dict) or not isinstance(trace.get('nodes'), dict):
            raise ValueError('知识段落溯源格式无效')
        if 'overview_stage_ids' in trace and not known_stage_ids(trace['overview_stage_ids']):
            raise ValueError('阵容概览溯源缺少有效生成步骤')
        for row in trace['nodes'].values():
            if (not isinstance(row, dict) or not known_stage_ids(row.get('stage_ids'))
                    or (row.get('generated_value') is not None and not isinstance(row['generated_value'], str))):
                raise ValueError('溯源段落缺少有效生成步骤')
    for stage in detail['stages'].values():
        if not isinstance(stage, dict) or not isinstance(stage.get('label'), str):
            raise ValueError('溯源生成步骤格式无效')
    return detail


def _register_documents(root, records, detail):
    if not detail:
        return
    cited = defaultdict(list)
    for record in records:
        for claim in record['metadata'].get('claim_annotations', []):
            evidence = claim.get('evidence')
            if isinstance(evidence, list):
                for ref in evidence:
                    if isinstance(ref, dict) and ref.get('type') == 'document' and isinstance(ref.get('source'), str):
                        cited[ref['source']].append(ref)
    if not cited:
        return
    import wxq
    with store_lock(root, wait=True):
        registry = root / document_sources.REGISTRY
        content = wxq.read_json(registry, {'documents': []})
        known = {row['id'] for row in content['documents']}
        modified = False
        for stage in detail['stages'].values():
            output = stage.get('output')
            if not isinstance(output, dict) or not isinstance(output.get('source'), str):
                continue
            sid = output['source']
            if sid not in cited or sid in known:
                continue
            text = output.get('text')
            if not isinstance(text, str) or 'doc-' + hashlib.sha256(text.encode()).hexdigest() != sid:
                continue
            rows = [{'id': i, 'text': line} for i, line in enumerate(
                (line for line in text.splitlines() if line.strip()), 1)]
            if not rows or output.get('segments') != [{'paragraph': row['id'], 'text': row['text']} for row in rows]:
                continue
            if not any(type(ref.get('paragraph_start')) is int and type(ref.get('paragraph_end')) is int
                       and 1 <= ref['paragraph_start'] <= ref['paragraph_end'] <= len(rows)
                       and not {'start', 'end', 'frame'}.intersection(ref) for ref in cited[sid]):
                continue
            folder = root / 'raw/documents' / sid
            folder.mkdir(parents=True, exist_ok=True)
            artifact = folder / 'transcript.txt'
            artifact.write_bytes(text.encode())
            paragraph_file = folder / 'paragraphs.json'
            wxq.atomic_json(paragraph_file, rows)
            name = output.get('name')
            title = re.split(r'[/\\]', name)[-1].strip()[:128] if isinstance(name, str) else ''
            content['documents'].append({'id': sid, 'type': 'document', 'title': title or sid[:20],
                'sha256': sid.removeprefix('doc-'), 'artifact': artifact.relative_to(root).as_posix(),
                'paragraphs': paragraph_file.relative_to(root).as_posix(),
                'paragraph_sha256': hashlib.sha256(paragraph_file.read_bytes()).hexdigest(),
                'imported_at': wxq.now(), 'version': None})
            known.add(sid)
            modified = True
        if modified:
            registry.parent.mkdir(parents=True, exist_ok=True)
            wxq.atomic_json(registry, content)


def new_record(root, uploaded, known, *, allow_missing_sources=False):
    import wxq
    from player_identity import catalog

    meta = uploaded['metadata']
    nid, kind, title = (meta.get(key) for key in ('id', 'type', 'title'))
    if kind not in wxq.FOLDERS or not isinstance(title, str) or not title.strip():
        raise ValueError('新笔记类型或标题无效')
    title = title.strip()
    player = meta.get('player_id')
    if kind != 'other':
        players = catalog(root)
        if not isinstance(player, str) or player not in players:
            raise ValueError('请选择有效棋手')
        player_name = players[player]['name']
        if kind == 'player' and title != player_name or kind == 'lineup' and not title.endswith('-' + player_name):
            raise ValueError('笔记标题与棋手身份不一致')
    seasons = json_store.normalize_seasons(meta.get('seasons', ['S1']))
    aliases = meta.get('aliases', [])
    if not isinstance(aliases, list) or any(not isinstance(alias, str) for alias in aliases):
        raise ValueError('别名须为文字列表')
    path = f'knowledge/{wxq.FOLDERS[kind]}/{filename(title)}.json'
    paths = {row['path'].casefold() for row in known}
    if path.casefold() in paths:
        path = f'knowledge/{wxq.FOLDERS[kind]}/{filename(title)}-{seasons[0]}-{json_store.digest(nid)[:8]}.json'
    if meta.get('path') and meta['path'] != path:
        raise Conflict('新笔记可用路径与文件记录不一致，请重新生成以保留笔记链接')
    stored = {'id': nid, 'type': kind, 'title': title, 'path': path, 'seasons': seasons,
              'aliases': aliases, 'player_id': player if kind != 'other' else None}
    if 'modes' in meta:
        stored['modes'] = meta['modes']
    if conflicts_with_note(stored, known) or conflicts_with_alias(root, nid):
        raise Conflict('已有相同身份或同赛季同名笔记')
    result = json_store._import_new_note(root, stored, uploaded, allow_missing_sources=allow_missing_sources)
    if not allow_missing_sources:
        evidenced = {row['text_ref'] for row in result['metadata'].get('claim_annotations', []) if row.get('evidence')}
        for node in result['body']['nodes']:
            if node['type'] == 'entry' and needs_evidence(node) and node['id'] not in evidenced:
                raise ValueError('新增正文条目必须直接关联来源证据：'+node['key'])
    return result


def _new_row(record, batch):
    body, meta = record['body'], record['metadata']
    heading = next(node for node in body['nodes'] if node['type'] == 'heading' and node['level'] == 1)
    item = proposal_item(meta, batch, [], 'create', heading['id'], None, heading, [heading])
    item['proposed_document'] = body
    if 'modes' in meta:
        item['proposed_modes'] = meta['modes']
    item['section_entries'] = []
    for node in body['nodes']:
        if node['type'] != 'entry':
            continue
        claims = json_store.entry_claims(record, node['id'])
        item['section_entries'].append({'node': node, 'evidence_changes': [
            {'claim_id': claim['id'], 'evidence': claim.get('evidence', []), 'inference': claim.get('inference', False)}
            for claim in claims]})
    item['_created_record'] = record
    return item


def _section_entry(store, record, node, claims, *, allow_missing_sources):
    proposed = _entry(node)
    rows = [claim for claim in claims if claim.get('text_ref') == node['id'] and claim.get('evidence')]
    if not rows:
        if not allow_missing_sources and needs_evidence(proposed):
            raise ValueError('新增章节条目必须直接关联来源证据：'+node['key'])
        return {'node': proposed, 'evidence_changes': []}
    if len(rows) != 1:
        raise ValueError('段落首次添加证据时需要一条结论')
    row = rows[0]
    changes, _ = json_store.prepare_entry_evidence(store.root, record, node['id'],
        [{'claim_id': node['id']+'-claim', 'evidence': row['evidence'],
          'inference': row.get('inference', False)}], inserting=True, allow_missing=allow_missing_sources)
    return {'node': proposed, 'evidence_changes': changes}


def _existing_rows(store, record, uploaded, batch, issues, *, allow_missing_sources):
    original, meta = record['body'], record['metadata']
    body, supplied = uploaded['body'], uploaded['metadata']
    if supplied.get('revision') != meta['revision']:
        raise Conflict('正式笔记已更新，请对照当前版本后重新生成文件')
    if any(key in supplied and supplied[key] != meta.get(key) for key in ('type', 'title', 'player_id', 'path')):
        raise ValueError('笔记身份、标题或保存路径已改变')
    for key, default in (('aliases', []), ('seasons', ['S1']), ('modes', [])):
        if key in supplied and supplied[key] != meta.get(key, default):
            raise ValueError('此入口只受理正文和证据修改，别名、适用赛季和模式请在数据库中另行维护')
    json_document.validate(body)
    if body.get('semantics', {}) != original.get('semantics', {}):
        raise ValueError('已有笔记的结构化信息（含阵容概览）请在数据库中另行维护，送审文件须保留原值')
    nodes = body['nodes']
    old = {node['id']: node for node in original['nodes']}
    claims = supplied.get('claim_annotations', [])
    keep, removed, sections = [], set(), []
    last = None
    order = {node['id']: idx for idx, node in enumerate(nodes)}
    for index, node in enumerate(nodes):
        if node['id'] in removed:
            continue
        if node['id'] in old:
            if _section(nodes, node['id']) != _section(original['nodes'], node['id']):
                raise ValueError('既有章节、段落归属或顺序已变化')
            last = node['id']
        if node['type'] != 'heading' or node['id'] in old:
            keep.append(node)
            continue
        level = node['level']
        if level == 1 or last is None:
            raise ValueError('新章节必须位于原有一级标题之后')
        end = next((j for j in range(index + 1, len(nodes)) if nodes[j]['type'] == 'heading'
                    and nodes[j]['level'] <= level), len(nodes))
        part = nodes[index:end]
        if any(child['id'] in old for child in part):
            raise ValueError('新增章节不能隐式移动现有段落')
        removed.update(child['id'] for child in part)
        right = next((child['id'] for child in nodes[end:] if child['id'] in old), None)
        item = proposal_item(meta, batch, original['nodes'], 'insert', node['id'], None, node,
                             _section(original['nodes'], last), last, right, index)
        try:
            item['section_entries'] = [_section_entry(store, record, child, claims,
                                       allow_missing_sources=allow_missing_sources) for child in part
                                       if child['type'] == 'entry']
        except (ValueError, KeyError, Conflict) as exc:
            issues.append({'note_id': meta['id'], 'node_id': node['id'], 'message': str(exc)})
            continue
        item['section_nodes'] = part
        item['_context']['bundle_section'] = True
        sections.append(item)
    regular = changes(store, record, {'body': {**body, 'nodes': keep}, 'metadata': {**supplied,
                      'claim_annotations': [claim for claim in claims if claim.get('text_ref') not in removed]}},
                      batch, preserve_ids=True, issues=issues, allow_missing_sources=allow_missing_sources)
    protect = json_store.manual_nodes(record)
    accepted = []
    for item in regular:
        nid, node, base = [item[key] for key in ('node_id', 'proposed_node', 'base_node')]
        issue = item.pop('blocked_reason', None)
        if nid in protect and node != base:
            issue = '该段落受人工修改保护'
        elif (not allow_missing_sources and node and needs_evidence(node)
              and (not base or (node['key'],node['value']) != (base['key'],base['value']))
              and not item.get('evidence_changes')):
            issue = '新增或改义段落必须直接关联来源证据'
        if issue:
            issues.append({'note_id': meta['id'], 'node_id': nid, 'message': issue})
            continue
        item['order'] = order.get(nid, len(order))
        accepted.append(item)
    return sorted([*accepted, *sections], key=lambda row: row['order'])


def trace_for_item(detail, item):
    nid = item['note_id']
    trace = detail['notes'].get(nid, {})
    ids = [item['node_id'], *(entry['node']['id'] for entry in item.get('section_entries', []))]
    available = trace.get('nodes', {})
    nodes = {key: available[key] for key in ids if key in available}
    overview_ids = trace.get('overview_stage_ids', []) if item['kind'] == 'create' else []
    if not nodes and not overview_ids:
        return None
    stage_ids = [key for value in nodes.values() for key in value['stage_ids']]
    stages = {key: detail['stages'][key] for key in [*stage_ids, *overview_ids]}
    note_trace = {'nodes': nodes}
    if overview_ids:
        note_trace['overview_stage_ids'] = overview_ids
    return {'schema_version': 1, 'run_id': detail['run_id'], 'notes': {nid: note_trace}, 'stages': stages}


def links(item):
    nodes = item.get('section_nodes', item.get('proposed_document', {}).get('nodes', [item['proposed_node']]))
    for node in nodes:
        if not node or node['type'] != 'entry':
            continue
        for href in re.findall(r'\]\(<?([^\s)>]+)>?(?:\s+[^)]*)?\)', node['value']):
            try:
                url = urlsplit(unquote(href))
            except ValueError:
                continue
            if url.scheme in ('note', 'wxq-note'):
                yield url.path
            elif not url.scheme and not url.netloc and url.path.lower().endswith(('.json', '.md')):
                yield Path(url.path).stem.casefold()


def _dependency_groups(items, new_names, issues):
    by_id = {item['id']: item for item in items}
    new_items = {item['note_id']: item['id'] for item in items if item['kind'] == 'create'}
    failed = set(new_names.values()) - new_items.keys()
    deps = {item['id']: {new_names[link] for link in links(item) if link in new_names} for item in items}
    dropped = set()
    while True:
        missing = {pid for pid, refs in deps.items() if pid not in dropped and refs & failed}
        if not missing:
            break
        for pid in missing:
            item = by_id[pid]
            issues.append({'note_id': item['note_id'], 'node_id': item['node_id'],
                           'message': '目标新笔记未能送审，关联改动暂不能送审'})
            if item['kind'] == 'create':
                failed.add(item['note_id'])
        dropped.update(missing)
    edges = defaultdict(set)
    by_removed_node = {(item['note_id'], item['node_id']): item['id'] for item in items
                       if item['kind'] == 'delete' and item['id'] not in dropped}
    for pid, refs in deps.items():
        if pid in dropped:
            continue
        item = by_id[pid]
        neighbors = {new_items[ref] for ref in refs if ref in new_items} - {pid}
        if item['kind'] == 'insert':
            for key in ('left', 'right'):
                anchor = (item['note_id'], item['_context'].get(key))
                if anchor in by_removed_node:
                    neighbors.add(by_removed_node[anchor])
        for neighbor in neighbors:
            edges[pid].add(neighbor)
            edges[neighbor].add(pid)
    seen = set()
    for pid in edges:
        if pid in seen:
            continue
        component, remaining = set(), {pid}
        while remaining:
            member = remaining.pop()
            component.add(member)
            remaining.update(edges[member] - component)
        seen.update(component)
        ids = sorted(component)
        group = {'id': json_store.digest(ids)[:26], 'proposal_ids': ids}
        for member in component:
            by_id[member]['approval_group'] = group
    return [item for item in items if item['id'] not in dropped]


def submit(store, actor, data):
    _authority(actor)
    allow_missing_sources = data.get('allow_missing_sources', False)
    if (set(data) - {'document', 'detail', 'allow_missing_sources'} or not isinstance(data.get('document'), dict)
            or type(allow_missing_sources) is not bool):
        raise ValueError('请选择有效的知识工作流 JSON')
    records = data['document'].get('notes')
    if not isinstance(records, list) or not 1 <= len(records) <= 100:
        raise ValueError('每次须选择 1–100 篇笔记')
    ids = set()
    for item in records:
        if not isinstance(item, dict) or not isinstance(item.get('body'),dict) or not isinstance(item.get('metadata'),dict):
            raise ValueError('笔记正文或附件格式无效')
        meta = item['metadata']
        nid = meta.get('id')
        if not isinstance(nid,str) or not IDENTITY.fullmatch(nid) or nid in ids:
            raise ValueError('笔记身份无效或重复')
        if not isinstance(meta.get('claim_annotations', []), list) or any(
                not isinstance(claim,dict) for claim in meta.get('claim_annotations', [])):
            raise ValueError('笔记证据格式无效')
        ids.add(nid)
    detail = valid_detail(data.get('detail'))
    batch = 'note-bundle-'+json_store.digest([actor['username'], data['document']])
    with store._db() as conn:
        store._private_ready()
        existing, stored_detail = store._bundle_get(conn,batch)
        if existing is not None:
            previously_allowed_missing = existing.pop('_allow_missing_sources', False)
            retry_missing_sources = allow_missing_sources and not previously_allowed_missing and existing.get('issues')
            if (detail is None or stored_detail is not None) and not retry_missing_sources:
                return existing
        detail = stored_detail if stored_detail is not None else detail
        _register_documents(store.root, records, detail)
        issues, items, new_names = [], [], {}
        previous = [store._get(conn, pid) for pid in existing['ids']] if existing else []
        previous_fields = {(item['note_id'], item['kind'], item['node_id']) for item in previous}
        previous_creates = {item['note_id']: item['status'] for item in previous if item['kind'] == 'create'}
        known = list(json_store.reader_index(store.root))
        retry_records = records if existing is None or existing.get('issues') else []
        for uploaded in retry_records:
            meta = uploaded['metadata']
            nid = meta['id']
            if not meta.get('revision'):
                if previous_creates.get(nid) == 'approved':
                    continue
                new_names[nid] = nid
                if isinstance(meta.get('path'), str) and meta['path']:
                    new_names[Path(meta['path']).stem.casefold()] = nid
                if isinstance(meta.get('title'), str) and meta['title'].strip():
                    new_names[meta['title'].strip().casefold()] = nid
                if nid in previous_creates:
                    continue
            try:
                if meta.get('revision'):
                    items.extend(_existing_rows(store, store._note(nid), uploaded, batch, issues,
                                                allow_missing_sources=allow_missing_sources))
                else:
                    record = new_record(store.root, uploaded, known, allow_missing_sources=allow_missing_sources)
                    known.append(record['metadata'])
                    new_names[Path(record['metadata']['path']).stem.casefold()] = nid
                    items.append(_new_row(record, batch))
            except (ValueError, TypeError, KeyError, Conflict) as exc:
                issues.append({'note_id': nid, 'message': str(exc)})
        items = [item for item in items if (item['note_id'], item['kind'], item['node_id']) not in previous_fields]
        if len(previous) + len(items) > 1000:
            raise ValueError('一次最多提交 1000 条提案')
        if retry_records:
            pending = [item for item in previous if item['status'] == 'pending']
            items = _dependency_groups([*pending, *items], new_names, issues)
            previous_ids = {item['id'] for item in previous}
            items = [item for item in items if item['id'] not in previous_ids]
        all_items = [*previous, *items]
        for item in all_items:
            item['author'] = actor['username']
            if allow_missing_sources:
                item['_context']['allow_missing_sources'] = True
            if detail and trace_for_item(detail, item):
                item['has_trace'] = True
            store._put(conn, item)
        result = {'ids': [item['id'] for item in all_items], **({'issues': issues} if issues else {})}
        if all_items:
            store._bundle_put(conn, batch, {**result, '_allow_missing_sources': allow_missing_sources}, detail)
        return result
