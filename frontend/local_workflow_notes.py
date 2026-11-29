"""Access to the local workbench's personal workflow note directory."""
from hashlib import sha256
import json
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
    check_bundle(text)
    with WRITE_LOCK:
        previous = read(root, name)
        if data.get('revision') != previous['revision']:
            raise StaleFile('文件已在外部修改，请重新打开后再操作。')
        check_bundle(previous['text'])
        temporary = None
        try:
            with NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False) as file:
                temporary = Path(file.name)
                file.write(raw)
            temporary.replace(path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return {'ok': True}
