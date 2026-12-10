import hashlib
import unittest

import test_note_bundle
import document_sources
from test_proposals import ADMIN, AUTHOR, OTHER, entry


class BundleSourceTests(unittest.TestCase):
    setUp = test_note_bundle.NoteBundleTests.setUp
    bundle = test_note_bundle.NoteBundleTests.bundle
    new_note = test_note_bundle.NoteBundleTests.new_note
    note = test_note_bundle.NoteBundleTests.note
    action = test_note_bundle.NoteBundleTests.action

    @staticmethod
    def source(text):
        sid = 'doc-' + hashlib.sha256(text.encode()).hexdigest()
        return sid, {'label': '采用文字稿', 'input': {}, 'output': {
            'source': sid, 'name': '来源.txt', 'text': text,
            'segments': [{'paragraph': 1, 'text': text.strip()}],
        }}

    def test_registers_only_cited_snapshot_and_limits_trace_to_proposal_access(self):
        cited, first = self.source('有关内容\n')
        extra, second = self.source('无关私人笔记\n')
        note = self.new_note([entry('new-a', '有关内容')])
        note['metadata']['claim_annotations'] = [{'id': 'claim', 'text_ref': 'new-a',
            'kind': 'conditional_strategy', 'inference': False,
            'evidence': [{'type': 'document', 'source': cited, 'paragraph_start': 1, 'paragraph_end': 1}]}]
        detail = {'schema_version': 1, 'run_id': 'run', 'notes': {'note-new': {'nodes': {
            'new-a': {'stage_ids': ['source:T1'], 'generated_value': '有关内容'}}}},
            'stages': {'source:T1': first, 'source:T2': second}}
        result = self.store.submit_bundle(AUTHOR, self.bundle(note, detail=detail))
        pid, = result['ids']
        self.assertFalse(result.get('issues'))
        document_sources.validate_evidence(self.store.root, note['metadata']['claim_annotations'][0]['evidence'][0])
        self.assertFalse((self.store.root / 'raw/documents' / extra).exists())
        self.assertEqual(set(self.store.get(AUTHOR, pid)['trace']['stages']), {'source:T1'})
        self.assertEqual(self.store.list(OTHER)['items'], [])

    def test_rejects_claim_to_tampered_transcript_without_registering_it(self):
        sid, stage = self.source('实际原文\n')
        stage['output']['segments'][0]['text'] = '篡改后的正文'
        note = self.new_note([entry('new-a', '改写后的结论')])
        note['metadata']['claim_annotations'] = [{'id': 'claim', 'text_ref': 'new-a',
            'kind': 'conditional_strategy', 'inference': False,
            'evidence': [{'type': 'document', 'source': sid, 'paragraph_start': 1, 'paragraph_end': 1}]}]
        detail = {'schema_version': 1, 'run_id': 'run', 'notes': {}, 'stages': {'source:T1': stage}}
        result = self.store.submit_bundle(AUTHOR, self.bundle(note, detail=detail))
        self.assertEqual(result['ids'], [])
        self.assertEqual(result['issues'][0]['note_id'], 'note-new')
        self.assertFalse((self.store.root / 'raw/documents' / sid).exists())

    def test_file_submission_preserves_missing_sources_through_approval_and_retry(self):
        sid, _ = self.source('未随文件发布的原文')
        references = [
            {'type': 'document', 'source': sid, 'paragraph_start': 1, 'paragraph_end': 1},
            {'source': 'BV1D117zeEdh:p1', 'start': 10, 'end': 20},
        ]
        existing = self.note()
        existing['body']['nodes'][2]['value'] = '更新后的段落'
        existing['body']['nodes'].extend([
            {'id': 'added-section', 'type': 'heading', 'level': 2, 'title': '补充章节'},
            entry('added-entry', '补充正文'),
        ])
        existing['metadata']['claim_annotations'] = [
            {'id': ref, 'text_ref': ref, 'kind': 'conditional_strategy', 'evidence': references}
            for ref in ('a', 'added-entry')
        ]
        created = self.new_note([entry('new-a', '带引用的段落'), entry('new-b', '只有正文的段落')])
        created['metadata']['claim_annotations'] = [
            {'id': 'claim', 'text_ref': 'new-a', 'kind': 'conditional_strategy', 'evidence': references}
        ]
        detail = {'schema_version': 1, 'run_id': 'run', 'notes': {'n': {'nodes': {
            'a': {'stage_ids': ['written']},
        }}}, 'stages': {'written': {'label': '生成段落'}}}
        strict = self.bundle(self.new_note(), existing, detail=detail)
        before = self.store.submit_bundle(AUTHOR, strict)
        unrelated, = before['ids']
        self.assertTrue(before.get('issues'))
        retried = self.store.submit_bundle(AUTHOR, {'document': strict['document'], 'allow_missing_sources': True})
        self.assertFalse(retried.get('issues'), retried)
        self.assertEqual(retried['ids'][0], unrelated)
        self.assertEqual(len(retried['ids']), 3)
        self.assertEqual(self.store.get(ADMIN, retried['ids'][1])['trace']['stages'], detail['stages'])

        created['metadata']['id'] = 'file-new'
        created['metadata']['title'] = '从文件导入'
        payload = {**self.bundle(created), 'allow_missing_sources': True}
        result = self.store.submit_bundle(AUTHOR, payload)
        self.assertFalse(result.get('issues'), result)
        self.assertEqual(self.store.submit_bundle(AUTHOR, payload), result)
        with self.assertRaises(KeyError):
            self.store._note('file-new')
        for pid in [*retried['ids'][1:], *result['ids']]:
            item = self.store.get(ADMIN, pid)
            self.assertEqual(item['status'], 'pending')
            self.assertEqual(self.action(item)['status'], 'approved')
        self.assertEqual(self.note()['body']['nodes'], existing['body']['nodes'])
        self.assertEqual([row['evidence'] for row in self.note()['metadata']['claim_annotations']], [references]*2)
        saved = self.store._note('file-new')
        self.assertEqual(saved['metadata']['claim_annotations'][0]['evidence'], references)
        self.assertEqual(saved['body']['nodes'][-1]['value'], '只有正文的段落')

    def test_late_sidecar_attaches_trace_and_retries_missing_evidence_without_duplicate_proposals(self):
        staged = self.new_note([entry('new-a', '待确认')])
        cited = self.new_note([entry('cited-entry', '相关规则')])
        cited['body']['nodes'][0].update(id='cited-title', title='有证据的笔记')
        cited['metadata'].update(id='note-cited', title='有证据的笔记')
        sid, source = self.source('相关规则\n')
        cited['metadata']['claim_annotations'] = [{'id': 'claim', 'text_ref': 'cited-entry',
            'kind': 'conditional_strategy', 'inference': False,
            'evidence': [{'type': 'document', 'source': sid, 'paragraph_start': 1, 'paragraph_end': 1}]}]
        first = self.store.submit_bundle(AUTHOR, self.bundle(staged, cited))
        original, = first['ids']
        self.assertEqual(first['issues'][0]['note_id'], 'note-cited')
        detail = {'schema_version': 1, 'run_id': 'run', 'notes': {'note-new': {'nodes': {
            'new-a': {'stage_ids': ['source:T1'], 'generated_value': '待确认'}}}},
            'stages': {'source:T1': source}}
        uploaded = self.bundle(staged, cited, detail=detail)
        second = self.store.submit_bundle(AUTHOR, uploaded)
        self.assertFalse(second.get('issues'))
        self.assertEqual(second['ids'][0], original)
        self.assertEqual(len(second['ids']), 2)
        self.assertEqual(self.store.get(AUTHOR, original)['trace']['stages']['source:T1'], source)
        self.assertEqual(self.store.submit_bundle(AUTHOR, uploaded), second)
