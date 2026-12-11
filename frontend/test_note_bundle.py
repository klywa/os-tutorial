"""One-click note bundle submission and canonical approval."""
import hashlib
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_proposals import ADMIN, AUTHOR, OTHER, entry
import test_proposals
import reader_store
from proposals import ProposalForbidden
from site_access import is_proposal_path, mutate_proposal
from workspace import Conflict, default_meta


class NoteBundleTests(unittest.TestCase):
    setUp = test_proposals.ProposalTests.setUp
    note = test_proposals.ProposalTests.note
    action = test_proposals.ProposalTests.action

    def bundle(self, *notes, detail=None):
        return {'document': {'notes': list(notes)}, **({'detail': detail} if detail else {})}

    def submit(self, data, actor=AUTHOR):
        return self.store.submit_bundle(actor, data)

    def new_note(self, nodes=None):
        return {'body': {'schema_version': 6, 'nodes': [
            {'id': 'new-title', 'type': 'heading', 'level': 1, 'title': '新笔记'}, *(nodes or [])]},
            'metadata': {'id': 'note-new', 'type': 'other', 'title': '新笔记'}}

    def test_new_note_is_pending_and_retry_returns_same_proposal(self):
        created = self.new_note([entry('new-a', '待确认')])
        data = self.bundle(created)
        result = self.submit(data)
        self.assertEqual(self.submit(data), result)
        pid, = result['ids']
        self.assertEqual(self.store.get(AUTHOR, pid)['kind'], 'create')
        self.assertEqual(self.store.get(AUTHOR, pid)['section_entries'][0]['node']['id'], 'new-a')
        self.assertEqual(self.store.get(AUTHOR, pid)['status'], 'pending')
        with self.assertRaises(KeyError):
            self.store._note('note-new')
        with self.assertRaises(ProposalForbidden):
            self.store.get(OTHER, pid)
        self.action(self.store.get(AUTHOR, pid))
        self.assertEqual(self.store._note('note-new')['body']['nodes'][1]['value'], '待确认')

    def test_stale_existing_record_does_not_block_new_independent_record(self):
        old = self.note()
        old['metadata']['revision'] = 'stale'
        result = self.submit(self.bundle(old, self.new_note()))
        self.assertEqual([item['note_id'] for item in result['issues']], ['n'])
        self.assertEqual(self.store.get(AUTHOR, result['ids'][0])['kind'], 'create')

    def s2_lineup(self):
        store = test_proposals.json_store
        player, hero, equipment = 'player:10', 's2:c16381d9dac7fea5b4f5', 's2:equipment-fixture'
        store.write_file(self.root/'entities/players.json', [{'id': player, 'name': '小妲己', 'category': 'players'}])
        store.write_file(self.root/'website-data/seasons/S2/cards.json', [
            {'id': hero, 'name': '盘古', 'category': 'heroes'},
            {'id': equipment, 'name': '装备', 'category': 'equipment'},
        ])
        lineup = self.new_note()
        title = '盘古阵容-小妲己'
        lineup['metadata'].update(type='lineup', title=title, player_id=player, seasons=['S2'], modes=['万象速决'])
        lineup['body']['nodes'][0]['title'] = title
        semantics = default_meta({})
        semantics['players'] = [player]
        semantics['core_heroes'] = [hero]
        semantics['compositions']['late'] = [{'hero': hero, 'necessity': 'required'}]
        semantics['overview'] = {'version': 1, 'presets': [{'id': 'default', 'name': '默认阵容',
            'placements': [{'hero': hero, 'row': 1, 'col': 3, 'equipment': [equipment]}],
            'stages': {'early': {}, 'middle': {}, 'late': {}}}]}
        lineup['body']['semantics'] = semantics
        return lineup

    def test_approved_s2_lineup_preserves_modes_and_official_card_references(self):
        lineup = self.s2_lineup()
        result = self.submit(self.bundle(lineup))
        self.assertFalse(result.get('issues'), result)
        pid, = result['ids']
        proposed = self.store.get(ADMIN, pid)
        self.assertEqual(proposed['proposed_modes'], ['万象速决'])
        self.action(proposed)
        saved = self.store._note('note-new')
        self.assertEqual(saved['metadata']['modes'], ['万象速决'])
        self.assertEqual(saved['body']['semantics'], lineup['body']['semantics'])
        catalog = reader_store.catalog(self.root, schedule=False)
        summary = next(row for row in catalog['notes'] if row['id'] == 'note-new')
        self.assertEqual(summary['modes'], ['万象速决'])

    def test_approval_rejects_an_older_pending_lineup_with_a_dangling_claim(self):
        lineup = self.s2_lineup()
        pid, = self.submit(self.bundle(lineup))['ids']
        with self.store._db() as conn:
            row = self.store._get(conn, pid)
            stage = row['_created_record']['body']['semantics']['overview']['presets'][0]['stages']['late']
            stage['claim_refs'] = ['removed-claim']
            self.store._put(conn, row)
        with self.assertRaisesRegex(ValueError, 'removed-claim'):
            self.action(self.store.get(ADMIN, pid))
        self.assertEqual(self.store.get(ADMIN, pid)['status'], 'pending')
        self.assertIsNone(test_proposals.json_store.load_record(self.root, 'note-new'))


    def test_existing_lineup_bundle_cannot_omit_or_change_structured_overview(self):
        lineup = self.s2_lineup()
        pid, = self.submit(self.bundle(lineup))['ids']
        self.action(self.store.get(ADMIN, pid))
        for omit in (True, False):
            with self.subTest(omit=omit):
                uploaded = test_proposals.json_store.load_record(self.root, 'note-new')
                uploaded['body']['nodes'].append({'id': 'new-heading', 'type': 'heading', 'level': 2, 'title': '新章节'})
                if omit:
                    uploaded['body'].pop('semantics')
                else:
                    uploaded['body']['semantics']['overview']['presets'][0]['name'] = '新方案'
                result = self.submit(self.bundle(uploaded))
                self.assertEqual(result['ids'], [])
                issue, = result['issues']
                self.assertIn('阵容概览', issue['message'])
        uploaded = test_proposals.json_store.load_record(self.root, 'note-new')
        uploaded['body']['nodes'].append({'id': 'new-heading', 'type': 'heading', 'level': 2, 'title': '新章节'})
        accepted = self.submit(self.bundle(uploaded))
        self.assertEqual(len(accepted['ids']), 1)
        self.assertEqual(self.store._note('note-new')['body']['semantics'], lineup['body']['semantics'])

    def test_s2_references_reject_wrong_season_or_card_category(self):
        lineup = self.s2_lineup()
        lineup['metadata']['seasons'] = ['S1']
        result = self.submit(self.bundle(lineup))
        self.assertEqual(result['ids'], [])
        lineup['metadata']['seasons'] = ['S2']
        placement, = lineup['body']['semantics']['overview']['presets'][0]['placements']
        placement['equipment'] = [placement['hero']]
        result = self.submit(self.bundle(lineup))
        self.assertEqual(result['ids'], [])
        lineup['body']['semantics'].pop('overview')
        lineup['body']['semantics']['compositions']['early'] = [{'hero': 's2:equipment-fixture', 'necessity': 'optional'}]
        result = self.submit(self.bundle(lineup))
        self.assertEqual(result['ids'], [])

    def test_s2_overview_does_not_use_legacy_card_absent_from_s2_catalog(self):
        lineup = self.s2_lineup()
        store = test_proposals.json_store
        store.write_file(self.root/'entities/equipment.json', [
            {'id': 'card:legacy-equipment', 'name': '旧装备', 'category': 'equipment'},
        ])
        placement, = lineup['body']['semantics']['overview']['presets'][0]['placements']
        placement['equipment'] = ['card:legacy-equipment']
        result = self.submit(self.bundle(lineup))
        self.assertEqual(result['ids'], [])

    def test_imported_modes_survive_ordinary_canonical_edits(self):
        lineup = self.s2_lineup()
        store = test_proposals.json_store
        meta = lineup['metadata']
        saved = store.create(self.root, {'type': meta['type'], 'title': meta['title'],
            'player_id': meta['player_id'], 'seasons': meta['seasons'],
            'request_id': 'import-lineup-modes', 'document': lineup})
        self.assertEqual(saved['modes'], ['万象速决'])
        edited = store.edit(self.root, saved['id'], {'revision': saved['revision'], 'aliases': ['别名']})
        self.assertEqual(edited['modes'], ['万象速决'])
        edited = store.edit(self.root, saved['id'], {'revision': edited['revision'], 'modes': ['万象大赛', '万象速决']})
        self.assertEqual(edited['modes'], ['万象大赛', '万象速决'])
        with self.assertRaises(ValueError):
            store.edit(self.root, saved['id'], {'revision': edited['revision'], 'modes': ['其他']})

    def test_new_section_and_trace_project_by_stable_node_id(self):
        old = self.note()
        old['body']['nodes'].extend([
            {'id': 'new-head', 'type': 'heading', 'level': 2, 'title': 'New chapter'},
            entry('new-entry', '待确认')])
        detail = {'schema_version': 1, 'run_id': 'run-1', 'notes': {'n': {'nodes': {
            'new-entry': {'stage_ids': ['stage-1'], 'generated_value': '待确认'}}}},
            'stages': {'stage-1': {'label': 'Writing', 'input': {}, 'output': {}, 'prompt': 'Private prompt'}}}
        pid, = self.submit(self.bundle(old, detail=detail))['ids']
        item = self.store.get(AUTHOR, pid)
        self.assertEqual(item['kind'], 'insert')
        self.assertEqual(item['proposed_node']['id'], 'new-head')
        self.assertEqual(item['trace']['stages']['stage-1']['prompt'], 'Private prompt')
        self.assertNotIn('trace', self.store.list(AUTHOR)['items'][0])
        self.action(item)
        self.assertEqual(self.note()['body']['nodes'][-1]['id'], 'new-entry')

    def test_overview_trace_is_available_only_for_whole_note_creation(self):
        existing = self.note()
        existing['body']['nodes'].extend([
            {'id': 'new-heading', 'type': 'heading', 'level': 2, 'title': '新章节'},
            entry('added', '待确认'),
        ])
        created = self.new_note([entry('new-a', '待确认')])
        detail = {'schema_version': 1, 'run_id': 'run-1', 'notes': {
            'n': {'nodes': {'added': {'stage_ids': ['field']}}, 'overview_stage_ids': ['old-overview']},
            'note-new': {'nodes': {'new-a': {'stage_ids': ['field']}}, 'overview_stage_ids': ['new-overview']},
        }, 'stages': {key: {'label': key} for key in ('field', 'old-overview', 'new-overview')}}
        result = self.submit(self.bundle(existing, created, detail=detail))
        self.assertFalse(result.get('issues'), result)
        items = [self.store.get(ADMIN, pid) for pid in result['ids']]
        by_kind = {item['kind']: item['trace'] for item in items}
        self.assertEqual(set(by_kind['create']['stages']), {'field', 'new-overview'})
        self.assertEqual(by_kind['create']['notes']['note-new']['overview_stage_ids'], ['new-overview'])
        self.assertEqual(set(by_kind['insert']['stages']), {'field'})
        self.assertNotIn('overview_stage_ids', by_kind['insert']['notes']['n'])

    def test_bundle_rejects_invalid_overview_stage_references(self):
        detail = {'schema_version': 1, 'run_id': 'run-1', 'notes': {
            'note-new': {'nodes': {}, 'overview_stage_ids': ['missing']},
        }, 'stages': {}}
        with self.assertRaisesRegex(ValueError, '概览'):
            self.submit(self.bundle(self.new_note(), detail=detail))

    def check_section_order(self, reverse):
        old = self.note()
        additions = [
            {'id': 'head-one', 'type': 'heading', 'level': 2, 'title': '一'},
            entry('child-one', '待确认'),
            {'id': 'head-two', 'type': 'heading', 'level': 2, 'title': '二'},
            entry('child-two', '待确认'),
        ]
        old['body']['nodes'].extend(additions)
        result = self.submit(self.bundle(old))
        self.assertFalse(result.get('issues'))
        self.assertEqual(len(result['ids']), 2)
        for pid in reversed(result['ids']) if reverse else result['ids']:
            self.action(self.store.get(ADMIN, pid))
        self.assertEqual([node['id'] for node in self.note()['body']['nodes'][-4:]],
                         [node['id'] for node in additions])

    def test_sequential_section_approval_preserves_entry_ownership(self):
        self.check_section_order(reverse=False)

    def test_reverse_section_approval_preserves_file_order(self):
        self.check_section_order(reverse=True)

    def linked_bundle(self):
        old = self.note()
        old['body']['nodes'][2]['value'] = '[新笔记](note:note-new)'
        text = '相关内容\n'
        sid = 'doc-' + hashlib.sha256(text.encode()).hexdigest()
        old['metadata']['claim_annotations'] = [{'id': 'claim-1', 'text_ref': 'a',
            'kind': 'conditional_strategy', 'inference': False,
            'evidence': [{'type': 'document', 'source': sid, 'paragraph_start': 1, 'paragraph_end': 1}]}]
        detail = {'schema_version': 1, 'run_id': 'run-1', 'notes': {}, 'stages': {'source': {
            'label': '文字稿', 'input': {}, 'output': {'source': sid, 'text': text,
                'segments': [{'paragraph': 1, 'text': '相关内容'}]}}}}
        result = self.submit(self.bundle(old, self.new_note(), detail=detail))
        self.assertFalse(result.get('issues'))
        return [self.store.get(ADMIN, pid) for pid in result['ids']]

    def test_link_and_new_note_approve_atomically(self):
        first, second = self.linked_bundle()
        self.assertEqual(first['approval_group']['proposal_ids'], second['approval_group']['proposal_ids'])
        self.action(first)
        self.assertEqual(self.store.get(ADMIN, second['id'])['status'], 'approved')
        self.assertEqual(self.note()['body']['nodes'][2]['value'], '[新笔记](note:note-new)')
        self.assertEqual(self.store._note('note-new')['metadata']['title'], '新笔记')

    def test_linked_approval_conflict_leaves_both_pending_and_without_new_note(self):
        first, second = self.linked_bundle()
        before = self.note()
        before['body']['nodes'][2]['value'] = 'Changed meanwhile'
        test_proposals.json_store.edit(self.root, 'n', {'revision': before['metadata']['revision'],
            'document': before['body']})
        with self.assertRaises(Conflict):
            self.action(second)
        with self.assertRaises(KeyError):
            self.store._note('note-new')
        self.assertEqual([self.store.get(ADMIN, item['id'])['status'] for item in (first, second)], ['pending']*2)

    def test_recovery_after_canonical_write_reconciles_all_group_members(self):
        first, second = self.linked_bundle()
        with patch.object(self.store, '_put', side_effect=OSError('sqlite unavailable')):
            with self.assertRaises(OSError):
                self.action(first)
        self.assertTrue(self.store.recovery_pending())
        self.assertEqual([self.store.get(ADMIN, item['id'])['status'] for item in (first, second)], ['pending']*2)
        self.store.recover()
        self.assertFalse(self.store.recovery_pending())
        self.assertEqual([self.store.get(ADMIN, item['id'])['status'] for item in (first, second)], ['approved']*2)

    def test_http_route_requires_existing_submit_role(self):
        route = '/api/proposals/note-bundle/submit'
        self.assertTrue(is_proposal_path(route))
        with self.assertRaises(PermissionError):
            mutate_proposal(SimpleNamespace(), {'role': 'reader'}, route, 'POST', {})


if __name__ == '__main__':
    unittest.main()
