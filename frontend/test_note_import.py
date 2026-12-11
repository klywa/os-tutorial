from copy import deepcopy
import json
from types import SimpleNamespace
from unittest.mock import patch

import test_proposals as fixture
import test_website as website
from edit_locks import EditLocks
from note_import import request
from workspace import Conflict


class NewNoteImportHttpTests(fixture.unittest.TestCase):
    call = website.PublicHttpTests.call

    def setUp(self):
        website.PublicHttpTests.setUp(self)
        fixture.json_store.initialize(self.root)
        self.config.write_text(json.dumps({'schema_version':2,'sessionSecret':'s'*48,'accounts':[
            {'username':'admin','password':'fixture','role':'admin'},
            {'username':'writer','password':'fixture','role':'annotator'},
        ]}),encoding='utf-8')
        self.http.sync = SimpleNamespace(status=lambda **kw:{'state':'synced'},enqueue=lambda **kw:{'state':'synced'})

    def test_only_admin_can_create_from_json(self):
        route='/os-tutorial/api/notes'
        title='导入权限测试'
        body={'schema_version':6,'nodes':[{'id':'title','type':'heading','title':title,'level':1},fixture.entry('intro')]}
        evidence={'source':'BV1D117zeEdh:p1','start':10,'end':20}
        document={'body':body,'metadata':{'claim_annotations':[
            {'id':'imported-claim','text_ref':'intro','kind':'mechanic','evidence':[evidence]},
        ]}}
        payload={'type':'other','title':title,'request_id':'note-import-permission','document':document}
        self.assertEqual(self.call(route,'POST',payload)[0],401)
        for user in ('writer','admin'):
            code, result, headers = self.call('/os-tutorial/api/auth/login','POST',{'username':user,'password':'fixture'})
            self.assertEqual(code,200,result)
            self.cookie=headers['Set-Cookie'].split(';')[0]
            status, note, _ = self.call(route,'POST',payload)
            self.assertEqual(status,403 if user=='writer' else 200,note)
        saved = fixture.json_store.load_record(self.root,note['id'])
        self.assertEqual(saved['body'],body)
        self.assertEqual(saved['metadata']['claim_annotations'][0]['evidence'],[evidence])


class NoteImportTests(fixture.unittest.TestCase):
    setUp = fixture.ProposalTests.setUp
    note = fixture.ProposalTests.note
    action = fixture.ProposalTests.action

    def test_create_from_single_note_preserves_nodes_and_evidence(self):
        body = deepcopy(self.note()['body'])
        evidence = {'source':'BV1cZpA66E98:p1','start':10,'end':20}
        pack = {'notes':[{'body':body,'metadata':{'id':'n','history':['old'],'manual_semantics':True,
                'claim_annotations':[{'id':'old-claim','text_ref':'a','kind':'mechanic','inference':False,
                                      'origin':'manual','evidence':[evidence]}]}}]}
        payload = {'type':'other','title':'导入笔记','request_id':'new-note-import','document':pack}
        with patch('json_store.check_evidence') as check:
            note = fixture.json_store.create(self.root,payload)
            check.assert_called_once_with(self.root,evidence,check_duration=True,allow_missing=True)
        saved = fixture.json_store.load_record(self.root,note['id'])
        self.assertNotEqual(note['id'],'n')
        self.assertEqual(saved['body']['nodes'][0],{**body['nodes'][0],'title':'导入笔记'})
        self.assertEqual(saved['body']['nodes'][1:],body['nodes'][1:])
        claim, = saved['metadata']['claim_annotations']
        self.assertEqual((claim['text_ref'],claim['evidence']),('a',[evidence]))
        self.assertNotIn('origin',claim)
        self.assertNotIn('manual_semantics',saved['metadata'])
        self.assertNotIn('history',saved['metadata'])
        self.assertEqual(fixture.json_store.create(self.root,payload)['id'],note['id'])
        with self.assertRaises(Conflict):
            fixture.json_store.create(self.root,{**payload,'request_id':'another-attempt'})
        with self.assertRaises(Conflict):
            fixture.json_store.create(self.root,{**payload,'document':body})

    def test_create_from_plain_body_and_failed_import_are_atomic(self):
        body = deepcopy(self.note()['body'])
        payload = {'type':'other','title':'导入正文','request_id':'new-body-import','document':body}
        for invalid in ({**body,'schema_version':5},{**body,'semantics':{'overview':{'$text':'absent'}}},
                        {'notes':[{'body':body},{'body':body}]}):
            with self.assertRaises(ValueError):fixture.json_store.create(self.root,{**payload,'document':invalid})
            self.assertEqual(len(fixture.json_store.records(self.root)),1)
        bad = {'body':body,'metadata':{'claim_annotations':[{
            'id':'invalid','kind':'mechanic','text_ref':'a','evidence':[{'source':'BV1cZpA66E98:p1','start':20,'end':10}],
        }]}}
        with self.assertRaisesRegex(ValueError,'视频证据定位'):
            fixture.json_store.create(self.root,{**payload,'document':bad})
        with self.assertRaisesRegex(ValueError,'2 MB'):
            fixture.json_store.create(self.root,{**payload,'document':{**body,'leading':'x'*2_000_000}})
        self.assertEqual(len(fixture.json_store.records(self.root)),1)
        note = fixture.json_store.create(self.root,payload)
        self.assertEqual(note['document']['nodes'][1:],body['nodes'][1:])

    def test_new_lineup_checks_and_remaps_semantic_claim_references(self):
        from overview import default_overview
        from workspace import default_meta

        store = fixture.json_store
        store.write_file(self.root / 'entities/players.json', [
            {'id': 'player:1', 'category': 'players', 'name': '棋手'},
        ])
        body = deepcopy(self.note()['body'])
        meta = default_meta({})
        meta['players'] = ['player:1']
        meta['overview'] = default_overview(meta)
        stage = meta['overview']['presets'][0]['stages']['late']
        stage['claim_refs'] = ['source-claim']
        body['nodes'][3]['value'] = 'source-claim'
        meta['operation_routes'] = [{
            'id': 'route', 'name': '路线', 'condition': '', 'advantages': '', 'risks': '', 'transition': '',
            'phases': {'early': [{'$text': 'b'}], 'middle': [], 'late': []},
            'claim_refs': ['source-claim'], 'variant_ids': [],
        }]
        meta['major_variants'] = [{
            'id': 'variant', 'name': '变阵', 'condition_refs': ['source-claim'], 'baseline_refs': [],
            'claim_refs': [], 'late_variant_ids': [], 'operation_route_ids': [],
            'differences': {key: {'status': 'unknown', 'claim_refs': []} for key in
                            ('heroes', 'mechanism', 'tempo', 'equipment', 'talents', 'skills')},
        }]
        body['semantics'] = meta
        document = {'body': body, 'metadata': {'claim_annotations': [{
            'id': 'source-claim', 'kind': 'mechanic', 'text_ref': 'a',
            'evidence': [{'source': 'BV1cZpA66E98:p1', 'start': 10, 'end': 20}],
        }]}}
        payload = {'type': 'lineup', 'title': '带证据引用的阵容', 'player_id': 'player:1',
                   'request_id': 'new-lineup-semantic-claim', 'document': document}

        for values in (stage['claim_refs'], meta['operation_routes'][0]['phases']['early'],
                       meta['major_variants'][0]['condition_refs']):
            values.append('missing-claim')
            with self.subTest(values=values), self.assertRaisesRegex(ValueError, 'missing-claim'):
                store.create(self.root, payload)
            self.assertEqual(len(store.records(self.root)), 1)
            values.pop()
        result = store.create(self.root, payload)
        claim, = result['claims']
        self.assertNotEqual(claim['id'], 'source-claim')
        saved = result['meta']
        self.assertEqual(saved['overview']['presets'][0]['stages']['late']['claim_refs'], [claim['id']])
        self.assertEqual(saved['operation_routes'][0]['phases']['early'], [claim['id']])
        self.assertEqual(saved['major_variants'][0]['condition_refs'], [claim['id']])
        self.assertEqual(result['document']['nodes'][3]['value'], 'source-claim')


    def test_create_preserves_references_without_local_source_files(self):
        from reference_store import transcript_artifacts
        from wxq import source_dir

        available = {'source':'BV1cZpA66E98:p1','start':10,'end':20}
        folder = source_dir(self.root, available['source'])
        folder.mkdir(parents=True)
        transcript_artifacts(folder)[0].write_text('[]', encoding='utf-8')
        (folder/'metadata.json').write_text('{"duration":25}', encoding='utf-8')
        missing = [
            {'source':'BV1D117zeEdh:p1','start':10,'end':20},
            {**available,'frame':'frames/missing.jpg'},
            {'type':'document','source':'doc-'+'a'*64,'paragraph_start':1,'paragraph_end':2},
        ]
        claim = {'id':'claim','text_ref':'a','kind':'mechanic','evidence':[available,*missing]}
        payload = {'type':'other','title':'部分来源缺失','request_id':'missing-source-import',
                   'document':{'body':deepcopy(self.note()['body']),'metadata':{'claim_annotations':[claim]}}}
        note = fixture.json_store.create(self.root,payload)
        saved = fixture.json_store.load_record(self.root,note['id'])
        self.assertEqual(saved['metadata']['claim_annotations'][0]['evidence'],[available,*missing])
        self.assertEqual(fixture.json_store.create(self.root,payload)['id'],note['id'])

        for invalid, message in (({**available,'end':30},'超出视频时长'),
                                 ({**missing[-1],'paragraph_start':0},'Invalid document paragraph range')):
            with self.subTest(evidence=invalid):
                claim['evidence'] = [invalid]
                with self.assertRaisesRegex(ValueError,message):
                    fixture.json_store.create(self.root,{**payload,'title':'无效定位','request_id':'invalid-source-import'})
        self.assertEqual(len(fixture.json_store.records(self.root)),2)

    def send(self, body, actor=fixture.AUTHOR, request_id='note-import-request'):
        self.store.edit_locks = EditLocks(self.store)
        payload = {'note_id':'n','client_id':'browser-test-client','request_id':request_id,'document':body}
        return payload, request(self.store,actor,'preview',payload)

    def test_paragraphs_use_normal_approval_and_keep_insert_order(self):
        before = self.note()
        updated = deepcopy(before['body'])
        updated['nodes'] = [*self.nodes[:2],fixture.entry('a','new'),fixture.entry('d','first'),
                            fixture.entry('e','second'),*self.nodes[4:]]
        payload, preview = self.send(updated,fixture.ADMIN)
        self.assertEqual([r['kind'] for r in preview['items']],['update','insert','insert','delete'])
        submit = {**payload,'revision':preview['revision']}
        result = request(self.store,fixture.ADMIN,'submit',submit)
        self.assertEqual(self.note(),before)
        self.assertEqual(request(self.store,fixture.ADMIN,'submit',submit),result)
        edit,first,second,delete = (self.store.get(fixture.ADMIN,i) for i in result['ids'])
        self.assertTrue(all(i['status']=='pending' for i in (edit,first,second,delete)))
        self.action(delete)
        self.action(second)
        self.action(first)
        self.action(edit,'reject')
        self.assertEqual([n['value'] for n in self.note()['body']['nodes'] if n['type']=='entry'],
                         ['old','first','second','old'])
        self.assertEqual(request(self.store,fixture.ADMIN,'submit',submit),result)

    @patch('json_store.check_evidence')
    def test_evidence_only_existing_paragraph_and_new_paragraph(self, check):
        before = self.note()
        source = {'source':'BV1cZpA66E98:p1','start':10,'end':20}
        body = deepcopy(before['body'])
        body['nodes'].insert(3,fixture.entry('new','有据的新段落'))
        pack = {'notes':[{'body':body,'metadata':{'id':'n','claim_annotations':[
            {'id':'upload-a','text_ref':key,'inference':True,'evidence':[source]} for key in ('a','new')]}}]}
        payload, preview = self.send(pack)
        self.assertEqual(len(preview['items']),2)
        self.assertEqual(preview['items'][0]['base_node'],preview['items'][0]['proposed_node'])
        check.side_effect = ValueError('来源未登记')
        with self.assertRaisesRegex(ValueError,'来源未登记'):
            request(self.store,fixture.AUTHOR,'preview',payload)
        check.side_effect = None
        result = request(self.store,fixture.AUTHOR,'submit',{**payload,'revision':preview['revision']})
        self.assertEqual(self.note(),before)
        for pid in result['ids']:
            self.action(self.store.get(fixture.ADMIN,pid))
        claims = self.note()['metadata']['claim_annotations']
        self.assertEqual(len(claims),2)
        self.assertTrue(all(c['inference'] and c['evidence']==[source] for c in claims))

    def test_invalid_scope_no_change_and_stale_preview(self):
        body = deepcopy(self.note()['body'])
        payload, preview = self.send(body)
        self.assertFalse(preview['items'])
        with self.assertRaisesRegex(ValueError,'另一篇'):
            request(self.store,fixture.AUTHOR,'preview',{**payload,'document':{'body':body,'metadata':{'id':'other'}}})
        body['nodes'][1]['title']='另一章'
        with self.assertRaisesRegex(ValueError,'标题'):
            request(self.store,fixture.AUTHOR,'preview',payload)
        body['nodes'][1]['title']='Chapter'
        body['nodes'][2:4]=reversed(body['nodes'][2:4])
        with self.assertRaisesRegex(ValueError,'顺序'):
            request(self.store,fixture.AUTHOR,'preview',payload)
        body['nodes'][2:4]=reversed(body['nodes'][2:4])
        body['nodes'][2]['value']='旧底稿上的修改'
        preview=request(self.store,fixture.AUTHOR,'preview',payload)
        current=self.note()
        current['body']['nodes'][2]['value']='正式库上的并发修改'
        fixture.json_store.edit(self.root,'n',{'revision':current['metadata']['revision'],'document':current['body']},public=True)
        with self.assertRaises(Conflict):
            request(self.store,fixture.AUTHOR,'submit',{**payload,'revision':preview['revision']})

    def test_author_cannot_confirm_and_admin_can_save_a_merged_draft(self):
        body = deepcopy(self.note()['body'])
        body['nodes'][2]['value']='上传版'
        payload, preview = self.send(body)
        result = request(self.store,fixture.AUTHOR,'submit',{**payload,'revision':preview['revision']})
        item = self.store.get(fixture.ADMIN,result['ids'][0])
        with self.assertRaises(fixture.ProposalForbidden):
            self.action(item,actor=fixture.AUTHOR)
        locks = self.store.edit_locks
        lease = locks.acquire(fixture.ADMIN,{'note_id':'n','client_id':'review-window',
                                            'resource':{'kind':'entry','id':'a'}})
        outcome = self.store.action(fixture.ADMIN,item['id'],'approve',{
            'revision':item['revision'],'client_id':'review-window',
            'lease':{k:lease[k] for k in ('id','token')},
            'proposed_node':{**item['proposed_node'],'value':'管理员合并稿'},
        })
        self.assertEqual(outcome['status'],'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'管理员合并稿')
        self.assertEqual(self.store.audit_history(fixture.ADMIN,proposal_id=item['id'])['items'][0]['kind'],'draft_edit')
