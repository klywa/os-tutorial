import sys, tempfile, unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).parents[1]/'scripts'))
from test_player_branches import fixture
import workspace, wxq, player_branches as branches
import json_document, json_store
from overview import default_overview
from lineup_layout import reading_document


class NoteEditOverviewTests(unittest.TestCase):
    def setUp(self):
        temp_root=Path(__file__).parents[4]/'.wxq-runtime/test-temp'
        temp_root.mkdir(parents=True,exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=temp_root)
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        wxq.init_store(self.root)
        wxq.atomic_json(self.root/'entities/players.json',[{'id':'player:1','name':'甲','category':'players'},{'id':'player:2','name':'乙','category':'players'}])
        self.note=fixture()
        workspace.persist(self.root,[self.note])

    def test_title_only_save_updates_all_outputs_and_is_idempotent(self):
        old=deepcopy(workspace.notes(self.root)[0]);old_files=branches.documents(old)
        result=workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'新测试打法','scopes':[]})
        self.assertEqual(result['title'],'新测试打法')
        self.assertEqual(result['path'],old['path'])
        self.assertEqual(result['claims'],old['claims'])
        self.assertIn('title',result['manual_fields'])
        self.assertEqual(result['history'][-1]['previous']['title'],old['title'])
        self.assertEqual(wxq.read_json((self.root/result['path']).with_suffix('.json')),result)
        self.assertIn('# 新测试打法',(self.root/result['path']).read_text('utf-8'))
        for path,text in branches.documents(result).items():
            self.assertEqual((self.root/path).read_text('utf-8'),text)
            self.assertIn(Path(path).name,(self.root/result['path']).read_text('utf-8'))
        for path in old_files:self.assertFalse((self.root/path).exists())
        again=workspace.edit(self.root,result['id'],{'revision':result['revision'],'title':result['title'],'scopes':[]})
        self.assertEqual(result,again)
        with self.assertRaises(workspace.Conflict):workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'过期标题'})

    def test_legacy_branch_edit_retains_unavailable_overview_reference(self):
        old = workspace.notes(self.root)[0]
        meta = deepcopy(old['meta'])
        meta['overview'] = default_overview(meta)
        meta['overview']['presets'][0]['talents'] = ['talent:old']
        path = self.root / 'entities/talents.json'
        wxq.atomic_json(path, [{'id': 'talent:old', 'category': 'talents', 'name': '旧天赋'}])
        saved = workspace.edit(self.root, old['id'], {'revision': old['revision'], 'meta': meta})
        wxq.atomic_json(path, [])

        updated = workspace.edit(self.root, saved['id'], {'revision': saved['revision'],
            'scopes': [{'scope': 'one', 'sections': {'前期运营': '新的分支内容'}}]})
        self.assertEqual(updated['meta']['overview']['presets'][0]['talents'], ['talent:old'])
        self.assertIn('新的分支内容', [claim['text'] for claim in updated['claims']])


    def test_title_and_branch_content_save_together_and_recover(self):
        old=workspace.notes(self.root)[0]
        original=wxq.atomic_json
        def fail_index(path,data,*args,**kwargs):
            if Path(path)==self.root/'knowledge/index.json':raise OSError('模拟中断')
            return original(path,data,*args,**kwargs)
        with patch.object(wxq,'atomic_json',side_effect=fail_index):
            with self.assertRaises(OSError):
                workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'组合修改标题','scopes':[{'scope':'one','sections':{'前期运营':'新开局'}}]})
        workspace.recover(self.root)
        result=workspace.notes(self.root)[0]
        self.assertEqual(result['title'],'组合修改标题')
        self.assertIn('新开局',branches.documents(result)[branches.document_path(result,branches.branch(result,'one'))])
        self.assertNotIn('新开局',branches.documents(result)[branches.document_path(result,branches.branch(result,'two'))])
        self.assertFalse((self.root/'knowledge/pending-save.json').exists())

    def test_invalid_titles_do_not_write(self):
        old=workspace.notes(self.root)[0]
        before=(self.root/'knowledge/index.json').read_bytes()
        for title in ('','   ',None,42):
            with self.assertRaises(ValueError):workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':title,'scopes':[]})
        self.assertEqual((self.root/'knowledge/index.json').read_bytes(),before)

    def test_rename_does_not_overwrite_existing_unmanaged_file(self):
        old=workspace.notes(self.root)[0]
        path=self.root/'knowledge/lineups/冲突标题-甲.md';path.write_text('独立人工内容',encoding='utf-8')
        with self.assertRaises(workspace.Conflict):workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'冲突标题','scopes':[]})
        self.assertEqual(path.read_text('utf-8'),'独立人工内容')
        self.assertEqual(workspace.notes(self.root)[0],old)

    def test_rename_rejects_collision_with_another_notes_main_file(self):
        old=workspace.notes(self.root)[0]
        other={'id':'other','type':'lineup','title':'另一篇笔记','path':'knowledge/lineups/新名字-甲.md','claims':[],'entities':[],'related':[]}
        workspace.persist(self.root,[old,other]);old=workspace.notes(self.root)[0]
        before=(self.root/other['path']).read_bytes()
        with self.assertRaises(workspace.Conflict):workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'新名字','scopes':[]})
        self.assertEqual((self.root/other['path']).read_bytes(),before)

    def test_rename_rejects_sanitized_collision_with_other_managed_branches(self):
        old=workspace.notes(self.root)[0];other=deepcopy(old)
        other.update(id='another',title='另一个：打法',path='knowledge/lineups/另一稳定路径.md')
        workspace.persist(self.root,[old,other]);old=workspace.notes(self.root)[0]
        before=(self.root/'knowledge/index.json').read_bytes()
        with self.assertRaises(workspace.Conflict):workspace.edit(self.root,old['id'],{'revision':old['revision'],'title':'另一个－打法','scopes':[]})
        self.assertEqual((self.root/'knowledge/index.json').read_bytes(),before)

    def test_rename_recovery_preserves_concurrent_old_file_edit_as_conflict(self):
        old=deepcopy(workspace.notes(self.root)[0]);changed=deepcopy(old);changed['title']='事务新标题'
        transaction=workspace.make_transaction(self.root,[changed])
        path=branches.document_path(old,branches.branch(old,'one'))
        external=(self.root/path).read_text('utf-8').replace('甲棋手独立开局','事务外新增开局')
        (self.root/path).write_text(external,encoding='utf-8')
        wxq.atomic_json(self.root/'knowledge/pending-save.json',transaction)
        workspace.recover(self.root)
        self.assertEqual((self.root/path).read_text('utf-8'),external)
        import markdown_sync
        state=markdown_sync.status(self.root)
        self.assertTrue(any(i['path']==path for i in state['issues']))
        self.assertIn(path,state['files'])
        markdown_sync.resolve(self.root,old['id'],{'revision':workspace.notes(self.root)[0]['revision'],'action':'use_saved'})
        self.assertFalse((self.root/path).exists())
        self.assertFalse(markdown_sync.status(self.root)['issues'])

    def test_rename_updates_related_notes_and_player_adaptations(self):
        lineup=workspace.notes(self.root)[0]
        player={'id':'player-note','type':'player','title':'甲','player_id':'player:1','entities':['player:1'],'claims':[],'related':[{'id':lineup['id'],'title':lineup['title'],'type':'lineup'}]}
        workspace.persist(self.root,[lineup,player])
        lineup=workspace.notes(self.root)[0]
        workspace.edit(self.root,lineup['id'],{'revision':lineup['revision'],'title':'关联新标题','scopes':[]})
        player=next(n for n in workspace.notes(self.root) if n['type']=='player')
        self.assertEqual(player['related'][0]['title'],'关联新标题')
        adaptation=player['lineup_adaptations'][0]
        self.assertEqual(adaptation['title'],'关联新标题')
        self.assertTrue((self.root/adaptation['path']).is_file())

    def test_stage_projection_uses_visible_branch_blocks_and_keeps_original(self):
        n=fixture();n['reading_layout']={'version':4,'supporting_claim_refs':{'hidden':'one'}}
        for cid,section,text in [('hidden','前期运营','隐藏旧结论'),('middle','中期运营及应变','中期操作'),('late','后期运营及应变','后期操作'),('improve','成型后提升思路','提升优先级')]:
            n['claims'].append({'id':cid,'section':section,'text':text,'kind':'general_strategy','evidence':[]})
            n['meta']['player_branches'][0]['claim_refs'].append(cid)
        before=deepcopy(n);doc=reading_document(n,'one')
        operations=doc['overview_operations']
        self.assertIn('甲棋手独立开局',str(operations['early']))
        self.assertNotIn('隐藏旧结论',str(operations))
        self.assertIn('中期操作',str(operations['middle']))
        self.assertIn('后期操作',str(operations['late']))
        self.assertIn('提升优先级',str(operations['improvement']))
        self.assertIn('中期操作',str(doc['sections']))
        self.assertNotIn('甲棋手独立开局',str(reading_document(n,'two')['overview_operations']))
        self.assertEqual(n,before)

    def test_reader_reuses_teaching_blocks_for_stage_projection(self):
        import guide_layout
        n=fixture();n['reading_layout']={'version':4}
        real=guide_layout.blocks;calls=[]
        def blocks(note,bid):
            calls.append((id(note),bid));return real(note,bid)
        from lineup_layout import _reading_document
        with patch.object(guide_layout,'blocks',side_effect=blocks):
            _reading_document(n,'one');baseline=len(calls);calls.clear()
            doc=reading_document(n,'one')
        self.assertNotIn('_overview_blocks',doc)
        # One render for each branch and parsing the selected branch are legacy
        # work; the projection must add no extra render of the full family.
        self.assertEqual(len(calls),baseline)

    def test_legacy_stage_projection_without_branch(self):
        n=fixture();n['meta'].pop('player_branches');n['meta'].pop('common_claim_refs')
        doc=reading_document(n)
        self.assertIn('甲棋手独立开局',str(doc['overview_operations']['early']))
        self.assertEqual(doc['overview_operations']['improvement'],[])


class JsonNoteEditOverviewTests(unittest.TestCase):
    def setUp(self):
        temp_root = Path(__file__).parents[4] / '.wxq-runtime/test-temp'
        temp_root.mkdir(parents=True, exist_ok=True)
        folder = tempfile.TemporaryDirectory(dir=temp_root)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        wxq.init_store(self.root)
        for category, ids in (
            ('players', ['player:1']),
            ('heroes', ['hero:1', 'hero:2']),
            ('talents', ['talent:old', 'talent:keep', 'talent:new']),
        ):
            wxq.atomic_json(self.root / f'entities/{category}.json',
                            [{'id': value, 'name': value, 'category': category} for value in ids])
        meta = workspace.default_meta({})
        meta['players'] = ['player:1']
        meta['compositions']['late'] = [
            {'hero': 'hero:1', 'necessity': 'required'},
            {'hero': 'hero:2', 'necessity': 'optional'},
        ]
        meta['overview'] = default_overview(meta)
        preset = meta['overview']['presets'][0]
        preset['talents'] = ['talent:old', 'talent:keep']
        preset['placements'] = [{'hero': 'hero:1', 'row': 0, 'col': 0, 'equipment': []}]
        body = json_document.parse('# 测试阵容\n\n## 阵容说明\n\n**正文：** 旧建议\n')
        body['semantics'] = meta
        record = {'body': body, 'metadata': {
            'id': 'lineup', 'title': '测试阵容', 'type': 'lineup',
            'player_id': 'player:1', 'path': 'knowledge/lineups/测试阵容.json'}}
        json_store.validate_semantics(self.root, record)
        with workspace.store_lock(self.root):
            json_store.save(self.root, [record])
        wxq.atomic_json(self.root / 'entities/talents.json',
                        [{'id': value, 'name': value, 'category': 'talents'}
                         for value in ['talent:keep', 'talent:new']])

    def edit(self, modify, **fields):
        record = json_store.load_record(self.root, 'lineup')
        body = record['body']
        meta = body['semantics']
        modify(body, meta, meta['overview']['presets'][0])
        return json_store.edit(self.root, 'lineup', {
            'revision': record['metadata']['revision'], 'document': body, **fields})

    def test_manual_edits_can_retain_an_unchanged_unavailable_talent(self):
        try:
            result = self.edit(lambda body, _, p: body['nodes'][-1].update(value='新建议'))
        except ValueError as exc:
            self.fail(f'Unrelated body edit was blocked: {exc}')
        self.assertEqual(result['document']['nodes'][-1]['value'], '新建议')
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:old', 'talent:keep'])
        result = self.edit(lambda body, meta, p: p.update(description='新说明'))
        self.assertEqual(result['meta']['overview']['presets'][0]['description'], '新说明')
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:old', 'talent:keep'])
        result = self.edit(lambda body, meta, p: p['talents'].__setitem__(1, 'talent:new'))
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:old', 'talent:new'])
        result = self.edit(lambda body, meta, p: p['talents'].reverse())
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:new', 'talent:old'])
        result = self.edit(lambda body, meta, p: p['talents'].remove('talent:old'))
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:new'])

    def seed_repeated_players(self):
        path = self.root / 'entities/player-skills.json'
        ids = ['skill:a', 'skill:legacy-a', 'skill:b', 'skill:legacy-b', 'skill:new']
        wxq.atomic_json(path, [{'id': value, 'name': value, 'category': 'player-skills'} for value in ids])
        rows = [{'player': 'player:1', 'skills': ['skill:a', 'skill:legacy-a']},
                {'player': 'player:1', 'skills': ['skill:b', 'skill:legacy-b']}]
        self.edit(lambda body, meta, p: p.update(players=rows))
        return path, rows

    def test_body_edit_preserves_each_saved_row_for_the_same_player(self):
        _, rows = self.seed_repeated_players()
        result = self.edit(lambda body, meta, p: body['nodes'][-1].update(value='新的正文'))
        self.assertEqual(result['document']['nodes'][-1]['value'], '新的正文')
        self.assertEqual(result['meta']['overview']['presets'][0]['players'], rows)

    def test_repeated_player_rows_can_reorder_and_edit_around_unavailable_skills(self):
        path, _ = self.seed_repeated_players()
        wxq.atomic_json(path, [{'id': value, 'name': value, 'category': 'player-skills'}
                              for value in ('skill:a', 'skill:b', 'skill:new')])

        def reorder(body, meta, preset):
            preset['players'].reverse()
            for player in preset['players']:
                player['skills'].reverse()

        expected = [{'player': 'player:1', 'skills': ['skill:legacy-b', 'skill:b']},
                    {'player': 'player:1', 'skills': ['skill:legacy-a', 'skill:a']}]
        result = self.edit(reorder)
        self.assertEqual(result['meta']['overview']['presets'][0]['players'], expected)

        def replace_one_skill(body, meta, preset):
            preset['players'][1]['skills'][1] = 'skill:new'

        result = self.edit(replace_one_skill)
        expected[1]['skills'][1] = 'skill:new'
        self.assertEqual(result['meta']['overview']['presets'][0]['players'], expected)

        def add_invalid_skill(body, meta, preset):
            preset['players'][1]['skills'].append('skill:missing')

        before = json_store.load_record(self.root, 'lineup')
        with self.assertRaisesRegex(ValueError, 'skill:missing'):
            self.edit(add_invalid_skill)
        self.assertEqual(json_store.load_record(self.root, 'lineup'), before)

    def test_invalid_semantic_changes_keep_original_body_and_revision(self):
        before = json_store.load_record(self.root, 'lineup')

        def change_body_and(modify):
            def modify_both(body, meta, preset):
                body['nodes'][-1]['value'] = '必须保留为草稿'
                modify(body, meta, preset)
            return modify_both

        for change, expected, fields in (
            (lambda body, meta, p: p['talents'].append('talent:unknown'), 'talent:unknown', {}),
            (lambda body, meta, p: meta['compositions']['late'].pop(0), '站位英雄', {}),
            (lambda body, meta, p: None, '概览实体类别无效', {'seasons': ['S2']}),
        ):
            with self.subTest(expected=expected), self.assertRaisesRegex(ValueError, expected):
                self.edit(change_body_and(change), **fields)
            self.assertEqual(json_store.load_record(self.root, 'lineup'), before)


    def test_unrelated_metadata_edit_retains_old_blank_preset_and_matchup_text(self):
        old = json_store.load_record(self.root, 'lineup')
        meta = old['body']['semantics']
        presets = meta['overview']['presets']
        presets.append({**deepcopy(presets[0]), 'id': 'other'})
        presets[0]['name'] = ''
        meta['matchups'] = [{'target': 'hero:1', 'text': ''}]
        with workspace.store_lock(self.root):
            json_store.save(self.root, [old])

        result = self.edit(lambda body, meta, p: meta['overview']['presets'][1].update(description='有效修改'))
        self.assertEqual(result['meta']['overview']['presets'][0]['name'], '')
        self.assertEqual(result['meta']['matchups'][0]['text'], '')
        with self.assertRaisesRegex(ValueError, '概览方案名称'):
            self.edit(lambda body, meta, p: p.update(name='  '))
        with self.assertRaisesRegex(ValueError, '针对策略需要正文'):
            self.edit(lambda body, meta, p: meta['matchups'][0].update(text='  '))

    def test_body_edit_rejects_an_unsafe_stored_composition_shape(self):
        old = json_store.load_record(self.root, 'lineup')
        old['body']['semantics']['compositions']['late'] = ''
        old['body']['semantics'].pop('overview')
        with workspace.store_lock(self.root):
            json_store.save(self.root, [old])
        before = json_store.load_record(self.root, 'lineup')
        body = deepcopy(before['body'])
        body['nodes'][-1]['value'] = '本次正文修改'
        with self.assertRaisesRegex(ValueError, '阶段组成无效'):
            json_store.edit(self.root, 'lineup', {'revision': before['metadata']['revision'], 'document': body})
        self.assertEqual(json_store.load_record(self.root, 'lineup'), before)


    def test_sync_resolution_rejects_changed_reference_and_preserves_pending_conflict(self):
        from knowledge_conflicts import create_request, get_group, is_blocked, resolve, write_request

        self.edit(lambda body, meta, p: (
            body['nodes'][-1].update(value='talent:keep'),
            p['talents'].__setitem__(1, {'$text': body['nodes'][-1]['id']})))
        old = json_store.load_record(self.root, 'lineup')
        base, incoming = deepcopy(old), deepcopy(old)
        base['body']['nodes'][-1]['value'] = '原始值'
        incoming['body']['nodes'][-1]['value'] = 'talent:new'
        write_request(self.root, create_request(base, old, incoming))
        group = get_group(self.root, 'lineup')
        decision, = group['conflicts']
        payload = {'revision': group['revision'], 'note_revision': group['note_revision'],
                   'choices': [{'conflict_id': decision['id'], 'action': 'manual', 'text': 'talent:unknown'}]}
        with self.assertRaisesRegex(ValueError, 'talent:unknown'):
            resolve(self.root, 'lineup', payload)
        self.assertTrue(is_blocked(self.root, 'lineup'))
        self.assertEqual(json_store.load_record(self.root, 'lineup'), old)
        payload['choices'][0]['text'] = 'talent:new'
        result = resolve(self.root, 'lineup', payload)
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:old', 'talent:new'])
        self.assertFalse(is_blocked(self.root, 'lineup'))

    def test_explicit_retirement_scopes_target_validation_but_ordinary_import_remains_strict(self):
        target = json_store.load_record(self.root, 'lineup')
        target['metadata']['entities'] = ['talent:old']
        source = deepcopy(target)
        source['metadata'].update(id='source', title='被合并阵容', path='knowledge/lineups/被合并阵容.json')
        source['body']['nodes'][0]['title'] = '被合并阵容'
        with workspace.store_lock(self.root):
            json_store.save(self.root, [target, source])
        target = json_store.load_record(self.root, 'lineup')
        source = json_store.load_record(self.root, 'source')
        retire = {'source': {'target': 'lineup', 'revision': source['metadata']['revision']}}
        candidate = deepcopy(target)
        preset = candidate['body']['semantics']['overview']['presets'][0]
        preset['description'] = '整合后的说明'
        with self.assertRaisesRegex(ValueError, 'talent:old'):
            json_store.commit(self.root, [candidate])
        preset['talents'].append('talent:unknown')
        with self.assertRaisesRegex(ValueError, 'talent:unknown'):
            json_store.commit(self.root, [candidate], retire=retire)
        self.assertEqual(json_store.load_record(self.root, 'lineup'), target)
        self.assertEqual(json_store.load_record(self.root, 'source'), source)

        preset['talents'].pop()
        json_store.commit(self.root, [candidate], retire=retire)
        saved = json_store.load_record(self.root, 'lineup')
        self.assertEqual(saved['metadata']['entities'], ['talent:old'])
        self.assertEqual(saved['body']['semantics']['overview']['presets'][0]['description'], '整合后的说明')
        self.assertIsNone(json_store.load_record(self.root, 'source'))


    def test_removing_variant_checks_both_preset_binding_and_route(self):
        def create_variant(body, meta, preset):
            meta['late_variants'] = [{
                'id': 'variant', 'name': '后期组合', 'condition': '',
                'members': deepcopy(meta['compositions']['late']),
                'core_heroes': [], 'required_factions': [], 'ban_conditions': [],
                'ban_combinations': [], 'claim_refs': [],
            }]
            preset['variant_id'] = 'variant'
            meta['operation_routes'] = [{
                'id': 'route', 'name': '运营路线', 'condition': '', 'advantages': '',
                'risks': '', 'transition': '', 'claim_refs': [],
                'phases': {'early': [], 'middle': [], 'late': []}, 'variant_ids': ['variant'],
            }]
        self.edit(create_variant)
        before = json_store.load_record(self.root, 'lineup')
        with self.assertRaisesRegex(ValueError, '已删除组合的概览绑定.*variant'):
            self.edit(lambda body, meta, p: meta['late_variants'].clear())
        self.assertEqual(json_store.load_record(self.root, 'lineup'), before)

        def remove_variant(body, meta, preset):
            preset['variant_id'] = ''
            meta['late_variants'].clear()
        with self.assertRaisesRegex(ValueError, '运营节奏引用了不存在的后期组合.*variant'):
            self.edit(remove_variant)
        self.assertEqual(json_store.load_record(self.root, 'lineup'), before)

        def unbind_and_remove(body, meta, preset):
            remove_variant(body, meta, preset)
            meta['operation_routes'][0]['variant_ids'].clear()
        result = self.edit(unbind_and_remove)
        self.assertEqual(result['meta']['late_variants'], [])
        self.assertEqual(result['meta']['overview']['presets'][0]['talents'], ['talent:old', 'talent:keep'])


if __name__=='__main__':unittest.main()
