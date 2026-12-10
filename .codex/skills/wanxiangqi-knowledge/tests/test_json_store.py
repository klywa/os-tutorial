import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import json_document
import json_store
from workspace import Conflict


class StoreTests(unittest.TestCase):
    def test_commit_accepts_play_tips_placeholder_without_fabricated_evidence(self):
        json_store.save(self.root, [self.record])
        incoming = json_store.records(self.root)[0]
        original = incoming['body']['nodes'].copy()
        incoming['body']['nodes'].extend([
            {'id':'tips','type':'heading','level':2,'title':'打法要点','separator':'\n\n'},
            {'id':'tips-body','type':'entry','key':'正文','show_key':True,'value':'待补充','separator':'\n\n'},
        ])
        json_store.commit(self.root, [incoming])
        saved = json_store.records(self.root)[0]
        self.assertEqual(saved['body']['nodes'][:-2], original)
        self.assertEqual(saved['body']['nodes'][-1]['value'], '待补充')
        self.assertFalse(saved['metadata'].get('claim_annotations'))
        saved['body']['nodes'][-1]['value'] = '待补充：未经核实的规则'
        with self.assertRaisesRegex(ValueError, '新增或改义条目必须直接关联来源证据'):
            json_store.commit(self.root, [saved])

    def test_import_archives_replaced_body_and_removed_evidence(self):
        import copy
        record=self.record
        entry=record['body']['nodes'][-1]
        record['metadata']['claim_annotations']=[dict(id='c',text_ref=entry['id'],kind='mechanic',evidence=[{'source':'s'}])]
        json_store.save(self.root,[record])
        incoming=json_store.records(self.root)[0]
        incoming['body']['nodes'].pop()
        incoming['metadata']['claim_annotations']=[]
        with patch.object(json_store,'check_evidence'),patch('wxq.entities',return_value=[]):
            json_store.commit(self.root,[incoming])
        saved=json_store.records(self.root)[0]
        self.assertEqual(saved['metadata']['history'][-1]['body']['nodes'][-1]['value'],'原文。')
        self.assertEqual(saved['metadata']['retired_claim_annotations'][-1]['id'],'c')
    def test_edit_retains_route_display_identity_and_original_evidence(self):
        record = self.record
        body = record['body'] = json_document.parse('# 测试\n\n## 前期\n\n**开局：** 路线原文\n')
        entry = body['nodes'][-1]
        body['supporting_nodes'] = [{'id':'support','type':'entry','key':'正文','show_key':False,'value':'路线原文'}]
        record['metadata']['claim_annotations'] = [{'id':'c','text_ref':'support','section':'前期','evidence':[{'source':'s'}]}]
        json_store.save(self.root, [record])
        note = json_store.notes(self.root)[0]
        note['document']['nodes'][-1]['value'] = '新路线原文'
        updated = json_store.edit(self.root, 'test', {'revision':note['revision'],'document':note['document']})
        claim = updated['claims'][0]
        self.assertEqual(claim['display_ref'], entry['id'])
        self.assertEqual(claim['text_ref'], 'support')
        self.assertEqual(claim['text'], '路线原文')
        self.assertEqual(claim['evidence'], [{'source':'s'}])
        self.assertEqual(json_document.claim_display_refs(updated['document'], updated['claims']), {'c':entry['id']})

    def setUp(self):
        folder = Path(__file__).resolve().parents[4] / 'raw/test-temp'
        folder.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=folder)
        self.root = Path(self.temp.name)
        self.record = {'body': json_document.parse('# 测试\n\n## 英雄\n\n**花木兰：** 原文。\n'),
                       'metadata': {'id': 'test', 'type': 'other', 'title': '测试', 'path': 'knowledge/other/测试.json', 'claims': []}}

    def tearDown(self):
        self.temp.cleanup()

    def test_light_index_and_body_metadata_separation(self):
        json_store.save(self.root, [self.record])
        index = json.loads((self.root / 'knowledge/index.meta.json').read_text('utf-8'))
        self.assertNotIn('body', index['notes'][0])
        note = json_store.notes(self.root)[0]
        self.assertEqual(note['document']['nodes'][2]['value'], '原文。')
        self.assertEqual(json_store.validate(self.root)['errors'], [])
        self.assertTrue(all(p.suffix == '.json' for p in (self.root / 'knowledge').rglob('*') if p.is_file()))

    def test_recover_interrupted_pair_and_idempotence(self):
        original = json_store.write_file
        calls = []
        def fail(path, value):
            calls.append(path)
            if len(calls) == 2:
                raise OSError('simulated crash')
            return original(path, value)
        with patch.object(json_store, 'write_file', side_effect=fail):
            with self.assertRaises(OSError):
                json_store.save(self.root, [self.record])
        json_store.recover(self.root)
        before = {p: p.read_bytes() for p in (self.root / 'knowledge').rglob('*.json')}
        json_store.save(self.root, json_store.records(self.root))
        self.assertEqual(before, {p: p.read_bytes() for p in before})

    def test_edit_conflict_and_manual_provenance(self):
        json_store.save(self.root, [self.record])
        note = json_store.notes(self.root)[0]
        body = note['document']
        body['nodes'][2]['value'] = '修改。'
        saved = json_store.edit(self.root, 'test', {'revision': note['revision'], 'document': body})
        self.assertEqual(saved['document']['nodes'][2]['value'], '修改。')
        self.assertTrue(saved['history'])
        with self.assertRaises(ValueError):
            json_store.edit(self.root, 'test', {'revision': note['revision'], 'document': body})

    def test_edit_renames_all_note_types_and_keeps_the_heading_identity(self):
        import reader_store

        json_store.write_file(self.root / 'entities/players.json', [
            {'id': 'player:test', 'name': '测试棋手', 'category': 'players'},
        ])
        for kind, folder in (('lineup', 'lineups'), ('player', 'players'), ('other', 'other')):
            with self.subTest(kind=kind):
                player = 'player:test' if kind != 'other' else None
                old_title = '原名称-' + kind
                old_path = f'knowledge/{folder}/{old_title}.json'
                before = json_store.from_legacy({
                    'id': kind, 'type': kind, 'title': old_title, 'path': old_path,
                    'player_id': player, 'meta': {'players': [player]} if kind == 'lineup' else {},
                }, f'# {old_title}\n\n## 说明\n\n旧正文。\n')
                baseline, = json_store.save(self.root, [before], partial=True)
                body = baseline['body']
                heading_id = body['nodes'][0]['id']
                body['nodes'][-1]['value'] = '新正文。'
                saved = json_store.edit(self.root, kind, {
                    'revision': baseline['metadata']['revision'], 'title': ' 完整改名 ', 'document': body,
                })
                path = f'knowledge/{folder}/完整改名.json'
                self.assertEqual((saved['id'], saved['type'], saved['player_id'], saved['title'], saved['path']),
                                 (kind, kind, player, '完整改名', path))
                self.assertEqual([(n['id'], n['title']) for n in saved['document']['nodes']
                                  if n['type'] == 'heading' and n['level'] == 1], [(heading_id, '完整改名')])
                self.assertEqual(saved['document']['nodes'][-1]['value'], '新正文。')
                self.assertNotEqual(saved['revision'], baseline['metadata']['revision'])
                self.assertEqual(json_store.read(self.root / path), saved['document'])
                self.assertEqual(json_store.read(self.root / json_store.meta_path(path))['title'], '完整改名')
                self.assertFalse((self.root / old_path).exists())
                self.assertFalse((self.root / json_store.meta_path(old_path)).exists())
                row = next(r for r in reader_store.catalog(self.root)['notes'] if r['id'] == kind)
                self.assertEqual((row['title'], row['path']), ('完整改名', path))
                with self.assertRaises(Conflict):
                    json_store.edit(self.root, kind, {'revision': baseline['metadata']['revision'], 'title': '过期改名'})

    def test_rename_conflicts_in_overlapping_seasons_and_uses_suffix_across_seasons(self):
        a = json_store.create(self.root, dict(type='other', title='目标名称', request_id='rename-a', seasons=['S1']))
        b = json_store.create(self.root, dict(type='other', title='原有名称', request_id='rename-b', seasons=['S2']))
        same_title = {'revision': b['revision'], 'title': '目标名称'}
        with self.assertRaises(Conflict):
            json_store.edit(self.root, b['id'], {**same_title, 'seasons': ['S1', 'S2']})
        b = json_store.edit(self.root, b['id'], same_title)
        self.assertEqual(b['title'], a['title'])
        self.assertRegex(b['path'], r'^knowledge/other/目标名称-S2-[0-9a-f]{8}\.json$')
        self.assertEqual(json_store.load_record(self.root, a['id'])['metadata']['path'], a['path'])
        same = json_store.edit(self.root, b['id'], {'revision': b['revision'], 'title': b['title']})
        self.assertEqual((same['path'], same['revision']), (b['path'], b['revision']))

    def test_rename_rejects_overlapping_player_identity_under_different_titles(self):
        records = [json_store.from_legacy({
            'id': kind, 'type': 'player', 'title': title, 'path': f'knowledge/players/{title}.json',
            'player_id': 'player:test', 'seasons': [season],
        }, f'# {title}\n') for kind, title, season in [('a', '甲名称', 'S1'), ('b', '乙名称', 'S2')]]
        _, before = json_store.save(self.root, records)
        with self.assertRaises(Conflict):
            json_store.edit(self.root, 'b', {'revision': before['metadata']['revision'],
                                             'title': '其他名称', 'seasons': ['S1', 'S2']})

    def test_rename_cannot_overwrite_an_unindexed_body_or_metadata_file(self):
        before, = json_store.save(self.root, [self.record])
        for relative in ('knowledge/other/占用a.JSON', 'knowledge/other/占用a.meta.json'):
            with self.subTest(relative=relative):
                path = self.root / relative
                path.write_text('保留文件', encoding='utf-8')
                with self.assertRaises(Conflict):
                    json_store.edit(self.root, 'test', {'revision': before['metadata']['revision'], 'title': '占用A'})
                self.assertEqual(path.read_text('utf-8'), '保留文件')
                self.assertEqual(json_store.load_record(self.root, 'test'), before)
                path.unlink()

    def test_rename_recovers_after_publishing_half_the_pair(self):
        before = json_store.create(self.root, dict(type='other', title='原名称', request_id='rename-recover'))
        original_write = json_store.write_file
        path = 'knowledge/other/更新名称.json'
        def interrupted(destination, value):
            if Path(destination).name == '更新名称.meta.json':
                raise OSError('simulated interruption')
            return original_write(destination, value)

        with patch.object(json_store, 'write_file', side_effect=interrupted):
            with self.assertRaises(OSError):
                json_store.edit(self.root, before['id'], {'revision': before['revision'], 'title': '更新名称'})
        during = json_store.load_record(self.root, before['id'])
        self.assertEqual((during['metadata']['title'], during['metadata']['path']), ('更新名称', path))
        json_store.recover(self.root)
        json_store.recover(self.root)
        self.assertEqual({p.name for p in (self.root / 'knowledge/other').glob('*.json')},
                         {'更新名称.json', '更新名称.meta.json'})
        self.assertEqual(json_store.load_record(self.root, before['id']), during)

    def test_rename_accepts_complete_titles_without_chinese_characters(self):
        before, = json_store.save(self.root, [self.record])
        saved = json_store.edit(self.root, 'test', {'revision': before['metadata']['revision'], 'title': 'New title'})
        self.assertEqual((saved['title'], saved['path']), ('New title', 'knowledge/other/New title.json'))
        reserved = json_store.edit(self.root, 'test', {'revision': saved['revision'], 'title': 'CON.txt'})
        self.assertEqual(reserved['title'], 'CON.txt')
        self.assertTrue((self.root / reserved['path']).is_file())
        self.assertNotEqual(Path(reserved['path']).name, 'CON.txt.json')

    def test_rename_rejects_titles_that_cannot_be_a_single_heading(self):
        before, = json_store.save(self.root, [self.record])
        for title in ('  ', '上行\r下行', '上行\n下行', 100):
            with self.subTest(title=title), self.assertRaises(ValueError):
                json_store.edit(self.root, 'test', {'revision': before['metadata']['revision'], 'title': title})
        self.assertEqual(json_store.load_record(self.root, 'test'), before)

    def test_visible_edit_updates_linked_claim_and_semantic_text(self):
        note = {'id':'linked','type':'other','title':'测试','path':'knowledge/other/测试.json',
                'claims':[{'id':'claim-one','section':'英雄','text':'原文。','kind':'general_strategy','evidence':[]}],
                'meta':{'description':'原文。'}}
        record = json_store.from_legacy(note, '# 测试\n\n## 英雄\n\n原文。\n')
        json_store.save(self.root, [record])
        old = json_store.notes(self.root)[0]
        body = old['document'];body['nodes'][2]['value'] = '新说明。'
        saved = json_store.edit(self.root, 'linked', {'revision':old['revision'],'document':body})
        self.assertEqual(saved['claims'][0]['text'], '新说明。')
        self.assertEqual(saved['claims'][0]['origin'], 'manual')
        self.assertEqual(saved['claims'][0].get('evidence', []), [])
        texts={n['id']:n.get('value','') for n in saved['document']['nodes']}
        self.assertEqual(json_store.resolve_value(saved['document']['semantics'],texts)['description'], '新说明。')

    def test_invalid_semantic_reference_is_rejected(self):
        self.record['body']['semantics'] = {'description': {'$text':'missing'}}
        with self.assertRaises(ValueError):
            json_store.save(self.root, [self.record])

    def test_history_is_flat_and_all_manual_changes_are_protected(self):
        self.record['body']['semantics'] = {'description':'原始条件'}
        json_store.save(self.root, [self.record])
        for i in range(5):
            old = json_store.notes(self.root)[0]
            body = old['document'];body['nodes'][1]['title'] = '章节'+str(i)
            body['semantics']['description'] = '条件'+str(i)
            json_store.edit(self.root, 'test', {'revision':old['revision'],'document':body})
        record = json_store.records(self.root)[0]
        self.assertEqual(len(record['metadata']['history']), 5)
        self.assertNotIn('history', record['metadata']['history'][-1]['previous']['metadata'])
        incoming = json.loads(json.dumps(record))
        incoming['body']['semantics']['description'] = '被覆盖'
        json_store.commit(self.root, [incoming])
        saved = json_store.notes(self.root)[0]
        self.assertEqual(saved['document']['semantics']['description'], '条件4')
        self.assertTrue(saved['conflicts'])

    def test_legacy_manual_claim_is_protected_without_node_annotations(self):
        note={'id':'manual','type':'other','title':'测试','path':'knowledge/other/测试.json',
              'claims':[{'id':'human','text':'手写结论','section':'英雄','origin':'manual','kind':'general_strategy'}]}
        record=json_store.from_legacy(note,'# 测试\n\n## 英雄\n\n手写结论\n')
        json_store.save(self.root,[record])
        incoming=json_store.records(self.root)[0]
        incoming['body']['nodes'][2]['value']='自动覆盖'
        json_store.commit(self.root,[incoming])
        self.assertEqual(json_store.notes(self.root)[0]['document']['nodes'][2]['value'],'手写结论')
        self.assertTrue(json_store.notes(self.root)[0]['conflicts'])

    def test_old_markdown_writes_are_rejected_and_registry_is_redirected(self):
        import wxq
        json_store.save(self.root,[self.record])
        with self.assertRaises(ValueError):wxq.atomic_text(self.root/'knowledge/other/错误.md','错误')
        wxq.atomic_json(self.root/'knowledge/source-registry.json',[{'id':'source'}])
        self.assertFalse((self.root/'knowledge/source-registry.json').exists())
        self.assertEqual(wxq.read_json(self.root/'knowledge/source-registry.json'),[{'id':'source'}])

    def test_schema6_card_export_is_json_only_and_roundtrips(self):
        import reference_store
        json_store.save(self.root,[self.record])
        card={'id':'card:1','name':'测试卡','category':'heroes','aliases':[],'awakened':False,'status':'official',
              'tier':1,'effect':'作用','skills':[],'skills_source':None,'stats':{},'attributes':{},
              'retrieved_at':None,'version':None,'sources':[],'faction':{'id':'none','name':'无'}}
        reference_store._save_cards(self.root,[card])
        loaded=reference_store.json_cards(self.root)[0]
        self.assertEqual(loaded['effect'],'作用')
        self.assertEqual(loaded['id'],'card:1')
        self.assertFalse(list((self.root/'knowledge').rglob('*.md')))

    def test_interrupted_migration_resumes_card_export_and_cleanup(self):
        import wxq, migrate_json_knowledge
        legacy={'id':'legacy','type':'other','title':'测试','path':'knowledge/other/测试.md','claims':[]}
        wxq.atomic_json(self.root/'knowledge/index.json',{'notes':[legacy]})
        wxq.atomic_text(self.root/legacy['path'],'# 测试\n\n原文。\n')
        with patch('reference_store._save_cards',side_effect=OSError('card export interrupted')):
            with self.assertRaises(OSError):migrate_json_knowledge.migrate(self.root,apply=True)
        result=migrate_json_knowledge.migrate(self.root,apply=True)
        self.assertEqual(result['validation']['errors'],[])
        self.assertFalse(list((self.root/'knowledge').rglob('*.md')))
        self.assertFalse((self.root/'raw/knowledge/pending-json-migration.json').exists())

    def test_delete_evidenced_node_keeps_history_and_removes_current_reference(self):
        note={'id':'delete','type':'other','title':'测试','path':'knowledge/other/测试.json',
              'claims':[{'id':'original','section':'英雄','text':'原文。','kind':'general_strategy','evidence':[]}],
              'meta':{'description':'原文。'}}
        record=json_store.from_legacy(note,'# 测试\n\n## 英雄\n\n原文。\n')
        json_store.save(self.root,[record]);old=json_store.notes(self.root)[0]
        body=old['document'];body['nodes']=body['nodes'][:2]
        saved=json_store.edit(self.root,'delete',{'revision':old['revision'],'document':body})
        self.assertEqual(saved['claims'],[])
        self.assertEqual(saved['document']['semantics']['description'],'')
        current=json_store.records(self.root)[0]
        self.assertEqual(current['metadata']['retired_claim_annotations'][0]['id'],'original')
        self.assertEqual(current['metadata']['history'][-1]['previous']['body']['nodes'][2]['value'],'原文。')

    def test_commit_accepts_unchanged_legacy_gaps_but_requires_new_evidence(self):
        note={'id':'legacy-gap','type':'other','title':'测试','path':'knowledge/other/测试.json',
              'claims':[{'id':'gap','section':'英雄','text':'尚无统一停级点。','kind':'general_strategy','evidence':[]}]}
        record=json_store.from_legacy(note,'# 测试\n\n## 英雄\n\n尚无统一停级点。\n')
        json_store.save(self.root,[record])
        json_store.commit(self.root,json_store.records(self.root))
        incoming=json_store.records(self.root)[0]
        incoming['body']['nodes'].append({'id':'unsupported','type':'entry','key':'新结论','show_key':True,'value':'未经核实的规则。'})
        with self.assertRaises(ValueError):json_store.commit(self.root,[incoming])

    def test_fresh_initialization_is_json_only_and_refuses_existing_material(self):
        path=self.root/'knowledge/other/未迁移.md';path.parent.mkdir(parents=True);path.write_text('保留原文','utf-8')
        with self.assertRaises(ValueError):json_store.initialize(self.root)
        self.assertEqual(path.read_text('utf-8'),'保留原文')
        path.unlink()
        json_store.initialize(self.root)
        self.assertTrue(json_store.enabled(self.root))
        self.assertEqual(json_store.notes(self.root),[])
        self.assertFalse((self.root/'knowledge/index.json').exists())


if __name__ == '__main__':
    unittest.main()
