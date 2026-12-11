"""Access to the local workbench's personal workflow note directory."""
from hashlib import sha256
import json
from os import link, name as os_name
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from threading import Lock


NAME = re.compile(r'[^<>:"/\\|?*\x00-\x1f]+\.json', re.IGNORECASE)
MAX_BYTES = 64_000_000
WRITE_LOCK = Lock()


class StaleFile(ValueError):
    pass


def directory(root):
    path = Path(root).resolve() / 'personal' / 'knowledge'
    if path.resolve() != path:
        raise PermissionError('工作流笔记目录必须位于工作区内')
    return path


def file_path(root, name):
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise KeyError('找不到工作流笔记文件')
    folder = directory(root)
    path = folder / name
    if path.is_symlink() or path.resolve().parent != folder or not path.is_file():
        raise KeyError('找不到工作流笔记文件')
    return path


def listing(root):
    folder = directory(root)
    names = sorted(path.name for path in folder.glob('*.json')
                   if path.is_file() and not path.is_symlink() and NAME.fullmatch(path.name))
    return {'directory': 'personal/knowledge', 'files': names}


def read(root, name):
    path = file_path(root, name)
    with path.open('rb') as file:
        raw = file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError('JSON 文件超过 64 MB')
    return {'text': raw.decode('utf-8'), 'revision': sha256(raw).hexdigest()}


def check_bundle(text):
    value = json.loads(text.removeprefix('\ufeff'))
    if not isinstance(value, dict) or not isinstance(value.get('notes'), list) or not value['notes']:
        raise ValueError('请选择包含 notes 的工作流笔记 JSON')
    return value


def detail_path(path):
    return path.with_name(path.stem + '-detail.json')


def note_metadata(note):
    return note.get('metadata', {}) if isinstance(note, dict) else {}


def check_title_conflict(root, source, original, edited):
    def membership(row):
        values = row.get('seasons')
        return [value for value in values if isinstance(value, str)] if isinstance(values, list) else ['S1']

    originals = {row['id']: row for note in original['notes']
                 if isinstance(row := note_metadata(note), dict) and isinstance(row.get('id'), str)}
    candidates = [row for note in edited['notes'] if isinstance(row := note_metadata(note), dict)]
    def identity(row):
        return (row.get('type'), row.get('title'), row.get('player_id') if row.get('type') == 'player' else None)

    changed = []
    for row in candidates:
        if not isinstance(row.get('id'), str):
            continue
        seasons = set(membership(row))
        before = originals.get(row['id'])
        if before is not None and identity(before) == identity(row):
            seasons -= set(membership(before))
        if seasons:
            changed.append((row, seasons))
    if not changed:
        return
    peers = []
    for name in listing(root)['files']:
        if name == source or name.lower().endswith('-detail.json'):
            continue
        try:
            bundle = check_bundle(read(root, name)['text'])
        except (KeyError, ValueError):
            continue
        peers.extend(note_metadata(note) for note in bundle['notes'])
    for row, seasons in changed:
        if any(isinstance(peer, dict) and peer.get('id') != row.get('id') and peer.get('type') == row.get('type') and
               (peer.get('title') == row.get('title') or (row.get('type') == 'player' and row.get('player_id') and
                peer.get('player_id') == row.get('player_id'))) and seasons.intersection(membership(peer))
               for peer in candidates + peers):
            raise ValueError('该赛季已有同类型同名笔记，请修改标题或适用赛季')


def publish_new_file(temporary, target):
    if os_name == 'nt':
        temporary.rename(target)  # Windows rename refuses to replace a destination.
    else:
        link(temporary, target)  # POSIX rename would replace the destination.


def rename_bundle(root, source, target_name, temp, original, edited, data):
    if not isinstance(target_name, str) or not NAME.fullmatch(target_name) or target_name.lower().endswith('-detail.json'):
        raise ValueError('目标文件名无效')
    if len(original['notes']) != 1 or len(edited['notes']) != 1:
        raise ValueError('只有单篇笔记可以改名工作流文件')
    before = note_metadata(original['notes'][0])
    after = note_metadata(edited['notes'][0])
    if not isinstance(before, dict) or not isinstance(after, dict) or not before.get('id') or any(
            before.get(key) != after.get(key) for key in ('id', 'type', 'player_id')) or before.get('title') == after.get('title'):
        raise ValueError('工作流笔记身份或标题无效')
    target = source.with_name(target_name)
    old_detail, new_detail = detail_path(source), detail_path(target)
    existing = {path.name.casefold() for path in source.parent.iterdir()}
    if target.name.casefold() in existing or new_detail.name.casefold() in existing:
        raise ValueError('目标文件名已存在，请换一个标题')

    def assert_sources():
        if read(root, source.name)['revision'] != data['revision']:
            raise StaleFile('文件已在外部修改，请重新打开后再操作。')
        try:
            expected = read(root, old_detail.name)['revision']
        except KeyError:
            expected = None
            if old_detail.exists() or old_detail.is_symlink():
                raise ValueError('工作流溯源文件无法读取')
        if expected != data.get('detail_revision'):
            raise StaleFile('溯源文件已在外部修改，请重新打开后再操作。')
        return expected

    detail_revision = assert_sources()
    detail_temp = None
    targets = []
    detail_removed = False
    try:
        if detail_revision is not None:
            detail = read(root, old_detail.name)
            if detail['revision'] != detail_revision:
                raise StaleFile('溯源文件已在外部修改，请重新打开后再操作。')
            with NamedTemporaryFile(dir=source.parent, suffix='.tmp', delete=False) as file:
                detail_temp = Path(file.name)
                file.write(detail['text'].encode('utf-8'))
        for staged, destination in [(temp, target)] + ([(detail_temp, new_detail)] if detail_temp else []):
            identity = staged.stat()
            publish_new_file(staged, destination)
            targets.append((destination, identity))
        assert_sources()
        if detail_revision is not None:
            old_detail.unlink()
            detail_removed = True
        source.unlink()
    except (OSError, ValueError, KeyError) as error:
        if detail_removed:
            publish_new_file(new_detail, old_detail)
        for copied, identity in reversed(targets):
            if copied.exists() and not copied.is_symlink() and copied.stat() == identity:
                copied.unlink()
        if isinstance(error, FileExistsError):
            raise ValueError('目标文件名已存在，请换一个标题') from error
        raise
    finally:
        if detail_temp is not None:
            detail_temp.unlink(missing_ok=True)


def save(root, name, data):
    path = file_path(root, name)
    if name.lower().endswith('-detail.json'):
        raise ValueError('溯源文件只能读取')
    text = data.get('text')
    if not isinstance(text, str):
        raise ValueError('工作流笔记必须为 JSON 文本')
    raw = text.encode('utf-8')
    if len(raw) > MAX_BYTES:
        raise ValueError('JSON 文件超过 64 MB')
    edited = check_bundle(text)
    with WRITE_LOCK:
        previous = read(root, name)
        if data.get('revision') != previous['revision']:
            raise StaleFile('文件已在外部修改，请重新打开后再操作。')
        original = check_bundle(previous['text'])
        check_title_conflict(root, name, original, edited)
        temporary = None
        try:
            with NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False) as file:
                temporary = Path(file.name)
                file.write(raw)
            if 'name' in data:
                rename_bundle(root, path, data['name'], temporary, original, edited, data)
            else:
                temporary.replace(path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return {'ok': True}
