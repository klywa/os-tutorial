from pathlib import Path
import tempfile
import unittest

from frontend import local_workflow_notes as notes


class LocalWorkflowNotesTests(unittest.TestCase):
    def test_lists_existing_files_and_rejects_paths_outside_directory(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            folder = root / 'personal/knowledge'
            self.assertEqual(notes.listing(root)['files'], [])
            folder.mkdir(parents=True)
            (folder / '攻略.json').write_text('{"notes":[{}]}', encoding='utf-8')
            (folder / '攻略-detail.json').write_text('{}', encoding='utf-8')
            (folder / 'nested.json').mkdir()
            self.assertCountEqual(notes.listing(root)['files'], ['攻略.json', '攻略-detail.json'])
            with self.assertRaises(KeyError):
                notes.read(root, '../攻略.json')

    def test_only_saves_workflow_main_with_the_current_revision(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            folder = root / 'personal/knowledge'
            folder.mkdir(parents=True)
            (folder / '输出.json').write_text('{"notes":[{}]}', encoding='utf-8')
            (folder / '输出-detail.json').write_text('{}', encoding='utf-8')
            original = notes.read(root, '输出.json')
            edited = '{"notes":[{}],"note":"复盘"}'
            notes.save(root, '输出.json', {'revision': original['revision'], 'text': edited})
            self.assertEqual(notes.read(root, '输出.json')['text'], edited)
            with self.assertRaises(notes.StaleFile):
                notes.save(root, '输出.json', original)
            with self.assertRaises(ValueError):
                notes.save(root, '输出-detail.json', {'text': edited})
