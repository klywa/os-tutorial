from pathlib import Path
import tempfile
import unittest

from frontend import local_workflow_notes as notes


class LocalWorkflowNotesTests(unittest.TestCase):
    def test_renames_single_note_with_sidecar_and_refuses_existing_target(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / 'personal/knowledge'
            folder.mkdir(parents=True)
            original = folder / '输出.json'
            detail = folder / '输出-detail.json'
            original.write_text('{"notes":[{"metadata":{"id":"same","title":"原名","type":"other"}}]}', encoding='utf-8')
            detail.write_text('{"extension":true}', encoding='utf-8')
            payload = {'name': '新名.json', 'revision': notes.read(work, original.name)['revision'],
                       'text': '{"notes":[{"metadata":{"id":"same","title":"新名","type":"other"}}]}',
                       'detail_revision': notes.read(work, detail.name)['revision']}
            existing = folder / '新名-detail.json'
            existing.write_text('占用', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '文件名'):
                notes.save(work, original.name, payload)
            self.assertEqual(existing.read_text(encoding='utf-8'), '占用')
            self.assertTrue(original.exists())
            existing.unlink()
            notes.save(work, original.name, payload)
            self.assertFalse(original.exists())
            self.assertFalse(detail.exists())
            self.assertEqual((folder / '新名.json').read_text(encoding='utf-8'), payload['text'])
            self.assertEqual(existing.read_text(encoding='utf-8'), '{"extension":true}')

    def test_new_or_changed_identity_conflicts_preserve_bytes(self):
        import json
        def bundle(*rows):
            return json.dumps({'notes':[{'metadata':r} for r in rows]})
        with tempfile.TemporaryDirectory() as work:
            folder=Path(work)/'personal/knowledge'
            folder.mkdir(parents=True)
            peer={'id':'peer','type':'player','player_id':'a','title':'攻略'}
            (folder/'peer.json').write_text(bundle(peer),'utf8')
            row={'id':'old','type':'other','title':'攻略'}
            player={'id':'player','type':'player','title':'另篇','player_id':'b'}
            path=folder/'edit.json'
            path.write_text(bundle(row,player),'utf8')
            previous=notes.read(work,path.name)
            for text in [bundle(row,player,{**peer,'id':'new'}),bundle({**row,'type':'player'},player),
                         bundle(row,{**player,'player_id':'a'})]:
                with self.subTest(text=text),self.assertRaises(ValueError):
                    notes.save(work,path.name,{'revision':previous['revision'],'text':text})
                self.assertEqual(notes.read(work,path.name),previous)

    def test_add_season_checks_only_new_overlaps(self):
        import json
        def bundle(nid,seasons):
            return json.dumps({'notes':[{'metadata':{'id':nid,'type':'other','title':'同名','seasons':seasons}}]})
        with tempfile.TemporaryDirectory() as work:
            folder=Path(work)/'personal/knowledge'
            folder.mkdir(parents=True)
            (folder/'peer.json').write_text(bundle('peer',['S1','S3']),'utf8')
            path=folder/'edit.json'
            path.write_text(bundle('edit',['S1']),'utf8')
            notes.save(work,path.name,{'revision':notes.read(work,path.name)['revision'],'text':bundle('edit',['S1','S2'])})
            previous=notes.read(work,path.name)
            with self.assertRaises(ValueError):
                notes.save(work,path.name,{'revision':previous['revision'],'text':bundle('edit',['S1','S2','S3'])})
            self.assertEqual(notes.read(work,path.name),previous)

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
