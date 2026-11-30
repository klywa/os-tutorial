import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


def prompt_context(prompt):
    context = prompt.split('\n\n# 结构化输入\n\n', 1)[1].split('\n\n# 来源文字稿', 1)[0]
    return json.loads(context.split('\n\n# 卡牌参考\n\n', 1)[0])


class RunTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.write('input.json', {
            'sources': [{'transcript': 'guide.txt'}],
            'notes': [{'path': 'existing.json', 'type': 'other'}],
            'targets': [
                {'id': 'existing', 'type': 'other'},
                {'id': 'new-note', 'type': 'other', 'title': '新规则',
                 'sections': [{'title': '行动', 'keys': ['买牌']}]},
            ],
        })
        self.text = '买牌前查看当前手牌。\n\n锁定后商店保留原有牌。\n'
        (self.root / 'guide.txt').write_text(self.text, encoding='utf-8')
        self.write('existing.json', {
            'schema_version': 6, 'leading': '', 'nodes': [
                {'id': 'title', 'type': 'heading', 'level': 1, 'title': '已有笔记'},
                {'id': 'old', 'type': 'entry', 'key': '正文', 'show_key': False, 'value': '保留我'},
            ],
        })
        self.write('existing.meta.json', {
            'id': 'existing', 'type': 'other', 'title': '已有笔记', 'revision': 'base-1',
            'body_sha256': 'old-body-fingerprint', 'claim_annotations': [],
        })
        self.write('replies.json', {
            'knowledge_slots:existing': {'sections': []},
            'knowledge_update:existing:old': {'action': 'keep', 'reason': '无新增证据'},
            'knowledge_update:new-note:买牌': {'action': 'write', 'value': '买牌前查看当前手牌。',
                                             'evidence': [{'source': 'T1', 'first': 1, 'last': 1}],
                                             'kind': 'general_strategy', 'inference': False},
        })

    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')

    def read(self, name):
        return json.loads((self.root / name).read_text(encoding='utf-8'))

    def run_cli(self, *args):
        return subprocess.run([sys.executable, '-m', 'workflow.knowledge_generation.run', *map(str, args)],
                              capture_output=True, text=True, encoding='utf-8', env={**os.environ, 'PYTHONUTF8': '1'})

    def start(self):
        return self.run_cli('start', self.root / 'input.json', '--root', self.root,
                            '--run-dir', self.root / 'run', '--output', self.root / 'notes.json',
                            '--provider', 'local', '--model', 'editorial',
                            '--local-replies', self.root / 'replies.json')

    def test_exports_multiple_notes_and_retains_per_field_trace_for_kept_value(self):
        original = (self.root / 'existing.json').read_bytes()
        result = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        existing, created = self.read('notes.json')['notes']
        self.assertEqual(existing['metadata']['revision'], 'base-1')
        body_bytes = json.dumps(existing['body'], ensure_ascii=False, sort_keys=True).encode('utf-8')
        self.assertEqual(existing['metadata']['body_sha256'], hashlib.sha256(body_bytes).hexdigest())
        self.assertEqual(existing['body']['nodes'][1]['value'], '保留我')
        self.assertNotIn('revision', created['metadata'])
        self.assertEqual(created['body']['nodes'][-1]['value'], '买牌前查看当前手牌。')
        self.assertEqual((self.root / 'existing.json').read_bytes(), original)
        detail = self.read('notes-detail.json')
        self.assertEqual(detail['notes']['existing']['nodes']['old']['generated_value'], '保留我')
        stage_ids = detail['notes']['existing']['nodes']['old']['stage_ids']
        review = [detail['stages'][id_] for id_ in stage_ids if id_.startswith('knowledge_update:')]
        self.assertEqual(len(review), 1)
        self.assertEqual(review[0]['output']['action'], 'keep')
        self.assertIn('买牌前查看当前手牌。', review[0]['prompt'])
        context = prompt_context(review[0]['prompt'])
        self.assertEqual(context['field'], {'key': '正文', 'section': [], 'value': '保留我'})
        self.assertEqual(context['note'], {'title': '已有笔记', 'type': 'other'})
        self.assertEqual(review[0]['input']['field']['id'], 'old')
        new_field = [s for key, s in detail['stages'].items() if key.startswith('knowledge_update:new-note:')][0]
        self.assertNotIn('nodes', new_field['input']['note'])
        self.assertNotIn('slots', new_field['input'])
        self.assertIn('[T1:1] 买牌前查看当前手牌。\n\n[T1:2] 锁定后商店保留原有牌。', new_field['prompt'])
        self.assertNotIn('"segments"', new_field['prompt'])
        new_id = created['body']['nodes'][-1]['id']
        new_stages = [detail['stages'][key] for key in detail['notes']['new-note']['nodes'][new_id]['stage_ids']]
        self.assertEqual([stage['label'] for stage in new_stages],
                         ['创建知识槽位', '逐字段更新', '校验段落及证据'])
        self.assertEqual(new_stages[0]['output']['field']['id'], new_id)
        excerpts = new_stages[2]['output']['evidence']
        self.assertEqual([(e['first'], e['last'], e['text']) for e in excerpts],
                         [(1, 1, '买牌前查看当前手牌。')])
        self.assertEqual(detail['stages']['source:T1']['output']['text'], self.text)
        strategy = Path(__file__).with_name('references') / 'writing-strategy.md'
        self.assertIn(strategy.read_text(encoding='utf-8').strip(), review[0]['prompt'])
        claim = created['metadata']['claim_annotations'][0]
        self.assertEqual(claim['text_ref'], created['body']['nodes'][-1]['id'])
        self.assertEqual(claim['evidence'][0]['paragraph_start'], 1)

    def test_resume_uses_saved_inputs_and_cannot_replace_an_existing_output(self):
        self.write('notes.json', {'other': 'keep me'})
        self.assertNotEqual(self.start().returncode, 0)
        self.assertEqual(self.read('notes.json'), {'other': 'keep me'})
        (self.root / 'notes.json').unlink()
        (self.root / 'input.json').unlink()
        (self.root / 'guide.txt').unlink()
        (self.root / 'replies.json').unlink()
        result = self.run_cli('resume', '--run-dir', self.root / 'run')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.read('notes.json')['notes']), 2)

    def test_previous_prompt_formats_recover_pending_and_completed_nodes(self):
        from workflow.knowledge_generation.run import Run
        from workflow.template_generation.run import save

        inputs = {
            'sources': [{'id': 'T1', 'segments': [{'index': 1, 'text': '普通女娲可上场。'}]}],
            'note': {'title': '示例', 'type': 'lineup', 'id': 'note-1'},
            'field': {'key': '女娲', 'section': ['英雄'], 'value': ''},
            'previous_claims': [],
            'cards': {'S2': {'card:1': {'name': '女娲', 'category': 'heroes'}}},
        }
        stage_id = 'knowledge_update:field-1'
        route = {'provider': 'local', 'model': 'editorial'}
        for mode in (None, 'field-transcript', 'compact-field-transcript', 'scoped-field-transcript'):
            with self.subTest(mode=mode):
                directory = self.root / (mode or 'legacy')
                snapshot = {'route': route, 'routes': {}, 'resources': {
                    'prompts': {'knowledge_update': '# 逐字段审核和写作'}, 'strategy': '示例规则',
                }, 'local_replies': {stage_id: {'action': 'keep'}}}
                if mode:
                    snapshot['prompt_format'] = mode
                save(directory / 'run.json', snapshot)
                pending = Run(directory)
                save(pending.record_path(stage_id), {'label': '逐字段更新', 'input': inputs,
                                                      'provider': route, 'attempts': []})
                self.assertEqual(pending.model('knowledge_update', 'field-1', '逐字段更新', inputs, lambda r: r)[1],
                                 {'action': 'keep'})
                saved_prompt = pending.stages[stage_id]['prompt']
                self.assertNotIn('# 卡牌参考', saved_prompt)
                self.assertIn('"cards"', saved_prompt)
                snapshot['local_replies'][stage_id] = {'action': 'gap'}
                save(directory / 'run.json', snapshot)
                completed = Run(directory)
                self.assertEqual(completed.model('knowledge_update', 'field-1', '逐字段更新', inputs, lambda r: r)[1],
                                 {'action': 'keep'})
                self.assertEqual(completed.stages[stage_id]['prompt'], saved_prompt)

    def test_video_trace_keeps_the_exact_cited_segment_when_timestamps_repeat(self):
        from workflow.knowledge_generation.run import field_evidence

        source = {'source': 'BV1234567890:p1', 'segments': [
            {'start': 10, 'end': 12, 'text': '同时间的其他字段'},
            {'start': 10, 'end': 12, 'text': '本字段证据'},
        ]}
        claim = {'evidence': [{'source': source['source'], 'start': 10, 'end': 12}]}
        update = {'evidence': [{'source': 'T1', 'first': 2, 'last': 2}]}
        self.assertEqual(field_evidence([claim], {'T1': source}, [update]),
                         [{**claim['evidence'][0], 'first': 2, 'last': 2, 'text': '本字段证据'}])

    def test_cached_video_can_opt_into_asr_correction(self):
        from workflow.knowledge_generation.run import Run, source_inputs

        url = 'https://www.bilibili.com/video/BV1234567890/?p=1'
        original = {'source': 'BV1234567890:p1', 'cached': True, 'text': '剑木',
                    'segments': [{'text': '剑木', 'start': 4, 'end': 6}]}
        run = Run.__new__(Run)
        run.directory = self.root
        run.stages = {}
        run.snapshot = {'root': str(self.root), 'input': {'sources': source_inputs(
            self.root, [{'url': url, 'correct_asr': True}])}}

        def correct(node, key, label, inputs, validate):
            return f'{node}:{key}', validate({'edits': [{'segment': 1, 'text': '建木'}]})

        with patch('workflow.knowledge_generation.media.prepare_video', return_value=original), \
                patch.object(run, 'model', side_effect=correct) as model:
            sources = run.prepare_sources()
        self.assertEqual(model.call_args.args[:3], ('asr_correction', 'T1', '识别纠错'))
        self.assertEqual(sources['T1']['segments'], [{'text': '建木', 'start': 4, 'end': 6}])
        self.assertEqual(original['segments'][0]['text'], '剑木')

    def test_sibling_fields_can_read_all_paragraphs_but_only_trace_their_own_evidence(self):
        data = self.read('input.json')
        data['targets'][1]['sections'][0]['keys'].append('锁定商店')
        self.write('input.json', data)
        replies = self.read('replies.json')
        replies['knowledge_update:new-note:锁定商店'] = {
            'action': 'write', 'value': '锁定后商店保留原有牌。', 'kind': 'mechanic', 'inference': False,
            'evidence': [{'source': 'T1', 'first': 2, 'last': 2}],
        }
        replies['knowledge_update:existing:old'].update(reason='采用有据内容', quotes=[{}], evidence=[{}])
        self.write('replies.json', replies)
        result = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        detail = self.read('notes-detail.json')
        for node in detail['notes']['new-note']['nodes'].values():
            _, model, validation = [detail['stages'][key] for key in node['stage_ids']]
            self.assertIn('买牌前查看当前手牌。', model['prompt'])
            self.assertIn('锁定后商店保留原有牌。', model['prompt'])
            self.assertEqual([e['text'] for e in validation['output']['evidence']], [node['generated_value']])

    def test_unsupported_evidence_range_cannot_publish(self):
        replies = self.read('replies.json')
        replies['knowledge_update:new-note:买牌']['evidence'][0]['last'] = 3
        self.write('replies.json', replies)
        result = self.start()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('证据', result.stderr)
        self.assertFalse((self.root / 'notes.json').exists())

    def test_internal_link_uses_note_basename_and_prompt_omits_basename(self):
        self.write('input.json', {
            'sources': [{'transcript': 'guide.txt'}],
            'targets': [
                {'type': 'player', 'player_id': 'player:999', 'title': '示例棋手',
                 'sections': [{'title': '关联知识', 'keys': ['相关规则']}]},
                {'type': 'other', 'id': 'new-note', 'title': '新 规则(实际)', 'sections': []},
            ],
        })
        from workflow.knowledge_generation.notes import stable_id

        self.write('replies.json', {
            'knowledge_update:player-999:' + stable_id('player-999', 'field', '前期思路', '正文'): {'action': 'gap'},
            'knowledge_update:player-999:' + stable_id('player-999', 'field', '打法要点', '正文'): {'action': 'gap'},
            'knowledge_update:player-999:相关规则': {
                'action': 'write', 'value': '查阅[规则](note:new-note)。',
                'evidence': [{'source': 'T1', 'first': 1, 'last': 1}],
                'kind': 'general_strategy', 'inference': False,
            },
        })
        result = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        notes = self.read('notes.json')['notes']
        value = next(n['value'] for n in notes[0]['body']['nodes'] if n.get('key') == '相关规则')
        self.assertEqual(value, '查阅[规则](新%20规则%28实际%29.json)。')
        stages = self.read('notes-detail.json')['stages']
        self.assertFalse(any('规则(实际).json' in s.get('prompt', '') for s in stages.values()))

    def test_incorrect_card_quote_is_rejected(self):
        replies = self.read('replies.json')
        replies['knowledge_update:new-note:买牌']['quotes'] = [
            {'season': 'S1', 'entity': 'card:unknown', 'text': '未在正文的卡面词条'},
        ]
        self.write('replies.json', replies)
        result = self.start()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('卡牌引文', result.stderr)

    def test_multiple_claims_are_updated_in_the_same_field_call(self):
        metadata = self.read('existing.meta.json')
        old_ref = {'source': 'BV1234567890:p1', 'start': 1, 'end': 3}
        metadata['claim_annotations'] = [
            {'id': 'c1', 'text_ref': 'old', 'kind': 'mechanic', 'evidence': [old_ref]},
            {'id': 'c2', 'text_ref': 'old', 'kind': 'general_strategy', 'evidence': [old_ref]},
        ]
        self.write('existing.meta.json', metadata)
        replies = self.read('replies.json')
        replies['knowledge_update:existing:old'] = {
            'action': 'write', 'value': '买牌前查看手牌，锁定商店后原有牌会保留。',
            'claims': [
                {'claim_id': 'c1', 'kind': 'mechanic', 'inference': False, 'retain': [1],
                 'evidence': [{'source': 'T1', 'first': 2, 'last': 2}]},
                {'claim_id': 'c2', 'kind': 'general_strategy', 'inference': True,
                 'evidence': [{'source': 'T1', 'first': 1, 'last': 1}]},
            ],
        }
        self.write('replies.json', replies)
        result = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        claims = self.read('notes.json')['notes'][0]['metadata']['claim_annotations']
        self.assertEqual([c['id'] for c in claims], ['c1', 'c2'])
        self.assertEqual(claims[0]['evidence'][0], old_ref)
        self.assertEqual(claims[0]['evidence'][1]['paragraph_start'], 2)
        self.assertEqual(claims[1]['evidence'][0]['paragraph_start'], 1)
        stage = self.read('notes-detail.json')['stages']['knowledge_update:existing:old']
        context = prompt_context(stage['prompt'])
        self.assertEqual([claim['id'] for claim in context['previous_claims']], ['c1', 'c2'])
        self.assertEqual(context['previous_claims'][0]['evidence'], [old_ref])

    def test_node_route_overrides_global_model_and_resume_keeps_the_saved_routes(self):
        from workflow.knowledge_generation import run

        self.write('routes.json', {'knowledge_update': {'provider': 'openai', 'model': 'local-model',
                                                       'base_url': 'http://127.0.0.1:9000/v1'}})
        self.write('notes.json', {'other': 'keep me'})
        replies = self.read('replies.json')

        def generate(provider, model, prompt, **options):
            inputs = prompt_context(prompt)
            note_id = {'已有笔记': 'existing', '新规则': 'new-note'}[inputs['note']['title']]
            if 'field' not in inputs:
                self.assertEqual((provider, model, options), ('gemini', 'gemini-model', {}))
                key = f'knowledge_slots:{note_id}'
            else:
                self.assertEqual((provider, model, options), ('openai', 'local-model',
                                                            {'base_url': 'http://127.0.0.1:9000/v1'}))
                name = 'old' if note_id == 'existing' else '买牌'
                key = f'knowledge_update:{note_id}:{name}'
            return json.dumps(replies[key], ensure_ascii=False)

        with patch.object(run.providers, 'generate', side_effect=generate), patch('sys.stderr'):
            self.assertEqual(run.main(['start', str(self.root / 'input.json'), '--root', str(self.root),
                                      '--run-dir', str(self.root / 'run'), '--output', str(self.root / 'notes.json'),
                                      '--provider', 'gemini', '--model', 'gemini-model',
                                      '--node-config', str(self.root / 'routes.json')]), 1)
        (self.root / 'notes.json').unlink()
        self.write('routes.json', {'knowledge_update': {'provider': 'codex', 'model': 'different'}})
        with patch.object(run.providers, 'generate', side_effect=AssertionError('unexpected model call')), patch('sys.stdout'):
            self.assertEqual(run.main(['resume', '--run-dir', str(self.root / 'run')]), 0)
        stages = self.read('notes-detail.json')['stages']
        self.assertEqual(stages['knowledge_slots:existing']['provider']['model'], 'gemini-model')
        self.assertEqual(stages['knowledge_update:existing:old']['provider']['model'], 'local-model')

    def test_a_note_from_a_previous_workflow_file_can_be_used_as_context(self):
        from workflow.knowledge_generation.notes import load_note

        self.write('previous.json', {'notes': [
            {'body': self.read('existing.json'), 'metadata': self.read('existing.meta.json')},
            {'body': {'schema_version': 6, 'nodes': [{'id': 'top', 'type': 'heading', 'level': 1, 'title': '另外一篇'}]},
             'metadata': {'id': 'another', 'type': 'other', 'title': '另外一篇'}},
        ]})
        loaded = load_note(self.root, {'path': 'previous.json', 'type': 'other', 'id': 'another'})
        self.assertEqual(loaded['body']['nodes'][0]['title'], '另外一篇')

    def test_lineup_hero_fills_missing_subfields_and_keeps_evidence(self):
        from workflow.knowledge_generation import run

        self.write('input.json', {'sources': [{'transcript': 'guide.txt'}], 'targets': [
            {'type': 'lineup', 'id': 'lineup', 'title': '测试阵容-常小娥', 'player_id': 'player:24',
             'sections': [{'title': '英雄', 'keys': ['牛魔']}]},
        ]})
        reply = {
            'action': 'write', 'hero_fields': {'作用': '买牌前查看当前手牌。', '觉醒需求': None, '等级投入': ' '},
            'kind': 'general_strategy', 'inference': False, 'evidence': [{'source': 'T1', 'first': 1, 'last': 1}],
        }

        def generate(_, __, prompt, **options):
            if prompt.startswith('# 阵容概览'):
                return '{}'
            inputs = prompt_context(prompt)
            return json.dumps(reply if inputs['field']['key'] == '牛魔' else {'action': 'gap'})

        with patch.object(run.providers, 'generate', side_effect=generate):
            self.assertEqual(run.main(['start', str(self.root / 'input.json'), '--root', str(self.root),
                                      '--run-dir', str(self.root / 'run'), '--output', str(self.root / 'notes.json')]), 0)
        row, = self.read('notes.json')['notes']
        hero = next(node for node in row['body']['nodes'] if node['type'] == 'entry' and node['key'] == '牛魔')
        labels = ['作用', '觉醒需求', '等级投入', '购买策略', '上阵时机', '出售时机', '使用技巧', '适合装备', '获得途径']
        positions = [hero['value'].index(label + '：') for label in labels]
        self.assertEqual(positions, sorted(positions))
        self.assertIn('作用：买牌前查看当前手牌。', hero['value'])
        self.assertIn('适合装备：待补充（填写装备正式名称、适合原因和实际效果，核对适用赛季。）', hero['value'])
        claim, = row['metadata']['claim_annotations']
        self.assertEqual(claim['evidence'][0]['paragraph_start'], 1)
        detail = self.read('notes-detail.json')
        self.assertEqual(detail['stages']['validate:lineup:' + hero['id']]['output']['hero_field_gaps'], labels[1:])

    def test_lineup_hero_keep_gap_and_protection_preserve_existing_text(self):
        from workflow.knowledge_generation.notes import field_result

        old = '牛魔可以做前排。购买策略：优先买第一张。　获得途径：待补充。旧提示。'
        node = {'id': 'hero', 'key': '牛魔', 'value': old}
        claim = {'id': 'old-claim', 'text_ref': 'hero', 'evidence': []}
        for action, protected in [('keep', False), ('gap', False), ('write', True)]:
            with self.subTest(action=action, protected=protected):
                value, claims, _, gaps = field_result({'action': action}, node, ('英雄',), [claim], protected,
                                                      {}, {}, {}, is_hero=True)
                if protected:
                    self.assertEqual(value, old)
                else:
                    self.assertIn('牛魔可以做前排。', value)
                    self.assertIn('购买策略：优先买第一张。', value)
                self.assertNotIn('购买策略', gaps)
                self.assertIn('获得途径', gaps)
                if not protected:
                    self.assertIn('获得途径：待补充（填写已确认的非普通商店获得途径，注明实际来源、前置条件和操作顺序。）', value)
                self.assertEqual(claims, [claim])
                repeated = field_result({'action': 'keep'}, {**node, 'value': value}, ('英雄',), [claim], protected,
                                        {}, {}, {}, is_hero=True)
                self.assertEqual(repeated[0], value)

    def test_lineup_hero_without_any_evidence_keeps_supported_old_text(self):
        from workflow.knowledge_generation.notes import field_result

        node = {'id': 'hero', 'key': '牛魔', 'value': '作用：承担前排。'}
        reply = {'action': 'write', 'hero_fields': {'上阵时机': '没有依据的上阵建议。'}}
        value, claims, _, gaps = field_result(reply, node, ('英雄',), [], False, {}, {}, {}, is_hero=True)
        self.assertIn('作用：承担前排。', value)
        self.assertNotIn('没有依据的上阵建议。', value)
        self.assertIn('上阵时机', gaps)
        self.assertEqual(claims, [])

    def test_new_lineup_export_binds_exactly_its_player_in_schema6(self):
        from workflow.knowledge_generation import run

        self.write('input.json', {'sources': [{'transcript': 'guide.txt'}], 'targets': [
            {'type': 'lineup', 'player_id': 'player:24', 'title': '测试阵容-常小娥', 'sections': []},
        ]})
        with patch.object(run.providers, 'generate', return_value='{"action":"gap"}'), patch('sys.stdout'):
            self.assertEqual(run.main(['start', str(self.root / 'input.json'), '--root', str(self.root),
                                      '--run-dir', str(self.root / 'run'), '--output', str(self.root / 'notes.json')]), 0)
        row, = self.read('notes.json')['notes']
        self.assertEqual(row['body']['semantics'], {
            'players': ['player:24'], 'required_factions': [], 'core_heroes': [],
            'compositions': {'early': [], 'middle': [], 'late': []}, 'ban_conditions': [], 'matchups': [],
        })
        self.assertEqual(row['metadata']['path'], 'knowledge/lineups/测试阵容-常小娥.json')

    def test_overview_uses_seasonal_hero_and_effect_ids_with_independent_evidence(self):
        from workflow.knowledge_generation import run

        note_id = 'lineup-test'
        (self.root / 'guide.txt').write_text('宫本武藏可承担当回合战力。宫本武藏可用教学长枪。\n精密协作适合后期。\n', encoding='utf-8')
        self.write('input.json', {'sources': [{'transcript': 'guide.txt'}], 'targets': [
            {'type': 'lineup', 'id': note_id, 'player_id': 'player:24', 'title': '测试阵容-常小娥',
             'seasons': ['S2']},
        ]})
        season = self.root / 'website-data/seasons/S2'
        season.mkdir(parents=True)
        self.write('website-data/seasons/S2/cards.json', [
            {'id': 's2:hero', 'official_id': 'hero-42', 'name': '宫本武藏', 'category': 'heroes', 'stats': {'法力值': '0/15'},
             'skills': [{'id': 'private-skill-key', 'official_id': '42', 'effect': '三连斩击'}], 'effect': '获得临时等级。'},
            {'id': 's2:effect', 'name': '精密协作', 'category': 'effect-cards', 'effect': '增加等级。'},
            {'id': 's2:equipment', 'name': '教学长枪', 'category': 'equipment', 'effect': '提高攻速。'},
        ])
        evidence = {'source': 'T1', 'first': 1, 'last': 1}

        def generate(_, __, prompt, **options):
            if prompt.startswith('# 知识槽位'):
                self.assertNotIn('cards', prompt_context(prompt))
                self.assertIn('宫本武藏 · s2:hero', prompt.split('# 卡牌参考', 1)[1])
                return json.dumps({'sections': [{'title': '英雄', 'keys': ['宫本武藏']}]})
            if prompt.startswith('# 阵容概览'):
                self.assertNotIn('cards', prompt_context(prompt))
                self.assertIn('精密协作 · s2:effect', prompt.split('# 卡牌参考', 1)[1])
                return json.dumps({'compositions': {'middle': [
                    {'hero': 's2:hero', 'role': '临时战力', 'necessity': 'optional', 'evidence': [evidence]},
                ]}, 'effect_cards': [{'id': 's2:effect', 'evidence': [{**evidence, 'first': 2, 'last': 2}]}]})
            data = prompt_context(prompt)
            if data['field']['section'] == ['核心原理']:
                reference = prompt.split('# 卡牌参考\n\n', 1)[1].split('\n\n# 来源文字稿', 1)[0]
                self.assertIn('宫本武藏 · s2:hero', reference)
                self.assertNotIn('精密协作', reference)
            if data['field']['key'] == '宫本武藏':
                self.assertNotIn('cards', data)
                self.assertNotIn('hero_cards', data)
                reference = prompt.split('# 卡牌参考\n\n', 1)[1].split('\n\n# 来源文字稿', 1)[0]
                self.assertIn('宫本武藏 · s2:hero · 当前英雄', reference)
                self.assertIn('教学长枪 · s2:equipment', reference)
                self.assertNotIn('精密协作', reference)
                self.assertNotIn('player:24', reference)
                self.assertIn('精密协作适合后期。', prompt)
                self.assertIn('法力值：0/15', reference)
                self.assertNotIn('official_id', reference)
                self.assertNotIn('private-skill-key', reference)
                return json.dumps({'action': 'write', 'value': '低法力上限让三连斩击能较快补伤害。',
                                   'kind': 'mechanic', 'inference': True, 'evidence': [evidence],
                                   'quotes': [{'season': 'S2', 'entity': 's2:hero', 'text': '三连斩击'}]})
            return '{"action":"gap"}'

        with patch.object(run.providers, 'generate', side_effect=generate):
            self.assertEqual(run.main(['start', str(self.root / 'input.json'), '--root', str(self.root),
                                      '--run-dir', str(self.root / 'run'), '--output', str(self.root / 'notes.json')]), 0)
        row, = self.read('notes.json')['notes']
        self.assertNotIn('modes', row['metadata'])
        semantics = row['body']['semantics']
        self.assertEqual(semantics['compositions']['middle'],
                         [{'hero': 's2:hero', 'role': '临时战力', 'necessity': 'optional'}])
        self.assertEqual(semantics['overview']['presets'][0]['effect_cards'], ['s2:effect'])
        detail = self.read('notes-detail.json')
        stage = detail['stages']['lineup-overview:' + note_id]
        self.assertIn('lineup-overview:' + note_id, detail['notes'][note_id]['overview_stage_ids'])
        self.assertNotIn('lineup-overview:' + note_id, next(iter(detail['notes'][note_id]['nodes'].values()))['stage_ids'])
        self.assertEqual(stage['output']['evidence']['middle:s2:hero'][0]['paragraph_start'], 1)
        self.assertEqual(stage['output']['evidence']['effect_cards:s2:effect'][0]['paragraph_start'], 2)

    def test_detected_mode_requires_direct_source_and_overview_checks_card_category(self):
        from workflow.knowledge_generation.lineup_overview import overview_result

        evidence = [{'source': 'T1', 'first': 1, 'last': 1}]
        sources = {'T1': {'source': 'doc-example', 'segments': [{'text': '这个打法用于万象速决。'}]}}
        cards = {'S2': {'card:example': {'category': 'heroes'}}}
        reply = {'modes': [{'name': '万象速决', 'evidence': evidence}]}
        self.assertEqual(overview_result(reply, cards, sources)['modes'], ['万象速决'])
        reply['modes'][0]['name'] = '万象大赛'
        with self.assertRaisesRegex(ValueError, '引用的来源原文'):
            overview_result(reply, cards, sources)
        with self.assertRaisesRegex(ValueError, '对应类别'):
            overview_result({'effect_cards': [{'id': 'card:example', 'evidence': evidence}]}, cards, sources)


if __name__ == '__main__':
    unittest.main()
