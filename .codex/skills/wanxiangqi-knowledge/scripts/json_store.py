"""Canonical JSON knowledge pairs, lightweight index and recoverable transactions.

Legacy dictionaries returned by notes() are transient projections for existing
source tracking and filters, never an additional persisted source of text.
"""
from collections import Counter
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import uuid
from functools import lru_cache
import json_document as document
from save_timing import timed

INDEX = 'knowledge/index.meta.json'
JOURNAL = 'raw/knowledge/pending-json-save.json'
NOTE_IMPORT_MAX_BYTES = 2_000_000
LINEUP_MODES = ('万象大赛', '万象速决')


def read(path, default=None):
    path = Path(path)
    return json.loads(path.read_text('utf-8-sig')) if path.exists() else default


@lru_cache(maxsize=128)
def _cached_read(path, modified, size):
    return read(path)


def cached_read(path):
    path = Path(path)
    stat = path.stat()
    return _cached_read(str(path.resolve()), stat.st_mtime_ns, stat.st_size)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def snapshot_view(record):
    return {'body':record['body'],
            'metadata':{k:v for k,v in record['metadata'].items() if k not in ('history','history_head','history_count','conflicts')}}


def snapshot(record):
    return deepcopy(snapshot_view(record))


def editable_record(record):
    """History entries are append-only; copy the list, not every old snapshot."""
    meta = deepcopy({k:v for k,v in record['metadata'].items() if k!='history'})
    if 'history' in record['metadata']:
        meta['history'] = list(record['metadata']['history'])
    return {'body':deepcopy(record['body']), 'metadata':meta}


def manual_nodes(record):
    meta = record['metadata']
    ids = {nid for nid, info in meta.get('node_annotations', {}).items() if info.get('origin') == 'manual'}
    ids.update(c['text_ref'] for c in meta.get('claim_annotations', []) if c.get('origin') == 'manual')
    values = {n['id']:n.get('value','') for n in [*record['body']['nodes'],*record['body'].get('supporting_nodes',[])]}
    manual_texts = [values.get(c['text_ref'],'').strip() for c in meta.get('claim_annotations',[]) if c.get('origin')=='manual']
    section = None
    for node in record['body']['nodes']:
        if node['type'] == 'heading' and node['level'] == 2:
            section = node['title']
        if section in meta.get('manual_sections', []):
            ids.add(node['id'])
        if node['type']=='entry' and any(text and (text in document.render_node(node) or node['value'].strip() in text) for text in manual_texts):
            ids.add(node['id'])
    return ids


def enabled(root):
    return (Path(root) / INDEX).is_file()


def initialize(root):
    """Initialize an empty directory only. Never migrate or remove material."""
    import wxq
    from workspace import store_lock
    root = Path(root)
    with store_lock(root,wait=True):
        if enabled(root):return
        if any(p.is_file() for p in (root/'knowledge').rglob('*')):
            raise ValueError('知识目录已有材料，请显式迁移；初始化不会转换或清理文件')
        for folder in ('raw/sources','raw/reports','entities/raw','knowledge/lineups','knowledge/players','knowledge/other'):
            (root/folder).mkdir(parents=True,exist_ok=True)
        for category in wxq.CATEGORIES:
            path=root/'entities'/(category+'.json')
            if not path.exists():write_file(path,[])
        save(root,[])


@timed('write')
def write_file(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    compact = path.name == Path(JOURNAL).name or 'knowledge-history' in path.parts or path.parent.name=='history-summaries'
    text = (json.dumps(value, ensure_ascii=False, separators=(',', ':')) if compact
            else json.dumps(value, ensure_ascii=False, indent=2)) + '\n'
    if path.exists() and path.read_text('utf-8') == text:
        return
    import wxq
    wxq.atomic_text(path, text)


def target(root, path, metadata=False):
    root = Path(root).resolve()
    result = (root / path).resolve()
    if not result.is_relative_to(root / 'knowledge') or result.suffix != '.json' or (not metadata and result.name.endswith('.meta.json')):
        raise ValueError('非法JSON知识路径')
    return result


def meta_path(path):
    return str(Path(path).with_suffix('.meta.json')).replace('\\', '/')


def validate_modes(values, kind):
    if kind != 'lineup':
        raise ValueError('只有阵容笔记可以设置适用模式')
    if (not isinstance(values, list) or any(value not in LINEUP_MODES for value in values)
            or len(values) != len(set(values))):
        raise ValueError('阵容适用模式须为不重复的万象大赛或万象速决')


def check_record(record):
    body, meta = record['body'], record['metadata']
    document.validate(body)
    document.validate({'schema_version':6,'nodes':[*body['nodes'],*body.get('supporting_nodes',[])]})
    if meta.get('type') not in ('lineup', 'player', 'other') or not re.fullmatch(r'[a-zA-Z0-9_-]+', meta.get('id', '')):
        raise ValueError('笔记身份无效')
    if not isinstance(meta.get('title'), str) or not meta['title'].strip():
        raise ValueError('笔记标题无效')
    if meta['type']=='lineup' and (not isinstance(meta.get('aliases',[]),list)
            or any(not isinstance(value,str) for value in meta.get('aliases',[]))):
        raise ValueError('阵容别名必须是字符串列表')
    if 'modes' in meta:
        validate_modes(meta['modes'], meta['type'])
    folders={'lineup':'lineups','player':'players','other':'other'}
    if Path(meta.get('path','')).parent.as_posix() != 'knowledge/'+folders[meta['type']]:
        raise ValueError('正文路径必须位于对应知识目录')
    if meta['type'] in ('player', 'lineup') and not meta.get('player_id'):
        raise ValueError('棋手及阵容笔记必须绑定棋手')
    headings = [n for n in body['nodes'] if n['type'] == 'heading' and n['level'] == 1]
    if len(headings) != 1 or headings[0]['title'] != meta['title']:
        raise ValueError('正文必须包含唯一且与笔记名称一致的一级标题')
    texts = {n['id'] for n in [*body['nodes'], *body.get('supporting_nodes', [])]}
    def check_refs(value):
        if isinstance(value, dict):
            if '$text' in value and value['$text'] not in texts:
                raise ValueError('知识引用不存在：' + str(value['$text']))
            for v in value.values():check_refs(v)
        elif isinstance(value, list):
            for v in value:check_refs(v)
    check_refs(body.get('semantics', {}))
    for c in meta.get('claim_annotations', []):
        if c.get('text_ref') not in texts:
            raise ValueError('证据关联的知识节点不存在')
    if meta['type'] == 'lineup' and body.get('semantics', {}).get('players') != [meta['player_id']]:
        raise ValueError('阵容适用棋手必须与笔记绑定一致')


from note_seasons import membership, normalize as normalize_seasons


def save(root, items, aliases=None, origin='save', review_refs=None, *, partial=False, prepare_only=False, storage_version=None, retire_ids=()):
    """Caller holds store_lock. Publish changed pairs and a complete light index."""
    root = Path(root)
    previous = read(root / INDEX, {'notes': []})
    old_rows = {row['id']: row for row in previous['notes']}
    changed, before, rows = [], [], []
    import knowledge_history as history_store
    external = (storage_version or previous.get("storage_version")) == 2
    archives = []
    ids, paths = set(), set()
    for incoming in items:
        nid = incoming['metadata']['id']
        if nid in ids:
            raise ValueError('重复笔记身份或文件名')
        ids.add(nid)
        old = _disk_record(root, old_rows[nid]) if nid in old_rows else None
        if old is not None and incoming == old and (storage_version is None or storage_version==previous.get('storage_version')):
            rows.append(old_rows[nid])
            continue
        record = editable_record(incoming)
        if record['metadata']['type']=='lineup':record['metadata'].setdefault('aliases',[])
        record['metadata']['seasons'] = normalize_seasons(record['metadata'].get('seasons', membership(old['metadata']) if old else ['S1']))
        check_record(record)
        m = record['metadata']; target(root, m['path'])
        m['body_sha256'] = digest(record['body'])
        if external: archives.extend(history_store.extract(record))
        ignored = {'revision', 'history', 'history_head', 'history_count'} if external else {'revision'}
        m['revision'] = digest({'body': record['body'], 'metadata': {k:v for k,v in m.items() if k not in ignored}})[:20]
        row = {k:m.get(k) for k in ('id','type','title','path','player_id','revision','seasons')}
        if 'modes' in m:
            row['modes'] = m['modes']
        rows.append(row)
        changed.append(record)
        if old is not None: before.append(old)
    if partial:
        replacements = {r['id']:r for r in rows}
        rows = [replacements.pop(r['id'], r) for r in previous['notes']] + list(replacements.values())
    for row in rows:
        target(root, row['path'])
        if row['path'].casefold() in paths:
            raise ValueError('重复笔记身份或文件名')
        paths.add(row['path'].casefold())
    index = {'schema_version':6, 'notes':rows,
             'aliases':deepcopy(aliases if aliases is not None else previous.get('aliases', {}))}
    if external: index['storage_version'] = 2
    retired = [r['path'] for r in previous['notes'] if r['path'] not in {x['path'] for x in rows}]
    # Only explicitly authorized retirements receive final archival snapshots.
    for nid in retire_ids:
        if nid not in old_rows or nid in {r['id'] for r in rows}:
            raise ValueError('显式退役记录必须存在且不再出现在活动索引中')
        archives.extend(history_store.archive_record(_disk_record(root, old_rows[nid]), origin='retire')['writes'])
    if not changed and not retired and index == previous:
        return []
    from note_review import version_writes
    journal = {'schema_version':6, 'origin':origin, 'delta':True, 'records':changed, 'index':index,
               'versions':version_writes(root, before, changed, origin, review_refs), 'retired':retired}
    if archives:journal['archives'] = archives
    if external:
        for entry in journal.pop('versions'):
            if entry['path'].startswith('knowledge-history/'):
                archives.append(entry)
            elif not entry['path'].endswith('/index.meta.json'):
                archives.append(history_store.version_write(entry['value']))
        journal['versions'] = []
        journal['archives'] = archives
    if prepare_only:return journal
    write_file(root / JOURNAL, journal)
    recover(root)
    return changed


def automatic_journal(journal):
    if not journal:return False
    origin = journal.get('origin')
    if origin is not None:return origin in ('official', 'usage_aliases')
    # Old metadata-only saves have no provenance (including automatic aliases).
    # Preserve ambiguous pre-upgrade writes for explicit review as well.
    if journal.get('versions') == []:return True
    return any(entry.get('value', {}).get('origin') in ('official', 'usage_aliases')
               for entry in journal.get('versions', []))


def pending_save(root):
    journal = read(Path(root)/JOURNAL)
    return None if automatic_journal(journal) else journal


def recover(root, *, official=True, apply_official_notes=False):
    if official and (Path(root)/'raw/knowledge/pending-official-sync.json').exists():
        from official_sync import recover as recover_official
        recover_official(root)
    root = Path(root)
    journal = read(root / JOURNAL)
    if not journal:
        return
    if automatic_journal(journal) and not apply_official_notes:
        from official_sync import defer_notes
        defer_notes(root, journal)
        (root/JOURNAL).unlink()
        return
    from knowledge_history import immutable
    for entry in journal.get('archives', []):
        immutable(root, entry['path'], entry['value'])
    for entry in journal.get('versions', []):
        write_file(root / entry['path'], entry['value'])
    for record in journal['records']:
        check_record(record)
        path = record['metadata']['path']
        write_file(target(root, path), record['body'])
        write_file(target(root, meta_path(path), True), record['metadata'])
        # Rebuildable projections never make canonical saves depend on cache availability.
        try:
            from reader_store import write_record
            write_record(root,record)
        except (OSError,ValueError,KeyError):pass
    write_file(root / INDEX, journal['index'])
    for path in journal.get('retired', []):
        for name in (path, meta_path(path)):
            p = target(root, name, True)
            if p.exists():
                import wxq
                wxq.backup_file(p)
                p.unlink()
    from knowledge_conflicts import immutable_event
    for entry in journal.get('sync_events', []):
        immutable_event(root, entry['path'], entry['value'])
    import wxq
    wxq.retry_file_access(lambda:(root / JOURNAL).unlink(missing_ok=True))


def _disk_record(root, row):
    try:
        body = cached_read(target(root, row['path']))
        meta = cached_read(target(root, meta_path(row['path']), True))
    except FileNotFoundError:
        body = meta = None
    if body is None or meta is None or digest(body) != meta.get('body_sha256') or meta.get('revision') != row.get('revision'):
        baseline = read(deferred_baseline_path(root, row))
        if baseline and baseline['metadata'].get('revision') == row.get('revision'):
            check_record(baseline)
            if digest(baseline['body']) == baseline['metadata'].get('body_sha256'):return baseline
        raise ValueError('正文与附件不一致：' + row['path'])
    return {'body':body, 'metadata':meta}


def deferred_baseline_path(root, row):
    return Path(root)/'raw/official-sync/deferred-baselines'/f'{digest([row["id"], row.get("revision")])}.json'


def preserve_deferred_baselines(root, journal):
    """Read an interrupted save's last consistent pairs without restoring tracked files."""
    root = Path(root)
    affected = {record['metadata']['id'] for record in journal.get('records', [])}
    def candidates(relative):
        path = root/relative
        value = read(path)
        if value is not None:yield value
        folder = root/'raw/backups/knowledge'/Path(relative).relative_to('knowledge').parent
        if folder.exists():
            for backup in sorted(folder.iterdir(), reverse=True):
                if backup.name.startswith(path.name+'.') and backup.name.endswith('.bak'):
                    yield read(backup)
    for row in read(root/INDEX, {'notes':[]})['notes']:
        if row['id'] not in affected:continue
        try:
            _disk_record(root, row)
            continue
        except ValueError:pass
        meta = next((m for m in candidates(meta_path(row['path'])) if m.get('revision') == row.get('revision')), None)
        body = next((b for b in candidates(row['path']) if meta and digest(b) == meta.get('body_sha256')), None)
        if meta is None or body is None:
            raise ValueError('旧自动事务已保留，但缺少一致的旧版备份，请人工恢复：'+row['path'])
        baseline = {'body':body, 'metadata':meta}
        check_record(baseline)
        write_file(deferred_baseline_path(root, row), baseline)


@timed('read')
def load_record(root, nid, *, clone=True):
    """Read one logical record, including the published transaction overlay."""
    root = Path(root)
    for attempt in range(2):
        pending = pending_save(root)
        index = pending['index'] if pending else read(root / INDEX, {'notes':[]})
        row = next((r for r in index['notes'] if r['id']==nid), None)
        if row is None: return None
        overlay = next((r for r in pending['records'] if r['metadata']['id']==nid), None) if pending else None
        try:
            record = overlay if overlay is not None else _disk_record(root, row)
            return deepcopy(record) if clone else record
        except (ValueError, FileNotFoundError):
            if attempt: raise
    return None


def records(root, clone=True):
    root = Path(root)
    for attempt in range(2):
        pending = pending_save(root)
        if pending and not pending.get('delta'):
            return deepcopy(pending['records'])
        index = pending['index'] if pending else read(root / INDEX, {'notes':[]})
        overlay = {r['metadata']['id']:r for r in pending['records']} if pending else {}
        try:
            result = [overlay[row['id']] if row['id'] in overlay else _disk_record(root,row) for row in index['notes']]
            return deepcopy(result) if clone else result
        except (ValueError, FileNotFoundError):
            if attempt: raise
    return []


def resolve_value(value, texts):
    if isinstance(value, dict):
        if '$text' in value and set(value) <= {'$text', '$format'}:
            return texts[value['$text'] + (':markdown' if value.get('$format') == 'markdown' else '')]
        return {k: resolve_value(v, texts) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve_value(v, texts) for v in value]
    return value


@timed('assemble')
def project(record, public=False):
    body = deepcopy(record['body'])
    source = record['metadata']
    meta = deepcopy({k:v for k,v in source.items() if not public or k not in ('history','legacy_layout','retired_claim_annotations','claim_annotations','entity_names','conflicts')})
    if public:
        meta['history_count'] = source.get('history_count', 0) + len(source.get('history', []))
        meta['conflicts'] = [{'reason':x.get('reason', '待核对的知识冲突')} for x in source.get('conflicts', [])]
    texts = {n['id']: n.get('value', n.get('title', '')) for n in [*body['nodes'], *body.get('supporting_nodes', [])]}
    texts.update({n['id']+':markdown':document.render_node(n).rstrip('\r\n') for n in [*body['nodes'], *body.get('supporting_nodes', [])]})
    semantics = resolve_value(body.get('semantics', {}), texts)
    claims = []
    annotations = [{k:v for k,v in c.items() if k != 'evidence'} for c in source.get('claim_annotations', [])] if public else meta.pop('claim_annotations', [])
    for c in deepcopy(annotations):
        ref = c['text_ref']
        formatted = c.pop('text_format',None)=='markdown'
        claims.append({**c, 'text': texts[ref+(':markdown' if formatted else '')]})
    meta['seasons'] = membership(meta)
    meta.pop('body_sha256', None)
    meta.pop('claims', None)
    result = {**meta, 'schema_version': 6, 'document': body, 'claims': claims, 'meta': semantics,
            'lineup_adaptations': deepcopy(body.get('adaptations', [])), 'topic': body.get('topic', ''),
            'aliases': meta.get('aliases', []), 'entities': meta.get('entities', []), 'core': semantics.get('core_heroes', []),
            'related': meta.get('related', []), 'history': meta.get('history', []), 'conflicts': meta.get('conflicts', []),
            'manual_sections': meta.get('manual_sections', [])}
    if meta['type'] != 'lineup':result.pop('meta', None)
    return result


def notes(root, public=False):
    return [project(r, public=public) for r in records(root, clone=False)]


def resolve_note(root, nid, player=None):
    root = Path(root)
    index = read(root / INDEX, {})
    aliases = index.get('aliases', {})
    mapped = aliases.get(nid + ('|' + player if player else '')) or aliases.get(nid)
    key = mapped or nid
    record = load_record(root, key, clone=False)
    return project(record, public=True) if record else None


def from_legacy(note, markdown):
    body = document.parse(markdown)
    metadata = {k: deepcopy(v) for k, v in note.items() if k not in ('claims', 'meta', 'reading_layout', 'revision', 'document', 'core', 'lineup_adaptations', 'topic')}
    if note.get('reading_layout'):metadata['legacy_layout'] = deepcopy(note['reading_layout'])
    if note.get('lineup_adaptations'):body['adaptations'] = deepcopy(note['lineup_adaptations'])
    if note.get('topic'):body['topic'] = note['topic']
    body['supporting_nodes'] = []
    metadata['claim_annotations'] = []
    texts = {}
    for node in body['nodes']:
        if node['type'] == 'entry':
            texts.setdefault(node['value'], node['id'])
    for number, claim in enumerate(note.get('claims', [])):
        text = claim['text']
        ref = texts.get(text)
        if ref is None:
            ref = 'support-' + str(claim.get('id') or number)
            body['supporting_nodes'].append({'id': ref, 'type': 'entry', 'key': '正文', 'show_key': False, 'value': text, 'separator': ''})
            texts[text] = ref
        metadata['claim_annotations'].append({**{k: deepcopy(v) for k, v in claim.items() if k != 'text'}, 'text_ref': ref})

    def intern(value):
        if isinstance(value, str) and value in texts:
            return {'$text': texts[value]}
        if isinstance(value, dict):
            return {k: intern(v) for k, v in value.items()}
        if isinstance(value, list):
            return [intern(v) for v in value]
        return deepcopy(value)
    semantic = deepcopy(note.get('meta', {}))
    if note['type'] == 'lineup':
        from workspace import default_meta
        semantic = {**default_meta(note), **semantic}
    for field in ('player_branches', 'common_claim_refs'):
        semantic.pop(field, None)
    if note['type'] == 'lineup':
        semantic['players'] = [note['player_id']]
    body['semantics'] = intern(semantic)
    return {'body': body, 'metadata': metadata}


def structure_labels(record):
    """Expose legacy plain labels/list rows without changing text or evidence."""
    body, meta = record['body'], record['metadata']
    before = document.markdown(body)
    result = []
    redirects = {}
    for old in body['nodes']:
        if old['type'] != 'entry' or old['show_key']:
            result.append(old);continue
        parsed = document.parse(old['value'])['nodes']
        if not parsed or not all(n['type']=='entry' for n in parsed) or not any(n['show_key'] for n in parsed):
            result.append(old);continue
        parsed[-1]['separator'] = old.get('separator','')
        for i,n in enumerate(parsed):n['id'] = old['id'] if i==0 else old['id']+'-part-'+str(i)
        annotations = [c for c in meta.get('claim_annotations',[]) if c['text_ref']==old['id']]
        if len(parsed)==1:
            redirects[old['id']]={'$text':old['id'],'$format':'markdown'}
            for c in annotations:c['text_format']='markdown'
        else:
            source=deepcopy(old);source['id']=old['id']+'-source';source['separator']=''
            body.setdefault('supporting_nodes',[]).append(source)
            redirects[old['id']]={'$text':source['id']}
            for c in annotations:c['text_ref']=source['id']
        if any(c.get('origin')=='manual' for c in annotations) or meta.get('node_annotations',{}).get(old['id'],{}).get('origin')=='manual':
            for n in parsed:meta.setdefault('node_annotations',{})[n['id']]={'origin':'manual'}
        result.extend(parsed)
    def redirect(value):
        if isinstance(value,dict):
            if set(value)=={'$text'} and value['$text'] in redirects:return redirects[value['$text']]
            return {k:redirect(v) for k,v in value.items()}
        if isinstance(value,list):return [redirect(v) for v in value]
        return value
    body['nodes']=result
    if redirects:body['semantics']=redirect(body.get('semantics',{}))
    if document.markdown(body)!=before:raise ValueError('条目细化改变了原文格式')
    return record


def validate_semantics(root, record, *, previous=None, require_claim_refs=False, removed_note_ids=()):
    if record['metadata']['type'] != 'lineup':
        return
    from workspace import validate_meta

    fields = {'required_factions', 'players', 'core_heroes', 'compositions', 'ban_conditions',
              'matchups', 'operation_routes', 'late_variants', 'overview', 'major_variants', 'assessment'}

    def selected(view):
        return {key: value for key, value in view['meta'].items() if key in fields}

    try:
        current = project(record, public=True)
        seasons = membership(record['metadata'])
        if previous is None or previous['metadata']['type'] != 'lineup':
            validate_meta(root, selected(current), seasons=seasons,
                          claims=current['claims'] if require_claim_refs else None)
        else:
            prior = project(previous, public=True)
            validate_meta(root, selected(current), seasons=seasons, claims=current['claims'],
                          previous=selected(prior), previous_seasons=membership(previous['metadata']),
                          previous_claims=prior['claims'], removed_note_ids=removed_note_ids)
    except (TypeError, AttributeError, KeyError) as exc:
        raise ValueError('阵容结构格式无效，请检查阶段成员与运营条件') from exc


def entry_claims(record, node_id):
    return [claim for claim in record['metadata'].get('claim_annotations', [])
            if claim['text_ref']==node_id]


def validate_entry_evidence(root, evidence, *, allow_missing=False):
    import math

    if not isinstance(evidence, dict):
        raise ValueError('无效的证据')
    source = evidence.get('source')
    if evidence.get('type') == 'document':
        if (set(evidence) != {'type', 'source', 'paragraph_start', 'paragraph_end'}
                or not isinstance(source, str) or not re.fullmatch(r'doc-[0-9a-f]{64}', source)):
            raise ValueError('无效的文档证据')
    else:
        start, end = evidence.get('start'), evidence.get('end')
        frame = evidence.get('frame', '')
        if (set(evidence) - {'type', 'source', 'start', 'end', 'frame'}
                or evidence.get('type', 'video') != 'video'
                or not isinstance(source, str) or not re.fullmatch(r'BV[A-Za-z0-9]{10}:p[1-9]\d*', source)
                or not all(type(t) in (int, float) and 0 <= t <= 86400 and math.isfinite(t) for t in (start, end))
                or end < start or not isinstance(frame, str)
                or (frame and not re.fullmatch(r'frames/[\w.-]+\.(?:jpg|jpeg|png|webp)', frame))):
            raise ValueError('无效的视频证据定位')
    check_evidence(root, evidence, check_duration=True, allow_missing=allow_missing)


def prepare_entry_evidence(root, record, node_id, changes, *, inserting=False, allow_missing=False):

    claims = entry_claims(record, node_id)
    allowed = {claim['id'] for claim in claims}
    claim_id = node_id+'-claim'
    existing_entry = any(n['id']==node_id and n['type']=='entry' for n in record['body']['nodes'])
    if inserting or (not claims and existing_entry):
        if ((inserting and any(node['id']==node_id for key in ('nodes','supporting_nodes')
                              for node in record['body'].get(key,[])))
                or any(claim['id']==claim_id for key in ('claim_annotations','retired_claim_annotations')
                       for claim in record['metadata'].get(key,[]))):
            raise ValueError('新增条目或结论的 ID 已存在')
        allowed={claim_id}
    seen = set()
    if not isinstance(changes, list) or not changes:
        raise ValueError('请提供条目的证据变更')
    for change in changes:
        if (not isinstance(change, dict) or set(change) != {'claim_id', 'evidence', 'inference'}
                or not isinstance(change['claim_id'], str)
                or change['claim_id'] not in allowed or change['claim_id'] in seen
                or type(change['inference']) is not bool
                or not isinstance(change['evidence'], list) or not change['evidence']):
            raise ValueError('证据必须关联本条目的已有结论')
        seen.add(change['claim_id'])
        for evidence in change['evidence']:
            validate_entry_evidence(root, evidence, allow_missing=allow_missing)
    if any(claim.get('evidence') and claim['id'] not in seen for claim in claims):
        raise ValueError('请一并提交本条目仍适用的结论证据')
    return deepcopy(changes), deepcopy(claims)


def entry_evidence_batches(value):
    if not value:
        return []
    return [value] if isinstance(value[0], str) else value


def reader_index(root):
    return read(Path(root) / INDEX, {'notes': []})['notes']


def _note_identities(kind, title, player, seasons):
    for season in seasons:
        yield (season, kind, 'title', title)
        if kind == 'player':
            yield (season, kind, 'player_id', player)


def _identity_conflicts(rows, kind, title, player, seasons, *, nid=None):
    identities = set(_note_identities(kind, title, player, seasons))
    return any(row['id'] != nid and not identities.isdisjoint(
        _note_identities(row['type'], row['title'], row.get('player_id'), membership(row))) for row in rows)


def validate_identity_changes(before, after):
    def members(rows):
        result = {}
        for row in rows:
            for key in _note_identities(row['type'], row['title'], row.get('player_id'), membership(row)):
                result.setdefault(key, set()).add(row['id'])
        return result

    previous = members(before)
    for key, ids in members(after).items():
        if len(ids) > 1 and not ids.issubset(previous.get(key, set())):
            raise ValueError(f'{key[0]} 已有同名笔记或同一棋手的笔记：' + '、'.join(sorted(ids)))


def _path_candidates(kind, stem, season, fingerprint):
    import wxq

    base = f'knowledge/{wxq.FOLDERS[kind]}/{stem}'
    return f'{base}.json', f'{base}-{season}-{fingerprint[:8]}.json'


def _rename_path(root, meta, title, seasons, rows):
    from workspace import Conflict, filename

    stem = filename(title, require_chinese=False)
    fingerprint = digest([meta['id'], title, seasons])
    base, alternate = _path_candidates(meta['type'], stem, seasons[0], fingerprint)
    folder = Path(base).parent
    indexed = {Path(name).name for row in rows for name in (row['path'], meta_path(row['path']))
               if Path(name).parent == folder}
    current = meta['path']
    self_names = {Path(name).name for name in (current, meta_path(current))}
    directory = Path(root) / folder
    files = list(directory.iterdir())
    for path in (base, alternate):
        pair = [Path(name).name for name in (path, meta_path(path))]
        names = {name.casefold() for name in pair}
        matching_files = [file for file in files if file.name.casefold() in names]
        if any(file.name not in indexed or file.is_symlink() or not file.is_file() for file in matching_files):
            raise Conflict('目标笔记文件或附件已被占用，请更换名称')
        if any((directory / name).exists() and not any(file.name.casefold() == name.casefold()
               for file in matching_files) for name in pair):
            raise Conflict('目标笔记文件或附件已被占用，请更换名称')
        # Git on case-insensitive filesystems otherwise stages the old spelling.
        occupied = {name.casefold() for name in indexed - (self_names if path == current else set())}
        if names.isdisjoint(occupied):
            return path
    raise Conflict('目标笔记文件或附件已被占用，请更换名称')


def prepare_edit_document(record, payload):
    """Apply the title to the same heading before validating the complete edit."""
    body = record['body']
    old_title = record['metadata']['title']
    incoming = document.clean_labels(payload.get('document', body))
    document.validate(incoming)
    title = payload.get('title', old_title)
    if 'title' in payload:
        if not isinstance(title, str):
            raise ValueError('笔记标题须为非空的单行文字')
        title = title.strip()
        if not title or '\r' in title or '\n' in title:
            raise ValueError('笔记标题须为非空的单行文字')
    if title != old_title:
        old_heading = next(n for n in body['nodes'] if n['type'] == 'heading' and n['level'] == 1)
        headings = [n for n in incoming['nodes'] if n['type'] == 'heading' and n['level'] == 1]
        if len(headings) != 1 or headings[0]['id'] != old_heading['id']:
            raise ValueError('改名时须保留正文的一级标题节点')
        headings[0]['title'] = title
    return incoming, title


def edit(root, nid, payload, *, _review=None, _entry_evidence=None, public=False, _locked=False,
         _prepare=False, _allow_missing_sources=False):
    from contextlib import nullcontext
    from workspace import Conflict, store_lock
    with nullcontext() if _locked else store_lock(root, wait=True):
        recover(root)
        before = load_record(root, nid, clone=False)
        record = editable_record(before) if before is not None else None
        if record is None:
            raise KeyError('笔记不存在')
        meta, body = record['metadata'], record['body']
        if payload.get('revision') != meta['revision']:
            raise Conflict('笔记已更新，请重新载入后合并草稿')
        if set(payload) - {'revision', 'document', 'aliases', 'title', 'restore_version', 'seasons', 'modes'}:
            raise ValueError('请通过结构化JSON正文编辑知识')
        if 'modes' in payload:
            validate_modes(payload['modes'], meta['type'])
        incoming, title = prepare_edit_document(before, payload)
        # Supporting evidence and structured semantics are maintained by the
        # canonical document, not accepted as accidental editor omissions.
        for key in ('supporting_nodes', 'semantics'):
            incoming.setdefault(key, deepcopy(body.get(key, [] if key == 'supporting_nodes' else {})))
        title_changed = title != meta['title']
        seasons = normalize_seasons(payload.get('seasons', membership(meta)))
        if title_changed or seasons != membership(meta):
            rows = reader_index(root)
            if _identity_conflicts(rows, meta['type'], title, meta.get('player_id'), seasons, nid=nid):
                raise Conflict('该赛季已有同名笔记或同一棋手的笔记，请调整名称或适用赛季')
        if title_changed:
            meta['path'] = _rename_path(root, meta, title, seasons, rows)
            meta['title'] = title
        if _review:
            from note_review import authorize
            allowed = authorize(root, before, _review)
            old_visible = {n['id']: n for n in body['nodes']}
            new_visible = {n['id']: n for n in incoming['nodes']}
            if list(old_visible) != list(new_visible):
                raise ValueError('措辞修改不能新增、删除或重排节点')
            for node_id, node in new_visible.items():
                old_node = old_visible[node_id]
                if old_node == node:
                    continue
                if node_id not in allowed or any(old_node.get(k) != node.get(k) for k in set(old_node) | set(node) if k not in ('key', 'value', 'title')):
                    raise ValueError('措辞修改超出批注授权范围')
            for key in set(body) | set(incoming):
                if key != 'nodes' and body.get(key, [] if key == 'supporting_nodes' else {} if key == 'semantics' else None) != incoming.get(key):
                    raise ValueError('措辞修改不能修改结构化知识或支撑节点')
        evidence_batches=entry_evidence_batches(_entry_evidence)
        evidence_node_ids={row[0] for row in evidence_batches}
        old_nodes = {n['id']: n for n in [*body['nodes'], *body.get('supporting_nodes', [])]}
        new_nodes = {n['id']: n for n in [*incoming['nodes'], *incoming.get('supporting_nodes', [])]}
        # Same nodes and heading positions mean the paragraphs only changed
        # order within their sections. Their existing display bindings stand.
        reordered_entries = old_nodes == new_nodes and (
            [(i, n['id']) for i, n in enumerate(body['nodes']) if n['type'] == 'heading']
            == [(i, n['id']) for i, n in enumerate(incoming['nodes']) if n['type'] == 'heading'])
        if incoming != body and (evidence_batches or not reordered_entries):
            # Keep display identity across text edits without rewriting evidence.
            display_refs = document.claim_display_refs(body, project(record, public=True)['claims'])
            for annotation in meta.get('claim_annotations', []):
                if annotation['id'] in display_refs and (
                        not evidence_batches or annotation['text_ref'] in evidence_node_ids):
                    annotation['display_ref'] = display_refs[annotation['id']]
        deleted = old_nodes.keys() - new_nodes.keys()
        if deleted:
            active = []
            removed_claim_ids = set()
            for annotation in meta.get('claim_annotations', []):
                if annotation['text_ref'] in deleted:
                    if annotation.get('id'):removed_claim_ids.add(annotation['id'])
                    meta.setdefault('retired_claim_annotations', []).append({**annotation, 'history_index':meta.get('history_count', 0) + len(meta.get('history', []))})
                else:active.append(annotation)
            meta['claim_annotations'] = active
            def detach(value):
                if isinstance(value,dict):
                    if value.get('$text') in deleted:return ''
                    return {k:detach(v) for k,v in value.items()}
                if isinstance(value,list):return [detach(v) for v in value if not isinstance(v,str) or v not in removed_claim_ids]
                return value
            incoming['semantics'] = detach(incoming.get('semantics',{}))
        for node_id in old_nodes.keys() | new_nodes.keys():
            if old_nodes.get(node_id) != new_nodes.get(node_id):
                meta.setdefault('node_annotations', {})[node_id] = {'origin': 'manual'}
                for annotation in meta.get('claim_annotations', []):
                    if annotation['text_ref'] == node_id:
                        annotation.update(origin='manual', evidence=[], inference=False)
        if incoming.get('semantics') != body.get('semantics'):
            meta['manual_semantics'] = True
        current_section = '知识内容'
        for n in incoming['nodes']:
            if n['type'] == 'heading':
                if n['level'] == 2:
                    current_section = n['title']
                continue
            if old_nodes.get(n['id']) != n:
                meta.setdefault('node_annotations', {})[n['id']] = {'origin': 'manual', 'section': current_section}
                for annotation in meta.get('claim_annotations', []):
                    if annotation['text_ref'] == n['id']:
                        annotation.update(origin='manual', evidence=[], inference=False)
        for node_id, base_claims, changes in evidence_batches:
            if entry_claims(before, node_id) != base_claims:
                raise Conflict('正式证据已变化，请重新提交提案')
            inserting=not base_claims and node_id not in old_nodes
            prepare_entry_evidence(root, before, node_id, changes, inserting=inserting,
                                   allow_missing=_allow_missing_sources)
            if not base_claims:
                if node_id not in new_nodes or new_nodes[node_id]['type']!='entry':
                    raise ValueError('新增结论必须关联正文条目')
                section = '知识内容'
                for node in incoming['nodes']:
                    if node['id']==node_id:
                        break
                    if node['type']=='heading' and node['level']==2:
                        section=node['title']
                meta.setdefault('claim_annotations',[]).append({
                    'id':node_id+'-claim','text_ref':node_id,'kind':'conditional_strategy',
                    'origin':'manual','section':section})
            by_id = {claim['id']: claim for claim in entry_claims(record, node_id)}
            for change in changes:
                by_id[change['claim_id']].update(evidence=deepcopy(change['evidence']),
                                                 inference=change['inference'])
        modes_changed = 'modes' in payload and payload['modes'] != meta.get('modes')
        if title_changed or seasons != membership(meta) or modes_changed or incoming != body or _entry_evidence or payload.get('aliases', meta.get('aliases', [])) != meta.get('aliases', []):
            import wxq
            meta.setdefault('history', []).append({'at': wxq.now(), 'origin': 'manual', 'previous': snapshot(before)})
            meta['seasons'] = seasons
            meta['aliases'] = payload.get('aliases', meta.get('aliases', []))
            if modes_changed:
                meta['modes'] = deepcopy(payload['modes'])
            record['body'] = incoming
        if payload.get('restore_version'):
            from note_review import restore_evidence
            restore_evidence(root, nid, payload['restore_version'], before, record)
        if record['body'] != before['body']:
            meta['review_receipts'] = deepcopy(_review or [])
        validate_semantics(root, record, previous=before)
        if _prepare:
            if not _locked:
                raise ValueError('准备批量写入前必须持有知识写入锁')
            return record
        saved = save(root, [record], origin='review' if _review else 'history_merge' if payload.get('restore_version') else 'manual', review_refs=_review, partial=True)
        return project(saved[0] if saved else record, public=public)


def unpack_note(document):
    if not isinstance(document, dict):
        raise ValueError('请选择知识笔记 JSON 对象')
    if 'notes' in document:
        notes = document['notes']
        if not isinstance(notes, list) or len(notes) != 1 or not isinstance(notes[0], dict) or 'body' not in notes[0]:
            raise ValueError('上传包必须只含一篇知识笔记')
        document = notes[0]
    if 'body' not in document:
        return document, {}
    metadata = document.get('metadata', {})
    if not isinstance(metadata, dict):
        raise ValueError('笔记附件必须为对象')
    return document['body'], metadata


def _remap_imported_claims(body, replacements):
    """Keep body relationships aligned with the regenerated annotation IDs."""
    texts = {}

    def mapped(value):
        if isinstance(value, dict) and '$text' in value and set(value) <= {'$text', '$format'}:
            if not texts:
                for node in [*body['nodes'], *body.get('supporting_nodes', [])]:
                    texts[node['id']] = node.get('value', node.get('title', ''))
                    texts[node['id'] + ':markdown'] = document.render_node(node).rstrip('\r\n')
            resolved = resolve_value(value, texts)
            return replacements.get(resolved, value) if isinstance(resolved, str) else value
        return replacements.get(value, value) if isinstance(value, str) else value

    def remap(values):
        return [mapped(value) for value in values] if isinstance(values, list) else values

    def visit(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key in ('claim_refs', 'condition_refs', 'baseline_refs', 'common_claim_refs'):
                    value[key] = remap(child)
                elif key == 'phases' and isinstance(child, dict):
                    for stage, references in child.items():
                        child[stage] = remap(references)
                else:
                    visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(body.get('semantics', {}))


def _import_new_note(root, stored_metadata, uploaded, *, allow_missing_sources=False):
    import wxq

    body, metadata = unpack_note(uploaded)
    document.validate(body)
    if (not isinstance(body.get('supporting_nodes', []), list)
            or not isinstance(body.get('semantics', {}), dict)
            or not isinstance(body.get('leading', ''), str)):
        raise ValueError('正文的支撑节点、语义或前导文本格式无效')
    body = deepcopy(body)
    headings = [node for node in body['nodes'] if node['type'] == 'heading' and node['level'] == 1]
    if len(headings) != 1:
        raise ValueError('正文必须包含唯一的一级标题')
    headings[0]['title'] = stored_metadata['title']
    if stored_metadata['type'] == 'lineup':
        body.setdefault('semantics', {}).setdefault('players', [stored_metadata['player_id']])

    claims = metadata.get('claim_annotations', [])
    if not isinstance(claims, list):
        raise ValueError('结论证据格式无效')
    record = {'body': body, 'metadata': stored_metadata}
    check_record(record)
    valid_refs = {node['id'] for node in [*body['nodes'], *body.get('supporting_nodes', [])] if node['type'] == 'entry'}
    visible_refs = {node['id'] for node in body['nodes'] if node['type'] == 'entry'}
    seen = set()
    annotations = []
    replacements = {}
    for claim in claims:
        if not isinstance(claim, dict):
            raise ValueError('结论证据格式无效')
        identity, ref, kind = (claim.get(key) for key in ('id', 'text_ref', 'kind'))
        if (not isinstance(identity, str) or not identity or identity in seen
                or not isinstance(ref, str) or ref not in valid_refs
                or not isinstance(kind, str) or kind not in wxq.KNOWLEDGE_KINDS
                or type(claim.get('inference', False)) is not bool
                or not isinstance(claim.get('evidence', []), list)):
            raise ValueError('结论证据的身份、节点或类别无效')
        seen.add(identity)
        annotation = {key: claim[key] for key in ('text_ref', 'kind', 'inference', 'evidence',
                      'section', 'condition', 'version', 'text_format', 'display_ref') if key in claim}
        if any(not isinstance(annotation[key], str) for key in ('section', 'condition', 'text_format', 'display_ref') if key in annotation) or (
                annotation.get('version') is not None and not isinstance(annotation['version'], str)):
            raise ValueError('结论附加字段格式无效')
        if 'display_ref' in annotation and annotation['display_ref'] not in visible_refs:
            raise ValueError('证据显示节点不存在')
        for evidence in annotation.get('evidence', []):
            validate_entry_evidence(root, evidence, allow_missing=allow_missing_sources)
        if annotation.get('evidence'):
            replacements[identity] = 'claim-' + digest([stored_metadata['id'], identity])[:24]
            annotations.append({**annotation, 'id': identity})
    if annotations:
        stored_metadata['claim_annotations'] = annotations
    validate_semantics(root, record, require_claim_refs=True)
    if annotations:
        if stored_metadata['type'] == 'lineup':
            _remap_imported_claims(body, replacements)
        for annotation in annotations:
            annotation['id'] = replacements[annotation['id']]
    return record


def create(root, payload):
    import wxq
    from workspace import filename, store_lock, Conflict
    from player_identity import catalog
    kind = payload.get('type')
    if kind not in wxq.FOLDERS:
        raise ValueError('笔记类型无效')
    player = payload.get('player_id')
    players = catalog(root)
    if kind in ('player', 'lineup') and player not in players:
        raise ValueError('请选择有效棋手')
    title = str(payload.get('title', '')).strip()
    if kind == 'player':
        title = players[player]['name']
    elif kind == 'lineup':
        suffix = '-' + players[player]['name']
        title = title if title.endswith(suffix) else title + suffix
    filename(title)
    request = payload.get('request_id', '')
    if not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', request):
        raise ValueError('新建请求标识无效')
    if ('document' in payload and len(json.dumps(payload['document'], ensure_ascii=False,
            separators=(',', ':')).encode('utf-8')) > NOTE_IMPORT_MAX_BYTES):
        raise ValueError('JSON 文件超过 2 MB')
    with store_lock(root, wait=True):
        recover(root)
        items = records(root)
        seasons = normalize_seasons(payload.get('seasons', ['S1']))
        creation = {k: payload.get(k) for k in ('type', 'title', 'aliases', 'player_id')}
        if seasons != ['S1']:
            creation['seasons'] = seasons
        if 'document' in payload:
            creation['document'] = payload['document']
        uploaded_metadata = unpack_note(payload['document'])[1] if 'document' in payload else {}
        if 'modes' in payload or 'modes' in uploaded_metadata:
            modes = payload['modes'] if 'modes' in payload else uploaded_metadata['modes']
            validate_modes(modes, kind)
            creation['modes'] = modes
        fingerprint = digest(creation)
        old = next((r for r in items if r['metadata'].get('creation', {}).get('request_id') == request), None)
        if old:
            if old['metadata']['creation']['payload_hash'] != fingerprint:
                raise Conflict('请求标识已用于不同内容')
            return project(old)
        rows = [r['metadata'] for r in items]
        if _identity_conflicts(rows, kind, title, player, seasons):
            raise Conflict('该赛季已有同名笔记，请打开已有笔记')
        path, alternate = _path_candidates(kind, filename(title), seasons[0], fingerprint)
        if path.casefold() in {r['path'].casefold() for r in rows}:
            path = alternate
        metadata = {'id': 'note-' + hashlib.sha256(request.encode()).hexdigest()[:24], 'type': kind, 'title': title,
                    'path': path, 'seasons': seasons, 'aliases': payload.get('aliases', []),
                    'player_id': player, 'creation': {'request_id': request, 'payload_hash': fingerprint}}
        if 'modes' in creation:
            metadata['modes'] = creation['modes']
        if 'document' in payload:
            if not isinstance(metadata['aliases'], list) or any(not isinstance(value, str) for value in metadata['aliases']):
                raise ValueError('别名须为文字列表')
            item = _import_new_note(root, metadata, payload['document'], allow_missing_sources=True)
        else:
            item = from_legacy({**metadata, 'meta': {'players': [player]} if kind == 'lineup' else {}}, '# ' + title + '\n')
        items.append(item)
        save(root, items)
        return next(n for n in notes(root) if n['id'] == metadata['id'])


def validate(root):
    errors = []
    try:
        items = records(root)
        for record in items:
            check_record(record)
            project(record)
    except (ValueError, KeyError, TypeError, OSError) as exc:
        errors.append(str(exc)); items = []
    for p in (Path(root) / 'knowledge').rglob('*'):
        if p.is_file() and p.suffix != '.json':
            errors.append('知识库含非JSON文件：' + str(p))
    return {'schema_version': 6, 'notes': len(items), 'errors': errors}


def persist_views(root, views):
    previous = {r['metadata']['id']: r for r in records(root)}
    items = []
    for view in views:
        if 'document' not in view:
            raise ValueError('旧结论提交不能写入JSON知识库；请使用版本6正文契约')
        old = previous.get(view['id'])
        if old and view.get('claims', []) != project(old)['claims']:
            raise ValueError('不能通过旧claims接口修改正文；请编辑结构化JSON')
        meta = deepcopy(old['metadata'] if old else {})
        for k, v in view.items():
            if k not in ('document', 'claims', 'meta', 'schema_version', 'revision', 'reading_layout'):
                meta[k] = deepcopy(v)
        items.append({'body': deepcopy(view['document']), 'metadata': meta})
    save(root, items)


def _bound_evidence_key(claim, nodes, evidence):
    from tactics import claim_id
    ref = claim['text_ref']
    node = nodes[ref]
    content = (node['key'], node['value']) if node['type'] == 'entry' else (node['title'],)
    return claim_id(claim), ref, content, digest(evidence)


def commit(root, incoming, *, retire=None):
    """Optional explicit retire map: source ID -> {revision, target}."""
    import wxq
    from workspace import store_lock, Conflict
    with store_lock(root, wait=True):
        recover(root)
        current = {r['metadata']['id']: r for r in records(root)}
        retire = retire or {}
        aliases = deepcopy(read(Path(root)/INDEX, {}).get('aliases', {}))
        incoming_ids = {item.get('metadata', {}).get('id') for item in incoming}
        retiring_ids = []
        consolidation_targets = set()
        if retire:
            from knowledge_conflicts import is_blocked
            for nid in set(retire) | incoming_ids:
                if is_blocked(root, nid):raise Conflict('笔记有待裁决的同步冲突：'+nid)
            for nid, spec in retire.items():
                target_id = spec['target']
                if nid in incoming_ids or target_id in retire or target_id not in current or target_id not in incoming_ids:
                    raise ValueError('合并目标必须在同批提交中，且不能同时退役')
                consolidation_targets.add(target_id)
                if nid not in current:
                    if aliases.get(nid) == target_id:continue
                    raise ValueError('待合并笔记不存在：'+nid)
                if spec.get('revision') != current[nid]['metadata']['revision']:
                    raise Conflict('待合并笔记已更新，请重新读取：'+nid)
                retiring_ids.append(nid)
        changed = []
        batch_refs = []
        for item in incoming:
            if 'body' not in item or 'metadata' not in item:
                raise ValueError('版本6提交须包含body和metadata；旧schema只能显式迁移')
            record = deepcopy(item)
            record['body'] = document.clean_labels(record['body'])
            check_record(record)
            meta = record['metadata'];nid = meta['id'];previous = current.get(nid)
            if previous:
                if meta.get('revision') != previous['metadata']['revision']:
                    raise Conflict('知识已更新，请读取最新正文与附件后合并')
                if meta.get('player_id') != previous['metadata'].get('player_id'):
                    raise ValueError('既有笔记不能改绑棋手')
                if 'modes' in previous['metadata']:
                    meta.setdefault('modes', deepcopy(previous['metadata']['modes']))
                protected = manual_nodes(previous)
                refs = record.pop('review_refs', [])
                from note_review import authorize
                allowed = authorize(root, previous, refs) if refs else set()
                batch_refs.extend(refs)
                old_nodes = {n['id']: n for n in [*previous['body']['nodes'], *previous['body'].get('supporting_nodes', [])]}
                new_nodes = {n['id']: n for n in [*record['body']['nodes'], *record['body'].get('supporting_nodes', [])]}
                protected_semantics = previous['metadata'].get('manual_semantics') or previous['metadata'].get('manual_meta')
                if any(new_nodes.get(node_id) != old_nodes.get(node_id) for node_id in protected - allowed) or (protected_semantics and previous['body'].get('semantics') != record['body'].get('semantics')):
                    if retire:raise Conflict('合并不能覆盖人工保护的正文：'+nid)
                    previous['metadata'].setdefault('conflicts', []).append({'at': wxq.now(), 'incoming': snapshot(record), 'reason': '人工正文受到保护'})
                    changed.append(meta['id']);continue
                meta['review_receipts'] = refs
                for k in ('history', 'history_head', 'history_count', 'node_annotations', 'retired_claim_annotations', 'manual_sections', 'manual_semantics', 'conflicts', 'creation'):
                    if k in previous['metadata']:meta[k] = deepcopy(previous['metadata'][k])
                if record['body'] != previous['body']:
                    history=meta.setdefault('history',[])
                    history.append({'at':wxq.now(),'origin':'import','body':deepcopy(previous['body']),
                                    'claim_annotations':deepcopy(previous['metadata'].get('claim_annotations',[]))})
                    current_claim_ids={c.get('id') for c in meta.get('claim_annotations',[])}
                    retired=meta.setdefault('retired_claim_annotations',[])
                    known_retired={c.get('id') for c in retired}
                    retired.extend({**deepcopy(c),'history_index':meta.get('history_count',0)+len(history)-1} for c in previous['metadata'].get('claim_annotations',[])
                                   if c.get('id') not in current_claim_ids and c.get('id') not in known_retired)
            projected = project(record)
            baseline = previous if nid in consolidation_targets else None
            validate_semantics(root, record, previous=baseline)
            old_claims = project(previous)['claims'] if previous else []
            old_visible = {n['id']:n for n in previous['body']['nodes']} if previous else {}
            annotated = {c['text_ref'] for c in meta.get('claim_annotations',[]) if c.get('kind') in wxq.KNOWLEDGE_KINDS and c.get('evidence')}
            placeholders = {'暂无已确认的通用策略','暂无已确认结论','未提供','待确认','待补充'}
            for node in record['body']['nodes']:
                if node['type']!='entry':continue
                old_node=old_visible.get(node['id'],{})
                entry_changed=(node.get('key'),node.get('value'))!=(old_node.get('key'),old_node.get('value'))
                if entry_changed and node['value'].strip().rstrip('。') not in placeholders and node['value'].strip() and node['id'] not in annotated:
                    raise ValueError('新增或改义条目必须直接关联来源证据：'+node['key'])
            known = {e['id'] for e in wxq.entities(root)}
            old_meta = baseline['metadata'] if baseline is not None else {}
            for field in ('entities', 'core'):
                unknown = set(meta.get(field, [])) - set(old_meta.get(field, [])) - known
                if unknown:
                    raise ValueError('存在未知实体：' + '、'.join(sorted(map(str, unknown))))
            retained = None
            if baseline:
                retained = Counter(_bound_evidence_key(claim, old_nodes, evidence)
                                   for claim in old_claims for evidence in claim.get('evidence', []))
            for claim in projected['claims']:
                if claim.get('kind') not in wxq.KNOWLEDGE_KINDS:
                    raise ValueError('结论类别无效')
                if claim.get('origin') == 'manual' and claim not in old_claims:
                    raise ValueError('人工知识只能由网页编辑产生，导入不能伪造人工来源')
                if claim.get('origin') != 'manual' and not claim.get('evidence') and claim not in old_claims:
                    raise ValueError('知识结论需要可追溯证据')
                for evidence in claim.get('evidence', []):
                    if retained is not None:
                        key = _bound_evidence_key(claim, new_nodes, evidence)
                        if retained[key]:
                            retained[key] -= 1
                            continue
                    check_evidence(root, evidence)
            current[nid] = record;changed.append(nid)
        for nid, spec in retire.items():
            current.pop(nid, None)
            aliases = {key:spec['target'] if value==nid else value for key,value in aliases.items()}
            aliases[nid] = spec['target']
        save(root, list(current.values()), aliases=aliases, origin='review' if batch_refs else 'import', review_refs=batch_refs, retire_ids=retiring_ids)
        return {'notes': changed, 'schema_version': 6}


def check_evidence(root, evidence, *, check_duration=False, allow_missing=False):
    import wxq
    if evidence.get('type') == 'document':
        from document_sources import validate_evidence
        validate_evidence(root, evidence, allow_missing=allow_missing)
        return
    folder = wxq.source_dir(root, evidence['source'])
    from reference_store import transcript_artifacts
    metadata = folder / 'metadata.json'
    if not allow_missing and (not transcript_artifacts(folder)[0].is_file() or not metadata.is_file()):
        raise ValueError('来源转写或档案不存在：' + evidence['source'])
    if check_duration and metadata.is_file():
        duration = read(metadata, {}).get('duration')
        if type(duration) in (int, float) and duration > 0 and evidence['end'] > duration + 1:
            raise ValueError('证据位置超出视频时长：' + evidence['source'])
    if not allow_missing and evidence.get('frame') and not (folder / evidence['frame']).is_file():
        raise ValueError('引用画面不存在：' + evidence['frame'])


def validate_evidence(root):
    import wxq
    from reference_store import json_cards, validate_cards, transcript_errors
    result = validate(root)
    result['entities'] = {c: len(wxq.read_json(Path(root) / 'entities' / (c + '.json'), [])) for c in wxq.CATEGORIES}
    for note in notes(root):
        for claim in note['claims']:
            if claim.get('kind') not in wxq.KNOWLEDGE_KINDS:
                result['errors'].append('结论类别无效：' + note['id'])
            for evidence in claim.get('evidence', []):
                try:check_evidence(root, evidence)
                except (ValueError, KeyError, OSError) as exc:result['errors'].append(str(exc))
    try:
        cards = json_cards(root);validate_cards(cards);result['cards'] = len(cards)
    except (ValueError, KeyError, OSError) as exc:
        result['errors'].append(str(exc));result['cards'] = 0
    for folder in (Path(root) / 'raw/sources').glob('*'):
        if read(folder / 'state.json', {}).get('stage') == 'complete':
            sid = read(folder / 'metadata.json', {}).get('id')
            if sid:result['errors'].extend(transcript_errors(root, sid))
    return result
