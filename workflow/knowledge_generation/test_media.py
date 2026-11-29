import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from workflow.knowledge_generation.media import prepare_video


class MediaTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.url = 'https://www.bilibili.com/video/BV1234567890/'

    def write(self, path, value):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')

    def artifact(self, part, text, part_count=2):
        source = f'raw/sources/BV1234567890_p{part}'
        self.write(f'{source}/metadata.json', {
            'id': f'BV1234567890:p{part}', 'bvid': 'BV1234567890', 'part': part,
            'part_count': part_count, 'title': f'视频 {part}', 'url': self.url,
        })
        raw = {'model': 'large-v3', 'segments': [{'start': 0, 'end': 5, 'text': text}]}
        self.write(f'{source}/asr.raw.json', raw)
        self.write(f'{source}/asr.corrected.json', raw)

    def test_known_complete_cache_skips_acquisition_and_keeps_part_timestamps(self):
        self.artifact(1, '第一段实战。')
        self.artifact(2, '第二段实战。')
        with patch('frontend.knowledge_media.acquire_bilibili') as acquire:
            result = prepare_video(self.root, self.url, self.root)
        acquire.assert_not_called()
        self.assertEqual([part['source'] for part in result['parts']], ['BV1234567890:p1', 'BV1234567890:p2'])
        self.assertEqual([part['segments'][0]['start'] for part in result['parts']], [0, 0])
        self.assertTrue(all(part['cached'] for part in result['parts']))

    def test_existing_manual_text_is_used_without_replacing_it_or_inventing_time_alignment(self):
        self.artifact(2, '旧句。')
        text_path = self.root / 'raw/manual.md'
        text_path.write_text('人工改写的新句。', encoding='utf-8')
        self.write('raw/index.json', {'sources': {'BV1234567890:p2': {'path': 'raw/manual.md', 'manual_edit': True}}})
        with patch('frontend.knowledge_media.acquire_bilibili') as acquire:
            result = prepare_video(self.root, self.url + '?p=2', self.root)
        acquire.assert_not_called()
        self.assertEqual(result['text'], '人工改写的新句。')
        self.assertEqual(result['segments'], [])
        self.assertEqual(text_path.read_text(encoding='utf-8'), result['text'])

    def test_fresh_acquisition_retains_raw_and_corrected_material(self):
        acquire = Mock(side_effect=lambda *_: (
            self.artifact(1, '本地 ASR。', 1) or [{'id': 'BV1234567890:p1', 'stage': 'prepared'}]))
        with patch('frontend.knowledge_media.acquire_bilibili', acquire):
            result = prepare_video(self.root, self.url + '?p=1', self.root)
        acquire.assert_called_once()
        self.assertFalse(result['cached'])
        self.assertEqual(result['segments'][0]['text'], '本地 ASR。')
        self.assertEqual(result['raw_transcript']['model'], 'large-v3')

    def test_discovered_parts_preserve_existing_manual_text(self):
        (self.root / 'raw').mkdir()
        (self.root / 'raw/manual.md').write_text('人工版。', encoding='utf-8')
        self.write('raw/index.json', {'sources': {'BV1234567890:p1': {'path': 'raw/manual.md', 'manual_edit': True}}})
        with patch('frontend.knowledge_media.acquire_bilibili') as acquire:
            def prepare_missing(*_):
                self.artifact(2, '新分 P。')
                return [{'id': 'BV1234567890:p2', 'stage': 'prepared'}]
            acquire.side_effect = prepare_missing
            result = prepare_video(self.root, self.url, self.root)
        first, second = result['parts']
        self.assertEqual(first['text'], '人工版。')
        self.assertEqual(second['segments'][0]['text'], '新分 P。')
