"""Prepare original Bilibili transcript material for a workflow run."""

from pathlib import Path


def prepare_video(root: Path, url: str, run_dir: Path) -> dict:
    from frontend import knowledge_media as media

    bvid, part = media.video_identity(url)
    candidates = [f'{bvid}:p{part}'] if part else media.cached_sources(root, bvid)
    results = {}
    for sid in candidates:
        if transcript := media.read_transcript(root, sid, cached=True):
            results[sid] = transcript
    counts = {item['part_count'] for item in results.values() if item['part_count'] is not None}
    expected = next(iter(counts)) if len(counts) == 1 else None
    complete = bool(results) and (part is not None or (type(expected) is int and expected >= 1 and
                 set(results) == {f'{bvid}:p{index}' for index in range(1, expected + 1)}))
    if not complete:
        canonical = f'https://www.bilibili.com/video/{bvid}/' + (f'?p={part}' if part else '')
        for row in media.acquire_bilibili(root, canonical, bvid, results):
            sid = row['id']
            if row['stage'] == 'failed':
                raise RuntimeError(f"{sid} 文字稿采集失败：{row.get('error', '未知错误')}")
            transcript = media.read_transcript(root, sid, cached=bool(row.get('cached')))
            if transcript is None:
                raise RuntimeError(f'{sid} 没有可用文字稿')
            results[sid] = transcript
    if not results:
        raise RuntimeError(f'{bvid} 没有可用文字稿')
    ordered = sorted(results.values(), key=lambda item: int(item['source'].rsplit(':p', 1)[1]))
    return ordered[0] if len(ordered) == 1 else {**ordered[0], 'parts': ordered}
