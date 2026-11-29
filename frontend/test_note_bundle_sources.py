import hashlib
import unittest

import test_note_bundle
import document_sources
from test_proposals import AUTHOR, OTHER, entry


class BundleSourceTests(unittest.TestCase):
    setUp = test_note_bundle.NoteBundleTests.setUp
    bundle = test_note_bundle.NoteBundleTests.bundle
    new_note = test_note_bundle.NoteBundleTests.new_note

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
