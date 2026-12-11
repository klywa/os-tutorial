"""Template domain tests use isolated real catalog files and transactions."""
from copy import deepcopy
import importlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'frontend'), str(ROOT/'.codex/skills/wanxiangqi-knowledge/scripts')]
import json_store
from workspace import Conflict
try:
    import templates_store as store
except ModuleNotFoundError:
    store = None


def event():
    return {'id':'custom','name':'自定义', 'parameters':[
        {'id':'p-card','key':'card','name':'卡牌','type':'entity','entity_categories':['heroes']},
        {'id':'p-count','key':'count','name':'数量','type':'number','min':0,'max':10},
        {'id':'p-text','key':'stage','name':'阶段','type':'text','suggestions':['前期','后期']},
        {'id':'p-bool','key':'ready','name':'就绪','type':'boolean'}]}


def group(gid='g1'):
    return {'id':gid,'name':'买牌提醒','event_id':'custom',
        'scope':{'player_id':'player:1','lineup_note_id':'lineup1'},
        'conditions':[{'id':'c1','parameter_key':'card','operator':'eq','value':{'id':'card:1','name':'英雄甲'}}],
        'utterances':[{'id':'u1','text':'买下{card}，{{数量}}：{count}'}],
        'related_entities':[]}


def put(kind, value):
    return {'kind':kind,'action':'put','id':value['id'],'value':value}


class TemplateTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(store, 'template persistence domain is not implemented')
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'temp')
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.catalog=[{'id':'card:1','name':'英雄甲','category':'heroes','description':'旧技能','retrieved_at':'old','image_url':'old.png'},
                      {'id':'card:2','name':'英雄乙','category':'heroes','description':'乙技能'}]
        self.write('entities/heroes.json',self.catalog)
        self.write('entities/players.json',[{'id':'player:1','name':'棋手甲','category':'players','description':'棋手技能'},
                                          {'id':'player:2','name':'棋手乙','category':'players'}])
        self.write('knowledge/index.meta.json',{'notes':[{'id':'lineup1','type':'lineup','player_id':'player:1','title':'阵容'}]})

    def write(self,path,value):
        target=self.root/path;target.parent.mkdir(parents=True,exist_ok=True)
        target.write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')

    def saved(self):
        return store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',event()),put('group',group())])

    def files(self):
        return {p.relative_to(self.root).as_posix():p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def test_manual_edits_preserve_unrelated_legacy_fields_and_rows(self):
        self.saved()
        legacy=group()
        legacy.update(explanation='旧' * 301, tags=['重复','重复'])
        legacy['utterances'].append({'id':'old','text':'遗留 {missing}', 'fixed':True})
        self.write('templates/groups/g1.json',legacy)
        before=store.snapshot(self.root)
        edited=deepcopy(legacy)
        edited['utterances'][0]['text']='新话术 {count}'
        saved=store.apply(self.root,before['revision'],[put('group',edited)])
        self.assertEqual(json_store.read(self.root/'templates/groups/g1.json'),edited)
        for field, bad in [('utterances',[{'id':'u1','text':'{new_missing}'},legacy['utterances'][1]]),
                           ('related_entities',[{'id':'missing','name':'缺失'}])]:
            with self.assertRaises(ValueError):
                store.apply(self.root,saved['revision'],[put('group',{**edited,field:bad})])
        with self.assertRaises(Conflict):
            store.apply(self.root,saved['revision'],[put('group',{**edited,'utterances':edited['utterances'][:1]})])
        with self.assertRaises(Conflict):
            store.apply(self.root,before['revision'],[put('group',edited)])

    def test_converting_legacy_scalar_version_to_a_selection_keeps_its_member(self):
        self.saved()
        legacy={**group(),'version':'retired'}
        self.write('templates/groups/g1.json',legacy)
        edited={**legacy,'version':['retired','S2']}
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',edited)])
        self.assertEqual(saved['groups'][0],edited)
        self.assertEqual(len(store.refresh_published(self.root,season='S2')['groups']),1)
        with self.assertRaises(ValueError):
            store.apply(self.root,saved['revision'],[put('group',{**edited,'version':['retired','other']})])

    def test_adding_a_range_member_preserves_old_invalid_entries(self):
        self.saved()
        legacy={**group(),'version':['S1','old-season'],'mode':['普通','']}
        self.write('templates/groups/g1.json',legacy)
        for key, member, invalid in [('mode','娱乐',' '),('version','S2','S3')]:
            edited={**legacy,key:[*legacy[key],member]}
            saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',edited)])
            self.assertEqual(saved['groups'][0],edited)
            self.assertEqual(len(json_store.read(self.root/store.PUBLISHED)['groups']),1)
            filtered=store.refresh_published(self.root,season='S2' if key=='version' else 'S1',mode='娱乐')
            self.assertEqual(len(filtered['groups']),1)
            with self.assertRaises(ValueError):
                store.apply(self.root,saved['revision'],[put('group',{**edited,key:[*edited[key],invalid]})])
            legacy=edited

    def test_event_edit_ignores_an_already_malformed_unrelated_placeholder(self):
        self.saved()
        legacy=group()
        legacy['utterances'].append({'id':'old','text':'旧稿 {'})
        self.write('templates/groups/g1.json',legacy)
        definition=event()
        definition['parameters'][3]['type']='text'
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',definition)])
        self.assertEqual(saved['groups'][0],legacy)

    def test_new_lineup_reference_must_resolve_before_editor_converts_to_name(self):
        saved=self.saved()
        for scope in ({'player_id':'player:1','lineup_note_id':'absent'},
                      {'player_id':'player:2','lineup_note_id':'lineup1'}):
            with self.subTest(scope=scope),self.assertRaisesRegex(ValueError,'阵容'):
                store.apply(self.root,saved['revision'],[put('group',{**group(),'scope':scope})],editor=True)
        self.assertEqual(store.snapshot(self.root)['revision'],saved['revision'])

    def test_implicit_keyed_upgrade_keeps_old_version_when_unchanged_line_cannot_migrate(self):
        current=store.snapshot(self.root)
        event_id=next(e['id'] for e in current['events'] if e['name']=='解释为何棋手升级')
        legacy={**group(),'event_id':event_id,'conditions':[], 'scope':{'player_id':None,'lineup_note_id':None},
                'expression':'','syntax_version':'0.4','extra_key':'5','utterances':[{'id':'old','text':'{{unknown}}'}]}
        self.write('templates/groups/g1.json',legacy)
        changed={**legacy,'expression':'我方.等级 > 2'}
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',changed)])
        self.assertEqual(saved['groups'][0],changed)
        with self.assertRaises(ValueError):
            store.apply(self.root,saved['revision'],[put('group',{**changed,'syntax_version':'0.5'})])
        for invalid_text in (' ', 'a' * 100001):
            with self.subTest(length=len(invalid_text)):
                self.write('templates/groups/g1.json',{**legacy,'utterances':[{'id':'old','text':invalid_text}]})
                state=store.snapshot(self.root)
                edited={**state['groups'][0],'expression':'我方.等级 > 2'}
                updated=store.apply(self.root,state['revision'],[put('group',edited)])
                self.assertEqual(updated['groups'][0]['syntax_version'],'0.4')

    def test_edited_utterance_cannot_use_a_parameter_omitted_from_the_runtime_catalog(self):
        self.saved()
        definition=event()
        definition['parameters'].append({'id':'retired','key':'bad','type':'retired','name':'历史参数'})
        self.write('templates/events/custom.json',definition)
        legacy=group()
        legacy['utterances'].append({'id':'old','text':'{bad}'})
        self.write('templates/groups/g1.json',legacy)
        state=store.snapshot(self.root)
        for utterance in ('原有文本可以保留','新引用 {bad}'):
            edited={**legacy,'utterances':[{'id':'u1','text':utterance},legacy['utterances'][1]]}
            if '{bad}' in utterance:
                with self.assertRaisesRegex(ValueError,'话术引用'):
                    store.apply(self.root,state['revision'],[put('group',edited)])
            else:
                state=store.apply(self.root,state['revision'],[put('group',edited)])
                self.assertEqual(state['groups'][0]['utterances'][1],legacy['utterances'][1])

    def test_retain_old_reference_members_while_editing_the_same_list(self):
        self.saved()
        ref={'id':'card:1','name':'英雄甲'}
        legacy={**group(),'related_entities':[ref,ref]}
        self.write('templates/groups/g1.json',legacy)
        edited={**legacy,'related_entities':[ref,ref,{'id':'card:2','name':'英雄乙'}]}
        state=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',edited)])
        self.assertEqual(state['groups'][0],edited)
        with self.assertRaisesRegex(ValueError,'重复'):
            store.apply(self.root,state['revision'],[put('group',{**edited,'related_entities':[*edited['related_entities'],ref]})])

    def test_add_entity_category_without_rechecking_unrelated_retired_category(self):
        self.saved()
        original=event()
        original['parameters'][0]['entity_categories'].append('old-category')
        self.write('templates/events/custom.json',original)
        edited=deepcopy(original)
        edited['parameters'][0]['entity_categories'].append('equipment')
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',edited)])
        self.assertEqual(json_store.read(self.root/'templates/events/custom.json'),edited)
        edited['parameters'][0]['entity_categories'].append('new-invalid')
        with self.assertRaisesRegex(ValueError,'类别'):
            store.apply(self.root,saved['revision'],[put('event',edited)])

    def test_repair_legacy_expression_despite_an_unrelated_unbound_slot(self):
        self.saved()
        legacy={**group(),'expression':'in @','utterances':[{'id':'line','text':'{unused}'}]}
        self.write('templates/groups/g1.json',legacy)
        edited={**legacy,'expression':'count > 0'}
        state=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',edited)])
        self.assertEqual(state['groups'][0],edited)

    def test_new_declarative_priority_requires_expression_on_legacy_selector(self):
        state=self.saved()
        with self.assertRaisesRegex(ValueError,'条件文本'):
            store.apply(self.root,state['revision'],[put('group',{**group(),'priority':1})])
        self.assertEqual(store.snapshot(self.root)['revision'],state['revision'])

    def test_retired_suggestion_authorizes_only_its_existing_occurrence(self):
        definition=event()
        ref={'id':'card:1','name':'英雄甲'}
        definition['parameters'][0]['suggestions']=[ref]
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',definition)])
        self.write('entities/heroes.json',self.catalog[1:])
        definition['parameters'][0]['suggestions'].append(ref)
        with self.assertRaisesRegex(ValueError,'未知实体'):
            store.apply(self.root,saved['revision'],[put('event',definition)])
        self.assertEqual(store.snapshot(self.root)['revision'],saved['revision'])

    def test_event_signature_only_checks_bound_conditions_and_placeholders(self):
        self.saved()
        legacy=group()
        legacy['utterances'].append({'id':'old','text':'{missing}'})
        legacy['conditions'].append({'id':'range','parameter_key':'count','operator':'gt','value':1})
        self.write('templates/groups/g1.json',legacy)
        definition=event()
        definition['parameters'][0]['name']='新卡牌名'
        definition['parameters'][2]['type']='boolean'
        definition['parameters'][2].pop('suggestions')
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',definition)])
        self.assertEqual(saved['groups'][0],legacy)
        definition['parameters'][1].update(type='text')
        for k in ['min','max']:definition['parameters'][1].pop(k)
        with self.assertRaisesRegex(ValueError,'比较'):
            store.apply(self.root,saved['revision'],[put('event',definition)])
        self.assertEqual(store.snapshot(self.root)['revision'],saved['revision'])

    def test_edit_keeps_keyed_rule_and_publishes_only_usable_groups(self):
        current=store.snapshot(self.root)
        definition=next(e for e in current['events'] if e['name']=='解释为何棋手升级')
        legacy={**group(),'event_id':definition['id'],'conditions':[], 'scope':{'player_id':None,'lineup_note_id':None},
                'expression':'','syntax_version':'0.4','extra_key':'5','utterances':[{'id':'line','text':'旧话术'}]}
        self.write('templates/groups/g1.json',legacy)
        invalid={**legacy,'id':'invalid','expression':'('}
        self.write('templates/groups/invalid.json',invalid)
        value={**legacy,'utterances':[{'id':'line','text':'新话术'}]}
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('group',value)])
        self.assertEqual(saved['groups'],[value,invalid])
        published=json_store.read(self.root/store.PUBLISHED)
        self.assertEqual([row['id'] for row in published['解释事件'][definition['name']]['5']],['g1'])

    def test_authoring_import_merges_rules_and_numbers_groups(self):
        event_name='解释为何棋手升级'
        def row(uid, expr, text, **extra):
            return {'id':uid,'event_name':event_name,'syntax_version':'0.5','extra_key':'5','expression':expr,
                    'utterances':[{'id':uid+'-line','text':text}],'condition_description':'五级时核对局面。',**extra}
        document={'kind':'speech-template-library','schema_version':3,'events':[], 'groups':[
            row('a','我方.等级 >= 4 and 我方.阵容名称 == "整备日落海"','第一句。',name='旧名'),
            row('b','(我方.阵容名称 == "整备日落海") and 我方.等级 >= 4','第二句。'),
            row('c','我方.等级 >= 3','第三句。')]}
        preview=store.preview_import(self.root,document,content_only=True)
        self.assertEqual(preview['errors'],[])
        values=[change['value'] for change in preview['changes']]
        self.assertEqual([item['name'] for item in values], [event_name+' · 5 · 01',event_name+' · 5 · 02'])
        self.assertEqual(len(values[0]['utterances']),2)
        store.apply(self.root,preview['revision'],preview['changes'])
        self.assertEqual(store.preview_import(self.root,document,content_only=True)['changes'],[])

    def test_editor_content_detaches_lineup_and_exports_without_note(self):
        saved=self.saved()
        fixed=store.set_utterance_fixed(self.root,saved['revision'],'g1','u1',True,'admin')
        self.assertEqual(fixed['groups'][0]['scope']['lineup_note_id'],'lineup1')
        edited={**fixed['groups'][0],'explanation':'人工补充说明'}
        result=store.apply(self.root,fixed['revision'],[put('group',edited)],editor=True)
        self.assertEqual(result['groups'][0]['scope'],{'player_id':'player:1','lineup_note_id':None,'lineup_name':'阵容'})
        self.write('knowledge/index.meta.json',{'notes':[]})
        exported=store.export_library(self.root,['g1'],rules_format=True,authoring=True)
        self.assertEqual(exported['groups'][0]['scope']['lineup_name'],'阵容')
        self.assertEqual(store.preview_import(self.root,exported)['errors'],[])

    def test_editor_missing_lineup_saves_content_and_holds_publication(self):
        saved=self.saved()
        self.write('knowledge/index.meta.json',{'notes':[]})
        edited={**saved['groups'][0],'explanation':'人工补充说明'}
        result=store.apply(self.root,saved['revision'],[put('group',edited)],editor=True)
        held=result['groups'][0]
        self.assertEqual(held['explanation'],'人工补充说明')
        self.assertEqual(held['scope']['lineup_note_id'],'lineup1')
        self.assertIn('阵容',held['publication_hold'])
        self.assertEqual(json_store.read(self.root/store.PUBLISHED)['groups'],[])
        changed={**held,'expression':'玩家.等级 >= 3'}
        result=store.apply(self.root,result['revision'],[put('group',changed)],editor=True)
        self.assertEqual(result['groups'][0]['publication_hold'],held['publication_hold'])
        changed['scope']={**changed['scope'],'lineup_note_id':None,'lineup_name':'新阵容'}
        result=store.apply(self.root,result['revision'],[put('group',changed)],editor=True)
        self.assertNotIn('publication_hold',result['groups'][0])

    def test_editing_rule_with_missing_note_requires_a_real_lineup_replacement(self):
        saved=self.saved()
        self.write('knowledge/index.meta.json',{'notes':[]})
        changed={**saved['groups'][0],'scope':{'player_id':'player:1','lineup_note_id':None},
                 'expression':'玩家.使用阵容 is "lineup1" and 玩家.等级 >= 3'}
        saved=store.apply(self.root,saved['revision'],[put('group',changed)],editor=True)
        self.assertIn('publication_hold',saved['groups'][0])
        changed['expression']='玩家.使用阵容 is "新阵容" and 玩家.等级 >= 3'
        saved=store.apply(self.root,saved['revision'],[put('group',changed)],editor=True)
        self.assertNotIn('publication_hold',saved['groups'][0])

    def test_editor_saves_lineup_expression_without_inferring_player(self):
        expression=('我方.阵容名称 == "整备日落海" and none(我方.场上英雄列表, .名称 == "海诺") '
                    'and none(我方.手牌列表, .名称 == "海诺")')
        self.write('knowledge/index.meta.json',{'notes':[
            {'id':'lineup1','type':'lineup','player_id':'player:1','title':'整备日落海-闹闹'}]})
        current=store.snapshot(self.root)
        definition=next(event for event in current['events'] if event['name']=='解释为何棋手升级')
        value={**group(),'event_id':definition['id'],'scope':{'player_id':None,'lineup_note_id':None},'conditions':[],
               'syntax_version':'0.5','extra_key':'5','expression':expression,
               'utterances':[{'id':'u1','text':'五级商店解锁海诺。'}]}
        saved=store.apply(self.root,current['revision'],[put('group',value)],editor=True)
        self.assertEqual(saved['groups'][0]['scope'],value['scope'])
        self.assertEqual(saved['groups'][0]['expression'],expression)
        runtime=json_store.read(self.root/store.PUBLISHED)['解释事件'][definition['name']]['5'][0]
        self.assertEqual(runtime['expression'],expression)

    def test_fixed_utterance_protects_identity_and_text_on_all_normal_writes(self):
        saved = self.saved()
        fixed = store.set_utterance_fixed(self.root, saved['revision'], 'g1', 'u1', True, 'admin')
        original = fixed['groups'][0]['utterances'][0]
        self.assertTrue(original['fixed'])
        changed = deepcopy(fixed['groups'][0])
        changed['utterances'][0]['text'] = '改写固定句'
        with self.assertRaises(Conflict):
            store.preview_changes(self.root, fixed['revision'], [put('group', changed)])
        with self.assertRaises(Conflict):
            store.apply(self.root, fixed['revision'], [{'kind':'group','id':'g1','action':'delete'}])
        changed['utterances'][0] = {**original, 'ignored':True}
        with self.assertRaises(Conflict):
            store.apply(self.root, fixed['revision'], [put('group', changed)])
        with self.assertRaises(Conflict):
            store.apply(self.root, fixed['revision'], [put('group', group())])
        unfixed = store.set_utterance_fixed(self.root, fixed['revision'], 'g1', 'u1', False, 'admin')
        changed = deepcopy(unfixed['groups'][0])
        changed['utterances'][0]['text'] = '解固定后编辑'
        changed['utterances'][0]['ignored'] = True
        self.assertEqual(store.apply(self.root, unfixed['revision'], [put('group', changed)])['groups'][0], changed)

    def test_import_preserves_fixed_rows_and_reports_them(self):
        saved = self.saved()
        store.set_utterance_fixed(self.root, saved['revision'], 'g1', 'u1', True, 'admin')
        for rules_format in (False, True):
            document = store.export_library(self.root, ['g1'], rules_format=rules_format)
            document['groups'][0]['utterances'] = ['新话术']
            preview = store.preview_import(self.root, document)
            self.assertEqual(preview['errors'], [])
            self.assertEqual(preview['preserved_fixed'][0]['utterance_id'], 'u1')
            rows = preview['changes'][0]['value']['utterances']
            self.assertEqual([(r['id'],r['text']) for r in rows if r.get('fixed')], [('u1',group()['utterances'][0]['text'])])
            self.assertIn('新话术', [r['text'] for r in rows])

    def test_seed_and_preview_do_not_write_and_cover_all_event_families(self):
        before=self.files(); snap=store.snapshot(self.root)
        self.assertEqual(len([e for e in snap['events'] if e['id'].startswith('os_')]),24)
        self.assertIn('auction_start',{x['id'] for x in snap['events']})
        preview=store.preview_import(self.root,{'kind':'speech-template-library','schema_version':1,'events':[event()],'groups':[group()]})
        self.assertEqual(preview['errors'],[])
        self.assertEqual(len(preview['changes']),2)
        self.assertEqual(self.files(),before)

    def test_export_round_trip_is_portable_filtered_and_import_does_not_delete(self):
        saved=self.saved(); other=group('g2');other['name']='同名不合并'
        store.apply(self.root,saved['revision'],[put('group',other)])
        doc=store.export_library(self.root,['g1'])
        self.assertEqual(set(doc),{'kind','schema_version','events','groups'})
        self.assertEqual([x['id'] for x in doc['events']],['custom'])
        self.assertEqual([x['id'] for x in doc['groups']],['g1'])
        preview=store.preview_import(self.root,doc)
        self.assertEqual(preview['errors'],[])
        self.assertEqual(preview['changes'],[])
        self.assertEqual(len(store.snapshot(self.root)['groups']),2)

    def test_exports_omit_ignored_records_and_reimport_keeps_them(self):
        saved = self.saved()
        active = group()
        first = active['utterances'][0]
        first['ignored'] = True
        active['utterances'].append({'id': 'active', 'text': '正常话术'})
        ignored_group = group('g2')
        ignored_group.update(name='忽略整组', ignored=True)
        ignored_lines = group('g3')
        ignored_lines['name'] = '忽略全部话术'
        for row in ignored_lines['utterances']:
            row['ignored'] = True
        store.apply(self.root, saved['revision'], [
            put('group', active), put('group', ignored_group), put('group', ignored_lines),
        ])
        for rules_format in (False, True):
            exported = store.export_library(self.root, ['g1', 'g2', 'g3'], rules_format=rules_format)
            self.assertEqual([row['utterances'] for row in exported['groups']], [['正常话术']])
            preview = store.preview_import(self.root, exported)
            self.assertEqual(preview['errors'], [])
            surviving = next((row['value'] for row in preview['changes'] if row['kind'] == 'group'), active)
            self.assertEqual(surviving['utterances'], active['utterances'])
        published = store.refresh_published(self.root)
        self.assertEqual([row['utterances'] for row in published['groups']], [['正常话术']])
        self.assertEqual(len(store.snapshot(self.root)['groups']), 3)

    def test_atomic_reject_and_stale_revision_never_overwrite(self):
        saved=self.saved();bad=group();bad['utterances'][0]['text']='{unknown}'
        before=self.files()
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',bad),{'kind':'event','action':'delete','id':'custom'}])
        self.assertEqual(self.files(),before)
        changed=group();changed['name']='新名字'
        newer=store.apply(self.root,saved['revision'],[put('group',changed)])
        with self.assertRaises(Conflict):store.apply(self.root,saved['revision'],[put('group',group())])
        self.assertEqual(store.snapshot(self.root)['revision'],newer['revision'])

    def test_noop_preserves_revision_and_tombstone_prevents_seed_resurrection(self):
        saved=self.saved();same=store.apply(self.root,saved['revision'],[put('group',group())])
        self.assertEqual(saved['revision'],same['revision'])
        deleted=store.apply(self.root,same['revision'],[{'kind':'event','action':'delete','id':'auction_start'}])
        self.assertNotIn('auction_start',{x['id'] for x in deleted['events']})
        self.assertNotIn('auction_start',{x['id'] for x in store.snapshot(self.root)['events']})
        meta=json_store.read(self.root/'templates/library.meta.json')
        self.assertIn('auction_start',meta['tombstones']['event'])
        self.assertTrue(any({'kind':'event','action':'delete','id':'auction_start'} in entry['changes']
                            for entry in store.review_history(self.root)))

    def test_definition_change_validates_all_dependents(self):
        saved=self.saved();changed=event();changed['parameters']=[p for p in changed['parameters'] if p['key']!='card']
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('event',changed)])
        changed=event();changed['parameters'][1]['type']='text'
        bad=group();bad['conditions']=[{'id':'numeric','parameter_key':'count','operator':'gte','value':3}]
        saved=store.apply(self.root,saved['revision'],[put('group',bad)])
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('event',changed)])

    def test_strict_types_categories_placeholders_scope_and_duplicate_ids(self):
        saved=self.saved()
        mutations=[
            lambda g:g['conditions'][0].update(value={'id':'missing','name':'不存在'}),
            lambda g:g['conditions'][0].update(value={'id':'player:1','name':'错类'}),
            lambda g:g['conditions'][0].update(parameter_key='ready',value=1),
            lambda g:g['conditions'][0].update(parameter_key='count',value=True),
            lambda g:g['conditions'][0].update(parameter_key='count',operator='between',value=[4,2]),
            lambda g:g['scope'].update(player_id='player:2'),
            lambda g:g['scope'].update(lineup_note_id='missing'),
            lambda g:g['utterances'][0].update(text='未闭合{card'),
            lambda g:g['utterances'][0].update(text='多余card}'),
            lambda g:g['utterances'][0].update(text='   '),
            lambda g:g['utterances'].append(deepcopy(g['utterances'][0])),
            lambda g:g.update(private_notes='private')]
        for change in mutations:
            with self.subTest(change=change):
                bad=group();change(bad)
                with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',bad)])

    def test_number_hints_are_soft_and_all_numeric_operators_work(self):
        saved=self.saved()
        for op,value in [('eq',20),('ne',20),('gt',20),('gte',20),('lt',20),('lte',20),('between',[-50,50])]:
            g=group();g['conditions']=[{'id':'c1','parameter_key':'count','operator':op,'value':value}]
            saved=store.apply(self.root,saved['revision'],[put('group',g)])
            self.assertEqual(saved['groups'][0]['conditions'][0]['value'],value)

    def test_import_generates_missing_ids_preserves_same_names_and_rejects_metadata(self):
        self.saved();doc={'kind':'speech-template-library','schema_version':1,'events':[event()],'groups':[group()]};del doc['groups'][0]['id']
        del doc['groups'][0]['conditions'][0]['id'];del doc['groups'][0]['utterances'][0]['id']
        preview=store.preview_import(self.root,doc)
        self.assertEqual(preview['errors'],[])
        created=next(c['value'] for c in preview['changes'] if c['kind']=='group')
        self.assertNotEqual(created['id'],'g1');self.assertTrue(created['conditions'][0]['id'])
        doc['groups'][0]['_baseline']={}
        self.assertTrue(store.preview_import(self.root,doc)['errors'])
        doc=store.export_library(self.root);doc['groups'].append(deepcopy(doc['groups'][0]))
        self.assertTrue(store.preview_import(self.root,doc)['errors'])

    def test_v3_export_keeps_ids_for_same_name_in_different_modes(self):
        saved = self.saved()
        tournament = {**group(), "mode": "万象大赛"}
        quick = {**group(), "id": "g2", "mode": "万象速决"}
        store.apply(self.root, saved["revision"], [put("group", tournament), put("group", quick)])
        exported = store.export_library(self.root, rules_format=True)
        self.assertEqual({row["id"] for row in exported["groups"]}, {"g1", "g2"})

    def test_preview_changes_does_not_write_or_confirm_warning(self):
        saved=self.saved();before=self.files();g=group();g['name']='预览'
        projected=store.preview_changes(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(projected['groups'][0]['name'],'预览');self.assertEqual(before,self.files())

    def test_semantic_warning_ignores_media_time_and_content_save_does_not_ack(self):
        saved=self.saved();self.assertEqual(store.warnings(self.root),[])
        self.catalog[0].update(image_url='new.png',retrieved_at='new')
        self.write('entities/heroes.json',self.catalog)
        self.assertEqual(store.warnings(self.root),[])
        self.catalog[0]['description']='新技能';self.write('entities/heroes.json',self.catalog)
        warning=store.warnings(self.root)[0]
        self.assertEqual(warning['group_id'],'g1');self.assertEqual(warning['entities'][0]['id'],'card:1')
        g=group();g['name']='改名'
        store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertTrue(store.warnings(self.root))
        with self.assertRaises(Conflict):store.confirm_warning(self.root,'g1',warning['revision'],'admin')
        warning=store.warnings(self.root)[0]
        store.confirm_warning(self.root,'g1',warning['revision'],'admin')
        self.assertEqual(store.warnings(self.root),[])

    def test_stale_entity_confirmation_keeps_new_changes(self):
        self.saved();self.catalog[0]['description']='一改';self.write('entities/heroes.json',self.catalog)
        warning=store.warnings(self.root)[0]
        self.catalog[0]['description']='二改';self.write('entities/heroes.json',self.catalog)
        with self.assertRaises(Conflict):store.confirm_warning(self.root,'g1',warning['revision'],'admin')
        self.assertTrue(store.warnings(self.root))

    def test_partial_catalog_failure_does_not_fake_removal_but_known_deletion_warns(self):
        self.saved();self.write('entities/heroes.json',{'error':'fetch failed'})
        self.assertEqual(store.warnings(self.root),[])
        self.write('entities/heroes.json',[self.catalog[1]])
        warning=store.warnings(self.root)[0]
        self.assertIsNone(warning['entities'][0]['after'])

    def test_automatic_player_and_manual_links_create_baselines(self):
        g=group();g['related_entities']=[{'id':'card:2','name':'英雄乙'}]
        store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',event()),put('group',g)])
        players=json_store.read(self.root/'entities/players.json');players[0]['description']='改棋手'
        self.write('entities/players.json',players)
        self.assertEqual(store.warnings(self.root)[0]['entities'][0]['id'],'player:1')

    def test_journal_recovers_committed_after_image_after_interrupted_file_replace(self):
        saved=self.saved();g=group();g['name']='恢复后的名字'
        original=json_store.write_file
        def fail(path,value):
            if Path(path).as_posix().endswith('/templates/groups/g1.json'):raise OSError('simulated power loss')
            return original(path,value)
        with patch.object(json_store,'write_file',side_effect=fail):
            with self.assertRaises(OSError):store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertTrue((self.root/'raw/templates/pending.json').is_file())
        recovered=store.snapshot(self.root)
        self.assertEqual(recovered['groups'][0]['name'],'恢复后的名字')
        self.assertFalse((self.root/'raw/templates/pending.json').exists())

    def test_published_catalog_fallback_validates_entity_references(self):
        (self.root/'entities/heroes.json').unlink()
        self.write('website-data/cards.json',self.catalog)
        self.assertEqual(len(self.saved()['groups']),1)

    def test_auxiliary_resolution_receipt_commits_with_canonical_batch(self):
        saved=self.saved();before,meta=store._load(self.root)
        after=deepcopy(before);after['groups'][0]['name']='冲突已解决'
        receipt='templates/resolutions/'+'a'*64+'.json'
        from workspace import store_lock
        original=json_store.write_file
        def fail(path,value):
            if Path(path).as_posix().endswith(receipt):raise OSError('resolution interrupted')
            return original(path,value)
        with store_lock(self.root):
            with patch.object(json_store,'write_file',side_effect=fail):
                with self.assertRaises(OSError):
                    store._commit(self.root,before,after,meta,'admin',[],extra_writes={receipt:{'id':'resolution'}})
        self.assertTrue((self.root/'raw/templates/pending.json').exists())
        recovered=store.snapshot(self.root)
        self.assertEqual(recovered['groups'][0]['name'],'冲突已解决')
        self.assertEqual(json_store.read(self.root/receipt),{'id':'resolution'})

    def test_effective_catalog_override_is_used_for_validation_and_baseline(self):
        effective=deepcopy(self.catalog)
        effective[0]['description']='网站更新技能'
        effective+=json_store.read(self.root/'entities/players.json')
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',event()),put('group',group())],entities=effective)
        self.assertEqual(store.warnings(self.root,effective),[])
        self.assertTrue(store.warnings(self.root))
        effective[0]['description']='网站再次更新'
        warning=store.warnings(self.root,effective)[0]
        store.confirm_warning(self.root,'g1',warning['revision'],entities=effective)
        self.assertEqual(store.warnings(self.root,effective),[])

    def test_incomplete_effective_catalog_does_not_report_false_deletion(self):
        self.saved()
        players=json_store.read(self.root/'entities/players.json')
        incomplete={'items':players,'complete_categories':['players']}
        self.assertEqual(store.warnings(self.root,incomplete),[])
        complete={'items':players,'complete_categories':['players','heroes']}
        self.assertIsNone(store.warnings(self.root,complete)[0]['entities'][0]['after'])

    def test_malformed_untrusted_changes_raise_value_error_without_writing(self):
        saved=self.saved();before=self.files()
        malformed=[None,{},['bad'],[None],[{'kind':[],'id':'g1','action':'put','value':group()}],
                   [{'kind':'group','id':{},'action':'delete'}],
                   [{'kind':'group','id':'g1','action':{},'value':group()}]]
        for changes in malformed:
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],changes)
                self.assertEqual(self.files(),before)

    def test_nonfinite_numbers_rejected_but_large_finite_integer_is_valid(self):
        saved=self.saved()
        g=group();g['conditions']=[{'id':'c1','parameter_key':'count','operator':'eq','value':10**400}]
        result=store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(result['groups'][0]['conditions'][0]['value'],10**400)
        for invalid in (float('inf'),float('nan'),float('-inf')):
            g['conditions'][0]['value']=invalid
            with self.assertRaises(ValueError):store.apply(self.root,result['revision'],[put('group',g)])

    def test_retired_entity_does_not_block_other_groups_or_incremental_repair(self):
        saved=self.saved();saved=store.apply(self.root,saved['revision'],[put('group',group('g2'))])
        self.write('entities/heroes.json',[self.catalog[1]])
        g=group();g['name']='只改名字'
        saved=store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(saved['groups'][0]['name'],'只改名字')
        # Repair g1 while g2 still references the retired card.
        g['conditions'][0]['value']={'id':'card:2','name':'英雄乙'}
        saved=store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(saved['groups'][1]['conditions'][0]['value']['id'],'card:1')
        store.validate(self.root,saved['events'],saved['groups'])
        # A removed old association cannot later be reintroduced as unknown.
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',group())])
        saved=store.apply(self.root,saved['revision'],[{'kind':'group','action':'delete','id':'g2'}])
        self.assertEqual([g['id'] for g in saved['groups']],['g1'])

    def test_retired_association_archive_survives_confirmation_and_rejects_new_links(self):
        saved=self.saved();self.write('entities/heroes.json',[self.catalog[1]])
        warning=store.warnings(self.root)[0]
        store.confirm_warning(self.root,'g1',warning['revision'])
        saved=store.snapshot(self.root);g=group();g['name']='已确认后修改'
        saved=store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(store.warnings(self.root),[])
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',group('new'))])
        bad=deepcopy(g);bad['related_entities']=[{'id':'unseen','name':'从未存在'}]
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',bad)])
        preview=store.preview_import(self.root,store.export_library(self.root,['g1']))
        self.assertEqual(preview['errors'],[])
        self.assertEqual(preview['changes'],[])

    def test_retired_player_scope_remains_maintainable_only_on_existing_group(self):
        self.saved();self.write('entities/players.json',[])
        saved=store.snapshot(self.root);g=group();g['name']='棋手已移除'
        saved=store.apply(self.root,saved['revision'],[put('group',g)])
        self.assertEqual(saved['groups'][0]['scope']['player_id'],'player:1')
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('group',group('new'))])

    def test_legacy_baseline_is_archived_before_deletion_confirmation(self):
        self.saved();meta=json_store.read(self.root/'templates/library.meta.json')
        del meta['entity_archive'];self.write('templates/library.meta.json',meta)
        self.write('entities/heroes.json',[self.catalog[1]])
        warning=store.warnings(self.root)[0]
        store.confirm_warning(self.root,'g1',warning['revision'])
        saved=store.snapshot(self.root);g=group();g['name']='旧库确认后编辑'
        self.assertEqual(store.apply(self.root,saved['revision'],[put('group',g)])['groups'][0]['name'],'旧库确认后编辑')

    def test_retired_suggestions_only_trusted_in_original_event_parameter_slot(self):
        e=event();e['parameters'][0]['suggestions']=[{'id':'card:1','name':'英雄甲'}]
        saved=store.apply(self.root,store.snapshot(self.root)['revision'],[put('event',e)])
        self.write('entities/heroes.json',[self.catalog[1]])
        e['name']='旧建议仍可维护'
        saved=store.apply(self.root,saved['revision'],[put('event',e)])
        store.validate(self.root,saved['events'],saved['groups'])
        new=deepcopy(e);new['id']='another'
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('event',new)])
        new=deepcopy(e);new['parameters'][0]['id']='different-slot'
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('event',new)])
        e['parameters'][0]['suggestions']=[]
        saved=store.apply(self.root,saved['revision'],[put('event',e)])
        e['parameters'][0]['suggestions']=[{'id':'card:1','name':'英雄甲'}]
        with self.assertRaises(ValueError):store.apply(self.root,saved['revision'],[put('event',e)])

    def test_builtin_sidebar_follows_requested_event_order_and_categories(self):
        snap=store.snapshot(self.root)
        self.assertEqual([e['name'] for e in snap['events'][:3]],['解释为何购买英雄','解释为何上阵英雄','解释为何合成英雄'])
        self.assertEqual(list(dict.fromkeys(e['category'] for e in snap['events'])),
                         ['解释类','针对与提醒'])
        saved=self.saved()
        self.assertEqual(saved['revision'],store.snapshot(self.root)['revision'])
        self.assertEqual(saved['events'][0]['name'],'解释为何购买英雄')


if __name__=='__main__':unittest.main()
