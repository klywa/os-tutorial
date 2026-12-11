"""Private proposals exercise real SQLite and canonical JSON transactions."""
from copy import deepcopy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'frontend'), str(ROOT/'.codex/skills/wanxiangqi-knowledge/scripts')]
import json_store
from workspace import Conflict, store_lock
from proposals import ProposalStore, ProposalForbidden

ADMIN = {'username':'admin','role':'admin','account_role':'admin'}
AUTHOR = {'username':'alice','role':'annotator','account_role':'admin'}
OTHER = {'username':'bob','role':'annotator','account_role':'annotator'}


def entry(nid, value='old'):
    return {'id':nid,'type':'entry','key':'说明','show_key':True,'value':value}


class ProposalTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'temp').mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT/'temp')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.nodes = [{'id':'t','type':'heading','level':1,'title':'Title'},
            {'id':'h','type':'heading','level':2,'title':'Chapter'},entry('a'),entry('b'),
            {'id':'z','type':'heading','level':2,'title':'Other'},entry('c')]
        with store_lock(self.root):
            json_store.save(self.root,[{'body':{'schema_version':6,'nodes':self.nodes},
                'metadata':{'id':'n','title':'Title','type':'other','path':'knowledge/other/n.json'}}])
        self.db = self.root/'private/proposals.sqlite3'
        self.store = ProposalStore(self.root,self.db)

    def note(self):
        return json_store.load_record(self.root,'n')

    def submit(self, nodes=None, actor=AUTHOR, scope='h'):
        return self.store.submit(actor,{'note_id':'n','revision':self.note()['metadata']['revision'],
            'scope_id':scope,'nodes':nodes if nodes is not None else [self.nodes[1],entry('a','new'),self.nodes[3]]})['items']

    def action(self, item, action='approve', actor=ADMIN):
        return self.store.action(actor,item['id'],action,{'revision':item['revision']})

    def test_note_filtered_list_respects_author_visibility(self):
        mine, = self.submit()
        theirs, = self.submit(actor=OTHER)
        def ids(actor, **filters):
            return [row['id'] for row in self.store.list(actor,**filters)['items']]
        self.assertEqual(ids(ADMIN,note_id='n',status='pending'),[mine['id'],theirs['id']])
        self.assertEqual(ids(AUTHOR,note_id='n'),[mine['id']])
        self.assertEqual(ids(AUTHOR,note_id='n',author=OTHER['username']),[])
        self.assertEqual(ids(ADMIN,note_id='another-note'),[])

    def test_proposal_feedback_and_private_history(self):
        item, = self.submit()
        pid, revision = item['id'], item['revision']
        self.assertEqual(item['annotations'], [])
        with self.assertRaises(ProposalForbidden):
            self.store.annotate(OTHER, pid, {'revision': revision, 'text': 'forbidden'})
        annotated = self.store.annotate(ADMIN, pid, {'revision': revision, 'field': 'a:name', 'text': 'Remove name'})
        comment, = annotated['annotations']
        self.assertEqual(annotated['revision'], revision)
        self.assertEqual(comment['snapshot'], '说明')
        changed = self.store.update(AUTHOR, pid, {
            'revision': revision, 'proposed_node': {**entry('a', 'new'), 'show_key': False, 'key': '正文'},
            'annotation_responses': [{'id': comment['id'], 'revision': comment['revision'], 'text': 'Removed'}],
        })
        comment, = changed['annotations']
        self.assertEqual((comment['anchor_state'], comment['status']), ('missing', 'responded'))
        with self.assertRaises(Conflict):
            self.store.annotate(ADMIN, pid, {'revision': 1}, comment['id'])
        closed = self.store.annotate(ADMIN, pid, {'revision': comment['revision']}, comment['id'])
        changed = self.store.update(ADMIN, pid, {'revision': closed['revision'], 'proposed_node': entry('a', 'final')})
        self.action(changed)
        self.assertEqual(self.store.get(AUTHOR, pid)['annotations'][0]['status'], 'closed')
        with self.assertRaises(Conflict):
            self.store.annotate(ADMIN, pid, {'revision': changed['revision'] + 1, 'text': 'closed'})
        with self.assertRaises(ProposalForbidden):
            self.store.audit_history(AUTHOR)
        events = self.store.audit_history(ADMIN, proposal_id=pid, note_id='n')['items']
        self.assertEqual([event['kind'] for event in events], ['draft_edit', 'annotation_close', 'annotation_create'])
        day = events[0]['created_at'][:10]
        self.assertEqual(self.store.audit_history(ADMIN, kind='draft_edit', from_date=day, through_date=day)['items'], events[:1])
        self.assertEqual(events[0]['after']['proposed_node']['value'], 'final')

    def test_recovered_direct_approval_audits_draft_once(self):
        from edit_locks import EditLocks
        item, = self.submit()
        self.store.edit_locks = EditLocks(self.store)
        lease = self.store.edit_locks.acquire(ADMIN, {'note_id': 'n', 'client_id': 'reviewer',
            'resource': {'kind': 'entry', 'id': 'a'}})
        payload = {'revision': item['revision'], 'proposed_node': entry('a', 'final'),
                   'client_id': 'reviewer', 'lease': {key: lease[key] for key in ('id', 'token')}}
        edit = json_store.edit
        def interrupt(*args, **kwargs):
            edit(*args, **kwargs)
            raise OSError('interrupted')
        with patch('json_store.edit', side_effect=interrupt), self.assertRaises(OSError):
            self.store.action(ADMIN, item['id'], 'approve', payload)
        self.store.recover()
        self.store.recover()
        self.store.action(ADMIN, item['id'], 'approve', payload)
        event, = self.store.audit_history(ADMIN, proposal_id=item['id'])['items']
        self.assertEqual((event['before']['proposed_node']['value'], event['after']['proposed_node']['value']),
                         ('new', 'final'))

    def evidence_request(self):
        from edit_locks import EditLocks
        self.store.edit_locks=EditLocks(self.store)
        record=self.note()
        record['metadata']['claim_annotations']=[
            {'id':'claim-a','text_ref':'a','kind':'conditional_strategy','origin':'manual','evidence':[]},
            {'id':'claim-b','text_ref':'b','kind':'mechanic','origin':'manual','evidence':[]},
        ]
        with store_lock(self.root):
            json_store.save(self.root,[record])
        lease=self.store.edit_locks.acquire(AUTHOR,{'note_id':'n','client_id':'source-tab',
            'resource':{'kind':'entry','id':'a'}})
        evidence={'source':'BV1cZpA66E98:p1','start':10,'end':20}
        return {'note_id':'n','client_id':'source-tab','request_id':'source-review','changes':[
            {'kind':'update','node':entry('a','new'),'lease':{k:lease[k] for k in ('id','token')},
             'evidence_changes':[{'claim_id':'claim-a','evidence':[evidence],'inference':True}]}
        ]}

    @patch('json_store.check_evidence')
    def test_insert_with_evidence_and_recover_approval(self, check):
        from edit_locks import EditLocks
        self.store.edit_locks=EditLocks(self.store)
        lease=self.store.edit_locks.acquire(AUTHOR,{'note_id':'n','client_id':'source-tab',
            'resource':{'kind':'slot','section_id':'h','left_id':'a'}})
        delta={'kind':'insert','node':entry('client-node','new strategy'),
               'lease':{k:lease[k] for k in ('id','token')},
               'evidence_changes':[{'evidence':[{'source':'BV1cZpA66E98:p1','start':10,'end':20}],
                                    'inference':False}]}
        request={'note_id':'n','client_id':'source-tab','request_id':'new-strategy','changes':[delta]}
        before=self.note()
        with self.assertRaises(ValueError):
            self.store.submit_delta(AUTHOR,{**request,'changes':[{**delta,'evidence_changes':[]}]})
        item=self.store.submit_delta(AUTHOR,request)['items'][0]
        self.assertEqual(self.note(),before)
        self.assertEqual(item['evidence_changes'][0]['claim_id'],item['node_id']+'-claim')
        edit=json_store.edit
        def interrupt(*args,**kwargs):
            edit(*args,**kwargs)
            raise OSError('interrupted')
        with patch('json_store.edit',side_effect=interrupt),self.assertRaises(OSError):
            self.action(item)
        self.store.recover()
        claim,=json_store.entry_claims(self.note(),item['node_id'])
        self.assertEqual(claim['kind'],'conditional_strategy')
        self.assertEqual(claim['evidence'],item['evidence_changes'][0]['evidence'])
        self.assertEqual(self.store.get(ADMIN,item['id'])['status'],'approved')

    @patch('json_store.check_evidence')
    def test_evidenced_insert_conflict_rejection_and_withdrawal_leave_no_claim(self, check):
        from edit_locks import EditLocks
        self.store.edit_locks=EditLocks(self.store)
        def submit(request_id):
            lease=self.store.edit_locks.acquire(AUTHOR,{'note_id':'n','client_id':'source-tab',
                'resource':{'kind':'slot','section_id':'h','left_id':'a'}})
            return self.store.submit_delta(AUTHOR,{'note_id':'n','client_id':'source-tab','request_id':request_id,
                'changes':[{'kind':'insert','node':entry('client-node','new strategy'),
                            'lease':{k:lease[k] for k in ('id','token')},
                            'evidence_changes':[{'evidence':[{'source':'BV1cZpA66E98:p1','start':10,'end':20}],
                                                 'inference':False}]}]})['items'][0]
        rejected=submit('reject-insert')
        self.action(rejected,'reject')
        conflicted=submit('withdraw-insert')
        note=self.note()
        note['body']['nodes']=[n for n in note['body']['nodes'] if n['id']!='a']
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':note['body']})
        with self.assertRaises(Conflict):
            self.action(conflicted)
        self.action(conflicted,'withdraw',AUTHOR)
        for item in (rejected,conflicted):
            self.assertFalse(json_store.entry_claims(self.note(),item['node_id']))

    @patch('json_store.check_evidence')
    def test_evidence_waits_for_review_and_survives_approval_recovery(self, check):
        request=self.evidence_request()
        before=self.note()
        item=self.store.submit_delta(AUTHOR,request)['items'][0]
        self.assertEqual(self.store.submit_delta(AUTHOR,request)['items'][0]['id'],item['id'])
        self.assertEqual(self.note(),before)
        self.assertTrue(item['evidence_changes'][0]['inference'])
        self.assertEqual(self.store.list(OTHER)['items'],[])
        edit=json_store.edit
        def interrupt(*args,**kwargs):
            edit(*args,**kwargs)
            raise OSError('interrupted')
        with patch('json_store.edit',side_effect=interrupt):
            with self.assertRaises(OSError):
                self.action(item)
        self.store.recover()
        after=self.note()
        self.assertEqual(after['body']['nodes'][2]['value'],'new')
        self.assertEqual(after['metadata']['claim_annotations'][0]['evidence'],
            item['evidence_changes'][0]['evidence'])
        self.assertEqual(after['metadata']['claim_annotations'][1],before['metadata']['claim_annotations'][1])
        self.assertEqual(self.store.get(ADMIN,item['id'])['status'],'approved')

    @patch('json_store.check_evidence')
    def test_evidence_is_scoped_and_cannot_be_rebased(self, check):
        request=self.evidence_request()
        change=request['changes'][0]['evidence_changes'][0]
        change['claim_id']='claim-b'
        with self.assertRaises(ValueError):
            self.store.submit_delta(AUTHOR,request)
        change['claim_id']='claim-a'
        item=self.store.submit_delta(AUTHOR,request)['items'][0]
        before=self.note()
        lease=self.store.edit_locks.acquire(AUTHOR,{'note_id':'n','client_id':'revision-tab',
            'resource':{'kind':'entry','id':'a'}})
        payload={'revision':1,'proposed_node':entry('a','different'),'client_id':'revision-tab',
                 'lease':{k:lease[k] for k in ('id','token')}}
        with self.assertRaises(Conflict):
            self.store.update(AUTHOR,item['id'],payload)
        confirmed={**payload,'evidence_changes':item['evidence_changes']}
        with self.assertRaises(Conflict):
            self.store.update(AUTHOR,item['id'],{**confirmed,'rebase':True})
        saved=self.store.update(AUTHOR,item['id'],confirmed)
        self.assertEqual(saved['proposed_node']['value'],'different')
        self.assertEqual(saved['evidence_changes'],item['evidence_changes'])
        self.action(saved,'reject')
        self.assertEqual(self.note(),before)

    @patch('json_store.check_evidence')
    def test_approve_evidence_draft_recovers_reviewed_body_and_evidence(self, check):
        item=self.store.submit_delta(AUTHOR,self.evidence_request())['items'][0]
        lease=self.store.edit_locks.acquire(ADMIN,{'note_id':'n','client_id':'approval-tab',
            'resource':{'kind':'entry','id':'a'}})
        payload={'revision':item['revision'],'proposed_node':entry('a','reviewed'),
            'client_id':'approval-tab','lease':{k:lease[k] for k in ('id','token')},
            'evidence_changes':item['evidence_changes']}
        with self.assertRaises(Conflict):
            self.store.action(ADMIN,item['id'],'approve',{**payload,'evidence_changes':[]})
        edit=json_store.edit
        def interrupt(*args,**kwargs):
            edit(*args,**kwargs)
            raise OSError('interrupted')
        with patch('json_store.edit',side_effect=interrupt), self.assertRaises(OSError):
            self.store.action(ADMIN,item['id'],'approve',payload)
        self.store.recover()
        result=self.store.action(ADMIN,item['id'],'approve',payload)
        self.assertEqual(result['status'],'approved')
        self.assertEqual(result['proposed_node']['value'],'reviewed')
        self.assertEqual(json_store.entry_claims(self.note(),'a')[0]['evidence'],
                         item['evidence_changes'][0]['evidence'])

    @patch('json_store.check_evidence')
    def test_evidence_change_conflicts_even_when_body_is_unchanged(self, check):
        request=self.evidence_request()
        item=self.store.submit_delta(AUTHOR,request)['items'][0]
        record=self.note()
        record['metadata']['claim_annotations'][0]['inference']=True
        with store_lock(self.root):
            json_store.save(self.root,[record])
        self.assertTrue(self.store.get(ADMIN,item['id'])['conflict'])
        with self.assertRaises(Conflict):
            self.action(item)
        self.action(item,'withdraw',AUTHOR)
        self.assertEqual(self.note()['body'],record['body'])

    def test_evidence_range_must_fit_its_video(self):
        request=self.evidence_request()
        folder=self.root/'raw/sources/BV1cZpA66E98_p1'
        folder.mkdir(parents=True)
        (folder/'metadata.json').write_text(json.dumps({'duration':15}),encoding='utf-8')
        (folder/'asr.raw.json').write_text(json.dumps({'segments':[{'text':'source'}]}),encoding='utf-8')
        with self.assertRaisesRegex(ValueError,'视频时长'):
            self.store.submit_delta(AUTHOR,request)
        self.assertEqual(self.store.list(ADMIN)['items'],[])

    def test_submission_private_diff_and_partial_approval(self):
        items = self.submit([self.nodes[1],entry('a','new'),entry('x','insert')])
        self.assertEqual([i['kind'] for i in items],['update','insert','delete'])
        self.assertEqual(self.store.list(OTHER)['items'],[])
        self.assertEqual(len(self.store.list(ADMIN)['items']),3)
        self.assertEqual(self.note()['body']['nodes'],self.nodes)
        approved = self.action(items[0])
        self.assertEqual(approved['status'],'approved')
        self.assertEqual(self.action(approved)['status'],'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'new')
        self.assertEqual(self.action(items[1],'reject')['status'],'rejected')
        self.assertEqual(self.action(items[2])['status'],'approved')
        self.assertNotIn('b',[n['id'] for n in self.note()['body']['nodes']])

    def test_approve_current_draft_without_saving_proposal_first(self):
        from edit_locks import EditLocked, EditLocks
        item=self.submit()[0]
        self.store.edit_locks=EditLocks(self.store)
        lease=self.store.edit_locks.acquire(ADMIN,{'note_id':'n','client_id':'draft-tab',
            'resource':{'kind':'entry','id':'a'}})
        payload={'revision':item['revision'],'proposed_node':entry('a','reviewed draft'),
            'client_id':'draft-tab','lease':{k:lease[k] for k in ('id','token')}}
        with self.assertRaises(ProposalForbidden):
            self.store.action(AUTHOR,item['id'],'approve',payload)
        with self.assertRaises(Conflict):
            self.store.action(ADMIN,item['id'],'approve',{**payload,'revision':0})
        with self.assertRaises(EditLocked):
            self.store.action(ADMIN,item['id'],'approve',{**payload,'lease':{'id':lease['id'],'token':'invalid'}})
        self.assertEqual(self.store.get(ADMIN,item['id'])['proposed_node']['value'],'new')
        result=self.store.action(ADMIN,item['id'],'approve',payload)
        self.assertEqual(result['status'],'approved')
        self.assertEqual(result['proposed_node']['value'],'reviewed draft')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'reviewed draft')
        self.assertEqual(self.store.action(ADMIN,item['id'],'approve',payload)['status'],'approved')
        with self.assertRaises(Conflict):
            self.store.action(ADMIN,item['id'],'approve',{**payload,'proposed_node':entry('a','different')})

    def test_private_list_reuses_one_readonly_record_and_get_never_scans(self):
        items=self.submit([self.nodes[1],entry('a','new'),entry('x','insert')])
        original=json_store.load_record
        def readonly(root,nid,*,clone=True):
            self.assertFalse(clone,'proposal read cloned historical metadata')
            return original(root,nid,clone=clone)
        with patch.object(json_store,'load_record',side_effect=readonly) as load:
            self.assertEqual(len(self.store.list(ADMIN)['items']),3)
            self.assertEqual(load.call_count,1)
        with patch.object(self.store,'_rows',side_effect=AssertionError('get scanned all proposals')):
            self.assertEqual(self.store.get(AUTHOR,items[0]['id'])['id'],items[0]['id'])
            with self.assertRaises(ProposalForbidden):self.store.get(OTHER,items[0]['id'])

    def test_approval_cleanup_failure_still_queues_and_recovers_sync(self):
        from types import SimpleNamespace
        from site_access import mutate_proposal
        from website_sync import SyncManager,SyncWorker
        item=self.submit()[0]
        manager=SyncManager(self.root,self.db.parent)
        worker=SyncWorker(manager);worker.initialized=True
        server=SimpleNamespace(root=self.root,state_dir=self.db.parent,proposals=self.store,
                               sync=manager,sync_worker=worker)
        path='/api/proposals/'+item['id']+'/approve'
        with patch.object(self.store,'_clear_receipt',side_effect=OSError('cleanup interrupted')):
            with self.assertRaises(OSError):mutate_proposal(server,ADMIN,path,'POST',{'revision':1},public=True)
        self.assertEqual(self.store.get(ADMIN,item['id'])['status'],'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'new')
        duplicate=mutate_proposal(server,ADMIN,path,'POST',{'revision':1},public=True)
        self.assertEqual(duplicate['sync']['state'],'pending')
        with patch.object(manager,'_changed',return_value=['knowledge/other/n.json']), \
                patch.object(manager,'retry',side_effect=lambda:manager._state('synced')):
            self.assertTrue(worker.step())
        self.assertFalse(self.store.recovery_pending())

    def test_private_http_crud_never_recovers_outside_global_lock(self):
        from types import SimpleNamespace
        from site_access import mutate_proposal
        item=self.submit()[0]
        server=SimpleNamespace(root=self.root,state_dir=self.db.parent,proposals=self.store)
        with patch.object(self.store,'recovery_pending',return_value=False), \
                patch.object(self.store,'recover',side_effect=AssertionError('private path recovered without lock')):
            result=mutate_proposal(server,AUTHOR,'/api/proposals/'+item['id'],'PUT',
                                   {'revision':1,'proposed_node':entry('a','changed')})
        self.assertEqual(result['proposed_node']['value'],'changed')

    def test_private_transaction_refuses_new_receipt_after_outer_check(self):
        item=self.submit()[0]
        with patch.object(self.store,'_put',side_effect=OSError('DB transaction interrupted')):
            with self.assertRaises(OSError):self.action(item)
        self.assertTrue(self.store.recovery_pending())
        self.assertEqual(self.store.get(ADMIN,item['id'])['status'],'pending')
        with self.assertRaises(Conflict):
            self.store.update(AUTHOR,item['id'],{'revision':1,'proposed_node':entry('a','different')},_recover=False)
        with self.assertRaises(Conflict):
            self.store.action(AUTHOR,item['id'],'withdraw',{'revision':1},_recover=False)
        with self.assertRaises(Conflict):
            self.store.submit(AUTHOR,{'note_id':'n','revision':self.note()['metadata']['revision'],
                'scope_id':'h','nodes':[self.nodes[1],entry('a','other'),self.nodes[3]]},_recover=False)
        self.store.recover()
        self.assertEqual(self.store.get(ADMIN,item['id'])['status'],'approved')

    def test_effective_role_and_unauthorized_reads_do_not_create_database(self):
        fresh = self.root/'untouched/db.sqlite3'
        store = ProposalStore(self.root,fresh)
        with self.assertRaises(ProposalForbidden):store.list({'username':'admin','role':'readonly','account_role':'admin'})
        self.assertFalse(fresh.exists())
        item=self.submit()[0]
        with self.assertRaises(ProposalForbidden):self.action(item,actor=AUTHOR)
        with self.assertRaises(ProposalForbidden):self.store.update(OTHER,item['id'],{'revision':1,'proposed_node':entry('a','theft')})

    def test_scope_rejects_heading_reorder_hidden_fields_and_cross_section(self):
        bad = [
            [dict(self.nodes[1],title='Changed'),self.nodes[2],self.nodes[3]],
            [self.nodes[1],self.nodes[3],self.nodes[2]],
            [self.nodes[1],dict(self.nodes[2],secret=True),self.nodes[3]],
            [self.nodes[1],self.nodes[2],self.nodes[3],self.nodes[5]],
        ]
        for nodes in bad:
            with self.subTest(nodes=nodes),self.assertRaises(ValueError):self.submit(nodes)
        with self.assertRaises(ValueError):self.submit([entry('x')],scope='a')

    def test_insertions_keep_batch_order_when_approved_backwards(self):
        items=self.submit([self.nodes[1],entry('x','one'),entry('y','two'),self.nodes[2],self.nodes[3],entry('q','end')])
        for item in reversed(items):self.action(item)
        self.assertEqual([n.get('value') for n in self.note()['body']['nodes'][2:7]],['one','two','old','old','end'])

    def test_target_conflict_rebase_and_unrelated_edit(self):
        item=self.submit()[0]
        note=self.note();body=note['body'];body['nodes'][-1]['value']='unrelated'
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        self.action(item)
        item=self.submit([self.nodes[1],entry('a','another'),self.nodes[3]])[0]
        note=self.note();body=note['body'];body['nodes'][2]['value']='changed elsewhere'
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        with self.assertRaises(Conflict):self.action(item)
        self.assertTrue(self.store.list(AUTHOR)['items'][-1]['conflict'])
        rebased=self.store.update(ADMIN,item['id'],{'revision':1,'proposed_node':entry('a','merged'),'rebase':True})
        self.action(rebased)
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'merged')

    def test_multi_author_pending_edits_withdraw_and_stale_revision(self):
        alice=self.submit()[0];bob=self.submit(actor=OTHER)[0]
        changed=self.store.update(AUTHOR,alice['id'],{'revision':1,'proposed_node':entry('a','edited')})
        self.assertEqual(changed['revision'],2)
        with self.assertRaises(Conflict):self.action(alice,'withdraw',AUTHOR)
        self.assertEqual(self.action(changed,'withdraw',AUTHOR)['status'],'withdrawn')
        self.assertEqual(self.store.list(OTHER)['items'][0]['id'],bob['id'])

    def test_crash_after_canonical_apply_recovers_without_duplicate_or_overwrite(self):
        item=self.submit([self.nodes[1],self.nodes[2],entry('x','once'),self.nodes[3]])[0]
        original=json_store.edit
        def crash(*args,**kwargs):
            original(*args,**kwargs)
            raise RuntimeError('process died after canonical save')
        with patch('proposals.json_store.edit',side_effect=crash),self.assertRaises(RuntimeError):self.action(item)
        note=self.note();body=note['body'];body['nodes'][-1]['value']='later'
        original(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        self.store.recover()
        self.assertEqual(self.store.list(AUTHOR)['items'][0]['status'],'approved')
        self.assertEqual([n.get('value') for n in self.note()['body']['nodes']].count('once'),1)
        self.assertEqual(self.note()['body']['nodes'][-1]['value'],'later')

    def test_backup_includes_committed_wal_rows(self):
        self.submit()
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute('PRAGMA journal_mode=WAL')
            self.store.backup(self.root/'backup.sqlite3')
        copied=ProposalStore(self.root,self.root/'backup.sqlite3')
        self.assertEqual(copied.list(AUTHOR)['items'][0]['proposed_node']['value'],'new')

    def test_deleted_anchor_conflicts_and_rejected_sibling_does_not_break_order(self):
        items=self.submit([self.nodes[1],self.nodes[2],entry('x','one'),entry('y','two'),entry('q','three'),self.nodes[3]])
        self.action(items[1],'reject');self.action(items[2]);self.action(items[0])
        self.assertEqual([n.get('value') for n in self.note()['body']['nodes'][2:6]],['old','one','three','old'])
        item=self.submit([self.nodes[1],self.nodes[2],entry('r','blocked'),self.nodes[3]])[0]
        note=self.note();body=note['body'];body['nodes']=[n for n in body['nodes'] if n['id']!='a']
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        with self.assertRaises(Conflict):self.action(item)

    @patch('json_store.check_evidence')
    def test_delete_approved_entry_retires_its_evidence(self, check):
        request=self.evidence_request()
        record=self.note()
        evidence=request['changes'][0]['evidence_changes'][0]['evidence']
        record['metadata']['claim_annotations'][0]['evidence']=evidence
        with store_lock(self.root):
            json_store.save(self.root,[record])
        request['changes']=[{'kind':'delete','lease':request['changes'][0]['lease']}]
        item=self.store.submit_delta(AUTHOR,request)['items'][0]
        self.action(item)
        after=self.note()
        self.assertNotIn('a',[node['id'] for node in after['body']['nodes']])
        self.assertEqual([claim['id'] for claim in after['metadata']['claim_annotations']],['claim-b'])
        retired,=after['metadata']['retired_claim_annotations']
        self.assertEqual((retired['id'],retired['evidence']),('claim-a',evidence))

    def test_delete_referenced_entry_cannot_detach_semantics(self):
        note=self.note();body=note['body'];body['semantics']={'overview':{'$text':'a'}}
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        item=self.submit([self.nodes[1],self.nodes[3]])[0]
        with self.assertRaises(ValueError):self.action(item)
        self.assertEqual(self.note()['body']['semantics'],{'overview':{'$text':'a'}})
        self.assertEqual(self.store.list(AUTHOR)['items'][0]['status'],'pending')

    def test_entry_save_and_approval_validate_only_affected_semantic_references(self):
        from edit_locks import EditLocks
        from entry_changes import apply as save_entries
        from overview import default_overview
        from workspace import default_meta

        self.store.edit_locks = EditLocks(self.store)
        store = json_store
        store.write_file(self.root / 'entities/players.json', [
            {'id': 'player:1', 'category': 'players', 'name': '棋手'},
        ])
        talents = self.root / 'entities/talents.json'
        old_talent = {'id': 'talent:old', 'category': 'talents', 'name': '旧天赋'}
        keep_talent = {'id': 'talent:keep', 'category': 'talents', 'name': '新天赋'}
        store.write_file(talents, [old_talent, keep_talent])
        record = self.note()
        record['metadata'].update(type='lineup', player_id='player:1', path='knowledge/lineups/n.json')
        record['body']['nodes'][2]['value'] = 'talent:keep'
        semantics = default_meta({})
        semantics['players'] = ['player:1']
        semantics['overview'] = default_overview(semantics)
        semantics['overview']['presets'][0]['talents'] = ['talent:old', {'$text': 'a'}]
        record['body']['semantics'] = semantics
        store.validate_semantics(self.root, record)
        with store_lock(self.root):
            store.save(self.root, [record])
        store.write_file(talents, [keep_talent])

        def save_entry(nid, text):
            lease = self.store.edit_locks.acquire(ADMIN, {'note_id': 'n', 'client_id': 'direct-tab',
                'resource': {'kind': 'entry', 'id': nid}})
            return save_entries(self.store, ADMIN, {'note_id': 'n', 'client_id': 'direct-tab',
                'request_id': 'direct-' + nid, 'changes': [{'kind': 'update', 'node': entry(nid, text),
                'lease': {key: lease[key] for key in ('id', 'token')}}]})

        def propose(node):
            current = self.note()['body']['nodes']
            return self.submit([current[1], *(node if n['id'] == node['id'] else n for n in current[2:4])])[0]

        result = save_entry('b', '直接保存的正文')
        self.assertEqual(result['document']['nodes'][3]['value'], '直接保存的正文')
        item = self.action(propose(entry('b', '审批后的正文')))
        self.assertEqual(item['status'], 'approved')
        before = self.note()
        self.assertEqual(before['body']['nodes'][3]['value'], '审批后的正文')
        self.assertEqual(before['body']['semantics']['overview']['presets'][0]['talents'],
                         ['talent:old', {'$text': 'a'}])

        pending = propose(entry('a', 'talent:unknown'))
        with self.assertRaisesRegex(ValueError, 'talent:unknown'):
            self.action(pending)
        self.assertEqual(self.store.get(AUTHOR, pending['id'])['status'], 'pending')
        with self.assertRaisesRegex(ValueError, 'talent:unknown'):
            save_entry('a', 'talent:unknown')
        self.assertEqual(self.note(), before)

    def test_unkeyed_entry_value_edit_preserves_format(self):
        note=self.note();body=note['body'];body['nodes'][2]={'id':'a','type':'entry','key':'正文','show_key':False,'value':'plain','separator':'\n\n'}
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        edited=dict(body['nodes'][2],value='edited')
        item=self.submit([edited],scope='a')[0];self.action(item)
        self.assertEqual(self.note()['body']['nodes'][2],edited)
        with self.assertRaises(ValueError):self.submit([dict(edited,separator='')],scope='a')

    def test_descendant_headings_are_immutable_but_entries_are_editable(self):
        note=self.note();body=note['body'];body['nodes'].insert(3,{'id':'sub','type':'heading','level':3,'title':'Subchapter'})
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        scoped=body['nodes'][1:5];scoped[-1]=entry('b','nested')
        item=self.submit(scoped)[0];self.action(item)
        self.assertEqual(self.note()['body']['nodes'][4]['value'],'nested')
        with self.assertRaises(ValueError):self.submit([scoped[0],scoped[1],scoped[-1]])

    def test_crash_before_canonical_apply_does_not_approve_old_historical_body(self):
        # The proposed body once existed in history. A receipt alone must never
        # mistake that old state for the interrupted approval's successful save.
        first=self.submit()[0];self.action(first)
        note=self.note();body=note['body'];body['nodes'][2]['value']='old'
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        item=self.submit()[0]
        with patch('proposals.json_store.edit',side_effect=RuntimeError('before save')),self.assertRaises(RuntimeError):self.action(item)
        self.assertTrue(self.store.recovery_pending())
        self.store.recover()
        self.assertFalse(self.store.recovery_pending())
        self.assertEqual(self.store.list(AUTHOR)['items'][-1]['status'],'pending')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'old')

    def test_recover_canonical_prepared_journal_before_approval_receipt(self):
        item=self.submit()[0]
        original=json_store.recover
        def interrupt(root,*args,**kwargs):
            if (Path(root)/json_store.JOURNAL).exists():raise RuntimeError('canonical prepared')
            return original(root,*args,**kwargs)
        with patch('proposals.json_store.recover',side_effect=interrupt),self.assertRaises(RuntimeError):self.action(item)
        self.assertTrue((self.root/json_store.JOURNAL).exists())
        self.store.recover()
        self.assertEqual(self.store.list(AUTHOR)['items'][0]['status'],'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['value'],'new')

    def test_receipt_cannot_be_consumed_from_another_release(self):
        item=self.submit()[0]
        with patch('proposals.json_store.edit',side_effect=RuntimeError('before save')),self.assertRaises(RuntimeError):self.action(item)
        wrong=ProposalStore(self.root/'different-release',self.db)
        with self.assertRaises(Conflict):wrong.recover()
        self.assertTrue(self.store.recovery_pending())
        self.store.recover()

    def test_approved_items_are_immutable(self):
        approved=self.action(self.submit()[0])
        with self.assertRaises(Conflict):self.store.update(ADMIN,approved['id'],{'revision':approved['revision'],'proposed_node':entry('a','changed')})
        with self.assertRaises(Conflict):self.action(approved,'reject')

    def test_pending_receipt_is_resolved_before_author_can_edit(self):
        item=self.submit()[0]
        original=json_store.edit
        def crash(*args,**kwargs):
            original(*args,**kwargs)
            raise RuntimeError('after apply')
        with patch('proposals.json_store.edit',side_effect=crash),self.assertRaises(RuntimeError):self.action(item)
        with self.assertRaises(Conflict):self.store.update(AUTHOR,item['id'],{'revision':1,'proposed_node':entry('a','wrong')})
        saved=self.store.list(AUTHOR)['items'][0]
        self.assertEqual(saved['status'],'approved')
        self.assertEqual(saved['proposed_node']['value'],'new')

    def test_approval_receipt_tracks_canonical_label_normalization(self):
        item=self.submit([self.nodes[1],dict(entry('a','new'),key='**说明**'),self.nodes[3]])[0]
        original=json_store.edit
        def crash(*args,**kwargs):
            original(*args,**kwargs)
            raise RuntimeError('after normalized apply')
        with patch('proposals.json_store.edit',side_effect=crash),self.assertRaises(RuntimeError):self.action(item)
        self.store.recover()
        self.assertEqual(self.store.list(AUTHOR)['items'][0]['status'],'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['key'],'说明')

    def test_moved_approved_insert_cannot_pull_sibling_into_other_section(self):
        items=self.submit([self.nodes[1],self.nodes[2],entry('x','one'),entry('y','two'),self.nodes[3]])
        second=self.action(items[1])
        note=self.note();body=note['body'];moved=next(n for n in body['nodes'] if n['id']==second['node_id'])
        body['nodes']=[n for n in body['nodes'] if n['id']!=second['node_id']]+[moved]
        json_store.edit(self.root,'n',{'revision':note['metadata']['revision'],'document':body})
        self.action(items[0])
        self.assertEqual([n.get('value') for n in self.note()['body']['nodes'][2:5]],['old','one','old'])


if __name__=='__main__':unittest.main()

class Storage2ProposalTests(ProposalTests):
    def setUp(self):
        super().setUp()
        from migrate_knowledge_history import migrate
        migrate(self.root, apply=True)
