"""Export/verify/prepare an offline website dataset. Never fetch external content."""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/'.codex/skills/wanxiangqi-knowledge/scripts'),str(ROOT/'frontend')]
import json_store as store
import wxq

FOLDER='website-data'
MATCHES='usage-matches.json'
ENTITY_KEYS={'id','name','category','aliases','properties','description','effect','skills','options','faction','tier','awakened','type','official_url','image_url','thumb_url'}
PRIVATE_KEYS={'cookies','cookie','local_path','absolute_path','file_path','transcript_path','raw_path','history','evidence','sources','source_ids','source_path','credential','password'}


def sanitize(value):
    if isinstance(value,dict):return {k:sanitize(v) for k,v in value.items() if k not in PRIVATE_KEYS and not k.endswith('_path')}
    if isinstance(value,list):return [sanitize(v) for v in value]
    if isinstance(value,str) and (re.match(r'^[A-Za-z]:[\\/]',value) or value.startswith(('\\\\','/Users/','/home/','/opt/','/root/'))):return ''
    return value


def public_card_snapshot(value):
    if isinstance(value,list):
        return [public_card_snapshot(item) for item in value]
    if 'card' in value:
        return {'season':value['season'],'card':public_card_snapshot(value['card'])}
    result=sanitize(value)
    if 'id' in value:
        result['sources']=[url for url in value.get('sources') or [] if isinstance(url,str) and
                           re.fullmatch(r'https://(?:[a-z0-9-]+\.)+(?:qq\.com|gtimg\.cn)(?:/[^\s]*)?',url,re.I)]
    return result


def write(path,value):
    store.write_file(path,value)


def export_cards(root, staging):
    """Export only the sanitized official card catalog and immutable image bytes."""
    root=Path(root);staging=Path(staging);staging.mkdir(parents=True,exist_ok=True)
    from reference_store import json_cards
    try:cards=json_cards(root) if (root/'knowledge/cards/index.meta.json').exists() else []
    except (KeyError,ValueError):raise ValueError('卡牌资料无效，请先修复再发布')
    public_cards=[]
    for card in cards:
        public_cards.append({**sanitize({k:deepcopy(card[k]) for k in ('id','name','category','aliases','effect','faction','tier','awakened','keywords','player_skill_groups','skills','skills_source','stats','attributes','retrieved_at','version') if k in card}),
            'sources':[],'skills':sanitize(card.get('skills',[])),'stats':sanitize(card.get('stats',{}))})
    write(staging/'cards.json',public_cards)
    images=store.read(root/'entities/assets/index.json',{})
    manifest={'entities':{},'assets':{}}
    from card_images import image_file
    for eid,kinds in images.get('entities',{}).items():
        for kind in ('thumb','image'):
            if kind not in kinds:continue
            try:source=image_file(root,eid,kind,images)
            except KeyError as exc:raise ValueError('卡牌引用的图片不可用：'+eid) from exc
            digest=hashlib.sha256(source.read_bytes()).hexdigest()
            target=staging/'images'/(digest+'.img');target.parent.mkdir(exist_ok=True)
            shutil.copyfile(source,target)
            manifest['entities'].setdefault(eid,{})[kind]=digest
            manifest['assets'][digest]={'path':f'images/{digest}.img'}
    write(staging/'images.json',manifest)
    return public_cards,manifest


def export(root=ROOT):
    from workspace import store_lock
    import lineup_usage
    root=Path(root).resolve()
    with store_lock(root):
        if (root/store.JOURNAL).exists():raise ValueError('存在未恢复的保存事务，请先执行 website_data.py recover')
        if (root/'raw/templates/pending.json').exists():raise ValueError('存在未恢复的模板事务，请先执行 website_data.py recover')
        import templates_store
        templates=templates_store._load(root)[0]
        templates_store.validate(root,templates['events'],templates['groups'])
        # Stage the whole export; errors never destroy an existing usable package.
        with tempfile.TemporaryDirectory(prefix='website-export-',dir=root) as temporary:
            staging=Path(temporary)
            for category in wxq.CATEGORIES:
                rows=store.read(root/'entities'/(category+'.json'),[])
                write(staging/'entities'/(category+'.json'),[sanitize({k:v for k,v in row.items() if k in ENTITY_KEYS}) for row in rows])
            public_cards,manifest=export_cards(root,staging)
            write(staging/'usage.json',sanitize(lineup_usage.cached_snapshot(root)))
            keys=('id','name','common_name','heroes','variants','links','excluded','sources')
            # Only source identifiers used by the matching join are retained.
            catalog=[]
            for row in lineup_usage.read_catalog(root):
                item={k:deepcopy(row.get(k,[] if k in ('heroes','variants','links','excluded','sources') else '')) for k in keys}
                item['sources']=[{'raw':{'lineupKey':s.get('raw',{}).get('lineupKey')},
                    'heroes':deepcopy(s.get('heroes') or s.get('raw',{}).get('heroes',[]))} for s in item['sources'] if isinstance(s,dict)]
                catalog.append(item)
            write(staging/'catalog.json',catalog)
            seasonal=root/FOLDER/'seasons'
            if seasonal.is_dir():
                shutil.copytree(seasonal,staging/'seasons')
                archived=store.read(seasonal/'S1/shared-images.json',{})
                for digest, entry in archived.get('assets',{}).items():
                    relative=f'images/{digest}.img'
                    if not re.fullmatch(r'[0-9a-f]{64}',digest) or entry.get('path')!=relative:
                        raise ValueError('S1 历史卡图清单路径无效')
                    target=staging/relative
                    if not target.is_file():
                        source=root/FOLDER/relative
                        if not source.is_file() or hashlib.sha256(source.read_bytes()).hexdigest()!=digest:
                            raise ValueError('S1 历史卡图缺失或校验失败')
                        target.parent.mkdir(exist_ok=True)
                        shutil.copyfile(source,target)
            files={p.relative_to(staging).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(staging.rglob('*')) if p.is_file()}
            write(staging/'manifest.json',{'schema_version':1,'files':files})
            destination=root/FOLDER
            destination.mkdir(exist_ok=True)
            # The canonical published assignments are never re-exported over online changes.
            matches=destination/MATCHES
            if not matches.exists():
                personal=store.read(root/'personal/lineup-usage-matches.json',{'schema_version':1,'assignments':{}})
                write(matches,personal)
            old=store.read(destination/'manifest.json',{}).get('files',{})
            for path in old:
                target=(destination/path).resolve()
                if path not in files and target.is_relative_to(destination.resolve()) and target.is_file():target.unlink()
            for path in files:
                target=destination/path;target.parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(staging/path,target)
            shutil.copyfile(staging/'manifest.json',destination/'manifest.json')
    return {'files':len(files),'cards':len(public_cards),'images':len(manifest['assets'])}


def verify_package(root):
    folder=Path(root)/FOLDER
    manifest=store.read(folder/'manifest.json')
    if not isinstance(manifest,dict) or manifest.get('schema_version')!=1 or not isinstance(manifest.get('files'),dict):
        raise ValueError('网站发布包不存在或版本无效，请在本机执行 export')
    for relative,digest in manifest['files'].items():
        path=(folder/relative).resolve()
        if not path.is_relative_to(folder.resolve()) or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            raise ValueError('网站发布包校验失败：'+relative)
    return manifest


def prepare(root=ROOT):
    root=Path(root);manifest=verify_package(root)
    return _prepare_verified(root,manifest)


def _prepare_verified(root,manifest):
    for relative in manifest['files']:
        if relative.startswith('entities/'):
            target=root/relative;target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(root/FOLDER/relative,target)
    snapshot=store.read(root/FOLDER/'usage.json')
    if snapshot is not None:write(root/'raw/lineup-usage/snapshot.json',snapshot)
    return {'prepared':True}


def validate(root=ROOT):
    root=Path(root)
    if (root/store.JOURNAL).exists():raise ValueError('存在未恢复的保存事务，请先执行 website_data.py recover')
    if (root/'raw/templates/pending.json').exists():raise ValueError('存在未恢复的模板事务，请先执行 website_data.py recover')
    verify_package(root)
    return _validate_records(root)


def publication_entities(root):
    categories=[{**row,'category':category} for category in wxq.CATEGORIES
                for row in store.read(root/FOLDER/'entities'/(category+'.json'),[])]
    entities={row['id']:row for row in categories}
    entities.update({row['id']:row for row in store.read(root/FOLDER/'cards.json',[])})
    return categories,entities


def _publication_changes(root, ref, records, templates, metadata, entities):
    import knowledge_git
    import templates_store, templates_sync
    # Only immutable commit IDs supplied by the publication worker are baselines.
    if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}',ref):raise ValueError('发布校验需要完整 Git 提交标识')
    index = knowledge_git._blob(root,ref,store.INDEX) or {'notes':[]}
    previous_notes = {row['id']:row for row in index['notes']}
    store.validate_identity_changes(index['notes'], (record['metadata'] for record in records))
    removed = previous_notes.keys() - {record['metadata']['id'] for record in records}
    paths = ('knowledge','templates')
    tracked = knowledge_git._git(root,'diff','--no-renames','--name-only','-z',ref,'--',*paths).stdout
    untracked = knowledge_git._git(root,'ls-files','--others','--exclude-standard','-z','--',*paths).stdout
    changed = set((tracked+untracked).split('\0'))
    for record in records:
        meta = record['metadata']
        if meta['type']!='lineup':continue
        row = previous_notes.get(meta['id'])
        path = meta['path']
        if row is None:
            store.validate_semantics(root,record,require_claim_refs=True)
            continue
        if row['path'] != path or path in changed or store.meta_path(path) in changed:
            previous = {'body':knowledge_git._blob(root,ref,row['path']),
                        'metadata':knowledge_git._blob(root,ref,store.meta_path(row['path']))}
        elif removed and any(m.get('target') in removed for m in store.project(record,public=True)['meta'].get('matchups',[])):
            previous = record
        else:continue
        store.validate_semantics(root,record,previous=previous,require_claim_refs=True,removed_note_ids=removed)

    def library_path(path):
        return (path in (templates_store.META,templates_store.STATE) or
                path.startswith(('templates/events/','templates/groups/')))
    before, before_meta = templates, metadata
    if any(library_path(path) for path in changed):
        tree = {path:(knowledge_git._blob(root,ref,path) if path in changed else store.read(root/path))
                for path in templates_sync.known_paths(root,ref) if library_path(path)}
        before,before_meta = templates_sync._public_at(tree)
    templates_store.validate_changes(root,before,templates,entities=entities,metadata=before_meta,previous_notes=previous_notes)


def _validate_records(root, *, baselines=()):
    # Validation is read-only: private history never needs to be copied or
    # rendered. Keep the same structural/reference checks as store.validate.
    records=store.records(root,clone=False)
    import knowledge_history,knowledge_conflicts
    for path in (root/'knowledge-history').rglob('*.json'):
        knowledge_history.validate_archive(path.relative_to(root).as_posix(),store.read(path))
    for path in (root/'knowledge-sync').rglob('*.json'):
        knowledge_conflicts.validate_event(path.relative_to(root).as_posix(),store.read(path))
    for record in records:
        store.check_record(record)
        store.project(record,public=True)
        if record['metadata'].get('history_head'):
            knowledge_history.history_entries(root,record)
    for path in (root/'knowledge').rglob('*'):
        if path.is_file() and path.suffix!='.json':
            raise ValueError('知识库含非JSON文件：'+str(path))
    # Validate against published entities without requiring previously hydrated caches.
    categories,entities=publication_entities(root)
    from unittest.mock import patch
    from usage_matches import read
    read(root)
    import templates_store,templates_sync
    templates,metadata=templates_store._load(root)
    with patch.object(wxq,'entities',return_value=categories):
        if baselines:
            for ref in dict.fromkeys(baselines):
                _publication_changes(root,ref,records,templates,metadata,entities)
        else:
            for record in records:store.validate_semantics(root,record)
            templates_store.validate(root,templates['events'],templates['groups'],entities=entities)
    templates_sync.validate_events(root)
    return {'valid':True,'notes':len(records)}


def sync_check(root=ROOT, *, baselines=()):
    root=Path(root)
    recover(root)
    manifest=verify_package(root)
    _prepare_verified(root,manifest)
    return _validate_records(root,baselines=baselines)


def recover(root=ROOT):
    """Replay only a durable manual save, never import automatic online content."""
    from workspace import store_lock
    root=Path(root)
    if not (root/store.JOURNAL).exists() and not (root/'raw/templates/pending.json').exists():return {'recovered':False}
    with store_lock(root,wait=True):
        recovered=False
        if (root/store.JOURNAL).exists():
            if not store.pending_save(root):raise ValueError('存在自动任务事务，请在本机恢复后重新发布')
            store.recover(root,official=False);recovered=True
        import templates_store
        recovered=templates_store._recover_locked(root) or recovered
    return {'recovered':recovered}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['export','validate','prepare','recover','sync-check'])
    parser.add_argument('--root',type=Path,default=ROOT)
    parser.add_argument('--publication-base',action='append',default=[])
    args=parser.parse_args()
    if args.publication_base and args.command!='sync-check':parser.error('--publication-base requires sync-check')
    try:
        options = {'baselines':args.publication_base} if args.command=='sync-check' else {}
        print(json.dumps(globals()[args.command.replace('-','_')](args.root,**options),ensure_ascii=False))
    except (OSError,ValueError,KeyError,TypeError) as exc:parser.exit(1,str(exc)+'\n')
