"""Shared media acquisition entry point for the knowledge workflow."""

from pathlib import Path

from frontend.server import workspace, wxq

import media
from acquisition_errors import describe_error
from link_jobs import parse_links
from reference_store import render_transcript, transcript_artifacts, transcript_snapshot


def video_identity(url):
    result = parse_links(url)
    if result['invalid'] or len(result['lines']) != 1:
        detail = result['invalid'][0]['error'] if result['invalid'] else '每份来源需要一个 B 站链接'
        raise ValueError(detail)
    video, = result['videos']
    return video['bvid'], (video['parts'] or [None])[0]


def cached_sources(root: Path, bvid: str):
    index = wxq.read_json(root / 'raw/index.json', {}).get('sources', {})
    folders = (root / 'raw/sources').glob(f'{bvid}_p*')
    ids = set(index) | {wxq.read_json(folder / 'metadata.json', {}).get('id') for folder in folders}
    prefix = bvid + ':p'
    return sorted((sid for sid in ids if isinstance(sid, str) and sid.startswith(prefix)
                   and sid[len(prefix):].isdigit() and int(sid[len(prefix):]) > 0),
                  key=lambda sid: int(sid[len(prefix):]))


def read_transcript(root: Path, sid: str, *, cached: bool):
    folder = wxq.source_dir(root, sid)
    metadata = wxq.read_json(folder / 'metadata.json', {})
    raw_path, corrected_path = transcript_artifacts(folder)
    raw = wxq.read_json(raw_path, {})
    corrected = wxq.read_json(corrected_path, {})
    segments = corrected.get('segments') or []
    try:
        export = transcript_snapshot(root, sid)
    except KeyError:
        export = None
    if export and export['text'].strip() and '未检测到语音。' not in export['text']:
        text = export['text']
        segments = [segment for segment in segments if segment.get('text', '').strip()
                    and segment['text'].strip() in text]
    elif segments and metadata.get('id') == sid:
        render_metadata = dict(metadata)
        if render_metadata.get('duration') is None:
            render_metadata.pop('duration', None)
        text = render_transcript(render_metadata, corrected, wxq.read_json(folder / 'corrections.json', []))
    else:
        return None
    return {'source': sid, 'text': text, 'segments': segments, 'cached': cached,
            'part_count': metadata.get('part_count'), 'origin': metadata.get('transcript_origin', 'asr'),
            'manual_edit': bool(export and export['manual_edit']),
            'raw_transcript': raw, 'corrected_transcript': corrected}


def acquire_bilibili(root: Path, url: str, bvid: str, reused):
    from bilibili import Bilibili
    from crawler import Store

    cookies = Store(root).settings()['cookies'] or None
    client = Bilibili(cookies, root=root)

    def discover():
        try:
            return client.entries(bvid)
        except Exception as exc:
            if describe_error(exc, 'discovery')['category'] not in ('network', 'risk', 'extractor'):
                raise
            return client.metadata_entries(bvid)

    def subtitles(video, part, duration):
        errors = []
        for attempt in range(2):
            try:
                return client.subtitles(video, part, duration)
            except Exception as exc:
                errors.append(describe_error(exc, 'fetching_subtitles'))
                if attempt == 0:
                    try:
                        client.refresh_session()
                    except Exception:
                        break
        folder = wxq.source_dir(root, f'{video}:p{part}')
        wxq.atomic_json(folder / 'subtitle-fallback.json', {'at': wxq.now(), 'attempts': errors})
        return None

    results = media.prepare(root, url, cookies=cookies, require_frames=False, subtitle_fetcher=subtitles,
                            entry_fetcher=discover, download_callback=client.download,
                            part_filter=lambda part: f'{bvid}:p{part}' not in reused)
    for row in results:
        sid = row['id']
        metadata = wxq.read_json(wxq.source_dir(root, sid) / 'metadata.json', {})
        if row['stage'] != 'failed' and metadata.get('url'):
            workspace.register_source(root, {'url': metadata['url'], 'title': metadata.get('title') or '',
                                              'notes': ''}, preserve_annotations=True, wait=True,
                                      _metadata=metadata)
    return results
