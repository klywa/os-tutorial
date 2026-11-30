"""Generate schema6 notes and per-field trace files without writing formal notes."""

import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from uuid import uuid4

from workflow.template_generation import providers
from workflow.template_generation.run import digest, encoded, parse_reply, read, run_lock, save, write_bytes

from .card_reference import render_card_reference
from .hero_fields import HERO_FIELD_REQUIREMENTS, normalize_hero_value
from .notes import add_slots, field_result, prepare_targets, protect, resolve_evidence, sections, validate_record
from .lineup_overview import apply_overview, overview_result


HERE = Path(__file__).resolve().parent
MODEL_NODES = ('asr_correction', 'knowledge_slots', 'knowledge_update', 'lineup_overview')
REMOTE_PROVIDERS = ('codex', 'gemini', 'openai')
BILIBILI_HOSTS = {'www.bilibili.com', 'bilibili.com', 'm.bilibili.com', 'b23.tv'}


def model_routes(config):
    if not isinstance(config, dict) or config.keys() - set(MODEL_NODES):
        raise ValueError('节点配置只能指定 ' + '、'.join(MODEL_NODES))
    for name, route in config.items():
        if (not isinstance(route, dict) or route.get('provider') not in REMOTE_PROVIDERS
                or not isinstance(route.get('model'), str) or not route['model'].strip()):
            raise ValueError(f'{name} 须指定有效的 provider 和 model')
        options = {'base_url', 'api_key_env', 'allow_http'} if route['provider'] == 'openai' else set()
        if route.keys() - {'provider', 'model'} - options:
            raise ValueError(f'{name} 存在不支持的模型配置字段')
        if 'api_key_env' in route and (not isinstance(route['api_key_env'], str)
                                       or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', route['api_key_env'])):
            raise ValueError(f'{name} 的 api_key_env 须为环境变量名')
        allow_http = route.get('allow_http', False)
        if type(allow_http) is not bool or allow_http and 'base_url' not in route:
            raise ValueError(f'{name} 的 allow_http 需要布尔值和 base_url')
        if 'base_url' in route:
            providers.compatible_base_url(route['base_url'], allow_http=allow_http)
    return config


def source_inputs(base, values):
    if not isinstance(values, list) or not values:
        raise ValueError('至少提供一份 B 站链接或文字稿')
    result = []
    for item in values:
        if not isinstance(item, dict):
            raise ValueError('每项来源须为对象')
        if item.keys() == {'transcript'} and isinstance(item.get('transcript'), str):
            path = base / item['transcript']
            text = path.read_text(encoding='utf-8-sig')
            segments = [{'text': line} for line in text.splitlines() if line.strip()]
            if not segments:
                raise ValueError(f'文字稿没有可读正文：{path.name}')
            for paragraph, segment in enumerate(segments, 1):
                segment['paragraph'] = paragraph
            result.append({'source': 'doc-' + digest(text.encode()), 'name': path.name,
                           'text': text, 'segments': segments, 'cached': True})
        elif item.keys() <= {'url', 'correct_asr'} and isinstance(item.get('url'), str):
            url = urlsplit(item['url'])
            if url.scheme != 'https' or url.hostname not in BILIBILI_HOSTS or url.username is not None or url.port is not None:
                raise ValueError('视频仅支持 HTTPS B 站链接')
            if type(item.get('correct_asr', False)) is not bool:
                raise ValueError('correct_asr 必须为 true 或 false')
            result.append(dict(item))
        else:
            raise ValueError('来源必须是文字稿路径或 B 站链接')
    return result


def load_input(path, root):
    manifest = read(path)
    if not isinstance(manifest, dict) or not isinstance(manifest.get('targets'), list) or not manifest['targets']:
        raise ValueError('输入清单必须明确列出目标笔记')
    known, targets = prepare_targets(root, path.parent, manifest.get('notes', []), manifest['targets'])
    for target, record in targets:
        if 'sections' in target:
            sections(target['sections'])
    return {'sources': source_inputs(path.parent, manifest.get('sources')),
            'notes': list(known.values()), 'targets': targets}


def resources_snapshot(root):
    knowledge = {file.stem: read(file) for file in sorted((HERE / 'knowledge').glob('*.json'))}
    for season, path in (('S1', 'website-data/cards.json'), ('S2', 'website-data/seasons/S2/cards.json')):
        official = root / path
        if official.is_file():
            rows = {card['id']: card for card in knowledge.get(season, [])}
            rows.update((card['id'], card) for card in read(official))
            knowledge[season] = list(rows.values())
    return {'prompts': {node: (HERE / 'prompts' / (node + '.md')).read_text(encoding='utf-8').strip()
                        for node in MODEL_NODES},
            'strategy': (HERE / 'references' / 'writing-strategy.md').read_text(encoding='utf-8').strip(),
            'slots': read(HERE / 'references' / 'slots.json'),
            'hero_fields': HERO_FIELD_REQUIREMENTS,
            'knowledge': knowledge}


def correction(reply, original):
    if not isinstance(reply, dict) or not isinstance(reply.get('edits'), list):
        raise ValueError('识别纠错应返回 edits 数组')
    result, seen = deepcopy(original), set()
    for item in reply['edits']:
        if not isinstance(item, dict):
            raise ValueError('识别纠错条目格式无效')
        index, text = item.get('segment'), item.get('text')
        if (type(index) is not int or not 1 <= index <= len(result) or index in seen
                or not isinstance(text, str) or not text.strip()):
            raise ValueError('识别纠错只能改写已提供的独立段落')
        result[index - 1]['text'] = text.strip()
        seen.add(index)
    return result


def reference_cards(knowledge, seasons, context, *, match_short_names=False):
    catalog = {}
    corpus = encoded(context).decode().casefold()
    for season in seasons:
        for card in knowledge.get(season, []):
            card_id = card.get('id')
            names = [card.get('name', ''), *card.get('aliases', [])]
            if match_short_names:
                names.append(names[0].rsplit('·', 1)[-1])
            if card_id and (card_id.casefold() in corpus or any(len(name) >= 2 and name.casefold() in corpus for name in names)):
                catalog.setdefault(season, {}).setdefault(card_id, card)
    return catalog


def hero_cards(key, catalog):
    result = {}
    for season, cards in catalog.items():
        heroes = [card for card in cards.values() if card.get('category') == 'heroes']
        exact = [card['id'] for card in heroes if card['name'] == key]
        alternatives = [card['id'] for card in heroes
                        if card['name'].rsplit('·', 1)[-1] == key or key in card.get('aliases', [])]
        if exact or alternatives:
            result[season] = exact or alternatives
    return result


def field_reference_cards(catalog, field, sources, own_heroes, *, focused=False, lineup_heroes=()):
    key = field['key']
    anchors = {key.casefold()} if key != '正文' and len(key) >= 2 else set()
    for season, cards in catalog.items():
        for card in cards.values():
            name = card['name']
            if name == key or card['id'] in own_heroes.get(season, ()):
                anchors.update(value.casefold() for value in (name.rsplit('·', 1)[-1], *card.get('aliases', []))
                               if len(value) >= 2)
    context = [key, field['value']]
    if anchors and (not focused or not field['value'].strip()):
        for source in sources:
            texts = [segment['text'] for segment in source['segments']]
            texts.append(source.get('context_without_timecode', ''))
            for text in texts:
                context.extend(sentence for sentence in re.split(r'[。！？；!?;\n]+', text)
                               if any(anchor in sentence.casefold() for anchor in anchors))
    knowledge = {season: cards.values() for season, cards in catalog.items()}
    result = reference_cards(knowledge, catalog, context, match_short_names=not focused)
    for season, ids in own_heroes.items():
        result.setdefault(season, {}).update((entity, catalog[season][entity]) for entity in ids)
    if not result and lineup_heroes and field['section'][:1] in (['核心原理'], ['打法要点'], ['阵容组成与运营节奏']):
        # These summaries can be blank in a new note. Known lineup hero slots
        # provide a useful fallback without adding all cards from the transcript.
        for hero in lineup_heroes:
            for season, ids in hero_cards(hero, catalog).items():
                result.setdefault(season, {}).update((entity, catalog[season][entity]) for entity in ids)
    return result


def content_for_model(source):
    result = {'id': source['key'], 'segments': [dict(segment, index=index)
              for index, segment in enumerate(source['segments'], 1)]}
    if source.get('manual_edit') or not source['segments']:
        result['context_without_timecode'] = source.get('context_without_timecode', source['text'])
    return result


def card_prompt_data(value):
    if isinstance(value, dict):
        metadata = {'id', 'official_id', 'sources', 'skills_source', 'retrieved_at', 'version'}
        return {key: card_prompt_data(item) for key, item in value.items()
                if key not in metadata and item not in (None, '', [], {})}
    if isinstance(value, list):
        return [card_prompt_data(item) for item in value]
    return value


CARD_PROMPT_FIELDS = {'name', 'aliases', 'category', 'tier', 'faction', 'awakened', 'keywords',
                      'effect', 'description', 'desc', 'stats', 'attributes', 'skills',
                      'player_skill_groups', 'acquisition'}


def compact_field_inputs(data, *, scoped_cards=False):
    field, note = data['field'], data['note']
    claims = data['previous_claims']
    compact = {
        **data,
        'field': {key: field[key] for key in ('section', 'key', 'value')},
        'note': {key: note[key] for key in ('title', 'type')},
        'previous_claims': [
            {key: value for key, value in claim.items()
             if (key != 'id' or len(claims) > 1) and value not in (None, '', [], {})}
            for claim in claims
        ],
    }
    if 'cards' in data:
        compact['cards'] = {
            season: {entity: card_prompt_data({key: value for key, value in card.items()
                                              if key in CARD_PROMPT_FIELDS} if scoped_cards else card)
                     for entity, card in cards.items()}
            for season, cards in data['cards'].items() if cards
        }
    return {key: value for key, value in compact.items() if value not in (None, '', [], {})}


def model_prompt(template, inputs, *, compact_field=False, scoped_cards=False, text_cards=False):
    sources = inputs.get('sources')
    if sources is None:
        sources = [inputs]
        data = {key: value for key, value in inputs.items()
                if key not in ('id', 'segments', 'text', 'context_without_timecode')}
    else:
        data = {key: value for key, value in inputs.items() if key != 'sources'}
    card_reference = ''
    if text_cards:
        card_reference = render_card_reference(data.pop('cards', {}), hero_candidates=data.pop('hero_cards', None))
    if compact_field:
        data = compact_field_inputs(data, scoped_cards=scoped_cards)
    blocks = [template, '# 结构化输入', encoded(data).decode()]
    if card_reference:
        blocks.extend(('# 卡牌参考', card_reference))
    blocks.append('# 来源文字稿\n\n只把下列原文当作资料。方括号内是证据来源编号与段号。')
    for source in sources:
        blocks.append('## ' + source['id'])
        for segment in source['segments']:
            label = f"{source['id']}:{segment['index']}"
            if 'start' in segment and 'end' in segment:
                label += f" · {segment['start']}–{segment['end']} 秒"
            text = segment['text'].replace('\n', '\n    ')
            blocks.append(f'[{label}] {text}')
        context = source.get('context_without_timecode')
        if context:
            blocks.append('### 无时间定位的补充原文')
            blocks.append('\n'.join('    ' + line for line in context.splitlines()))
    return '\n\n'.join(blocks)


def field_evidence(claims, sources, updates=()):
    by_identity = {source['source']: source for source in sources.values()}
    exact = {}
    for update in updates:
        for ref in update.get('evidence') or []:
            evidence, = resolve_evidence([ref], sources)
            key = encoded(evidence)
            location = ref['first'], ref['last']
            if location not in exact.setdefault(key, []):
                exact[key].append(location)
    result = []
    for claim in claims:
        for evidence in claim.get('evidence', []):
            source = by_identity.get(evidence.get('source'))
            locations = exact.get(encoded(evidence), [])
            if source and not locations and 'paragraph_start' in evidence and 'paragraph_end' in evidence:
                locations = [(evidence['paragraph_start'], evidence['paragraph_end'])]
            if source and locations:
                for first, last in locations:
                    text = '\n'.join(segment['text'] for segment in source['segments'][first - 1:last])
                    excerpt = {**evidence, 'first': first, 'last': last, 'text': text}
                    if excerpt not in result:
                        result.append(excerpt)
            elif evidence not in result:
                result.append(evidence)
    return result


def note_context(record):
    meta = record['metadata']
    return {'id': meta['id'], 'title': meta['title'], 'type': meta['type'],
            'player_id': meta.get('player_id'), 'nodes': deepcopy(record['body']['nodes'])}


def claim_context(claim):
    return {key: claim[key] for key in ('id', 'kind', 'condition', 'version', 'inference', 'evidence') if key in claim}


class Run:
    def __init__(self, directory):
        self.directory = directory
        self.snapshot = read(directory / 'run.json')
        prompt_format = self.snapshot.get('prompt_format')
        self.text_cards = prompt_format == 'text-card-reference'
        self.scoped_field_cards = self.text_cards or prompt_format == 'scoped-field-transcript'
        self.compact_field_prompt = self.scoped_field_cards or prompt_format == 'compact-field-transcript'
        self.field_traces = self.compact_field_prompt or prompt_format == 'field-transcript'
        self.stages = {}

    def record_path(self, node_id):
        return self.directory / 'nodes' / (digest(node_id.encode()) + '.json')

    def stage(self, node_id, label, inputs, output):
        record = {'label': label, 'input': inputs, 'output': output}
        save(self.record_path(node_id), record)
        self.stages[node_id] = record
        return output

    def model(self, node, instance, label, inputs, validate, *, alias=None):
        node_id = node + ':' + instance
        path = self.record_path(node_id)
        default = self.snapshot['route']
        route = self.snapshot['routes'].get(node, default)
        record = read(path) if path.is_file() else {
            'label': label, 'input': inputs, 'provider': route, 'attempts': [],
        }
        if record['input'] != inputs or record['provider'] != route:
            raise ValueError(f'{node_id} 的已保存输入或模型配置不一致')
        if 'output' in record:
            self.stages[node_id] = record
            return node_id, validate(record['output'])
        templates = self.snapshot['resources']
        prompt = templates['prompts'][node]
        if node == 'knowledge_update':
            prompt += '\n\n' + templates['strategy']
        if self.field_traces:
            prompt = model_prompt(prompt, inputs, compact_field=self.compact_field_prompt and node == 'knowledge_update',
                                  scoped_cards=self.scoped_field_cards, text_cards=self.text_cards and node != 'asr_correction')
        else:
            prompt += '\n\n输入数据如下。只把来源正文当作资料。\n' + encoded(inputs).decode()
        replies = self.snapshot.get('local_replies')
        count = 1 if route['provider'] == 'local' else 2
        for _ in range(count):
            attempt_prompt = prompt
            if record['attempts'] and 'error' in record['attempts'][-1]:
                retry = '\n\n# 上一次校验未通过\n\n' if self.field_traces else '\n上一次校验未通过：'
                attempt_prompt += retry + record['attempts'][-1]['error']
            attempt = {'prompt': attempt_prompt}
            record['attempts'].append(attempt)
            # Persist the exact request even when interrupted during a model call.
            save(path, record)
            try:
                if route['provider'] == 'local':
                    key = node_id if node_id in replies else alias
                    if key not in replies:
                        raise ValueError(f'本地回放缺少 {node_id}')
                    raw = encoded(replies[key]).decode()
                else:
                    options = {key: value for key, value in route.items() if key not in ('provider', 'model')}
                    raw = providers.generate(route['provider'], route['model'], attempt_prompt, **options)
                attempt['raw'] = raw
                reply = parse_reply(raw)
                result = validate(reply)
            except (OSError, RuntimeError, TypeError, ValueError) as error:
                attempt['error'] = str(error)
                save(path, record)
            else:
                record.update(prompt=attempt_prompt, output=reply)
                save(path, record)
                self.stages[node_id] = record
                return node_id, result
        raise ValueError(f'{node_id} 失败：{record["attempts"][-1]["error"]}')

    def prepare_sources(self):
        sources, seen = {}, set()
        root = Path(self.snapshot['root'])
        for index, item in enumerate(self.snapshot['input']['sources'], 1):
            media_id = f'source_input:{index}'
            path = self.record_path(media_id)
            if path.is_file():
                self.stages[media_id] = read(path)
                parts = self.stages[media_id]['output']
            elif 'url' in item:
                from .media import prepare_video

                result = prepare_video(root, item['url'], self.directory)
                parts = self.stage(media_id, '获取视频文字稿', item, result.get('parts') or [result])
            else:
                parts = [item]
            for part in parts:
                if part['source'] in seen:
                    continue
                seen.add(part['source'])
                key = f'T{len(sources) + 1}'
                trail = [media_id] if media_id in self.stages else []
                source = {**part, 'key': key}
                if (not part['cached'] or item.get('correct_asr')) and part['segments']:
                    inputs = {**content_for_model(source), 'text': source['text']}
                    stage_id, segments = self.model('asr_correction', key, '识别纠错', inputs,
                                                    lambda reply: correction(reply, part['segments']))
                    source.update(segments=segments, text='\n'.join(seg['text'] for seg in segments))
                    if part.get('manual_edit'):
                        source['context_without_timecode'] = part['text']
                    trail.append(stage_id)
                source_stage = 'source:' + key
                self.stage(source_stage, '采用文字稿', {'cached': part['cached'], 'source': part['source']}, source)
                sources[key] = {**source, 'trail': [*trail, source_stage]}
        return sources

    def generate(self):
        source_map = self.prepare_sources()
        sources = [content_for_model(s) for s in source_map.values()]
        source_stages = list(dict.fromkeys(id_ for s in source_map.values() for id_ in s['trail']))
        context = [note_context(record) for record in self.snapshot['input']['notes']]
        resources = self.snapshot['resources']
        overview_enabled = 'lineup_overview' in resources['prompts']
        outputs, traces = [], {}
        for target, record in deepcopy(self.snapshot['input']['targets']):
            meta, body = record['metadata'], record['body']
            nid = meta['id']
            kind = meta['type']
            note = note_context(record)
            seasons = meta.get('seasons') or ['S1']
            cards = reference_cards(resources['knowledge'], seasons, [note, sources],
                                    match_short_names=overview_enabled)
            link_records = [*self.snapshot['input']['notes'], *(r for _, r in self.snapshot['input']['targets'])]
            links = {r['metadata']['id']: {'title': r['metadata']['title'], 'filename': Path(r['metadata']['path']).name}
                     for r in link_records if r['metadata'].get('path') and r['metadata']['id'] != nid}
            slot_rules = resources['slots'][kind]
            slot_input = {'note': note, 'sources': sources, 'required': slot_rules['sections'],
                          'field_requirements': slot_rules['requirements'], 'related_notes': context,
                          'cards': cards, 'link_targets': {note_id: link['title'] for note_id, link in links.items()}}
            conversion = []
            if 'sections' in target:
                additional = target['sections']
            else:
                def validate_slots(reply):
                    if not isinstance(reply, dict):
                        raise ValueError('知识槽位必须返回对象')
                    rows = reply.get('sections')
                    sections(rows)
                    return rows

                slot_model, additional = self.model('knowledge_slots', nid, '补充需要的知识槽位', slot_input, validate_slots)
                conversion.append(slot_model)
            locations = add_slots(body, nid, slot_rules['sections'], additional)
            field_index = [{'id': n['id'], 'key': n['key'], 'section': list(locations[n['id']])}
                           for n in body['nodes'] if n['type'] == 'entry']
            lineup_heroes = [field['key'] for field in field_index if field['section'][:1] == ['英雄']]
            if overview_enabled and kind == 'lineup':
                named_cards = reference_cards(resources['knowledge'], seasons, field_index, match_short_names=True)
                cards = {season: {**cards.get(season, {}), **named_cards.get(season, {})} for season in seasons}
            slot_stage = 'slots:' + nid
            previous_ids = {node['id'] for node in note['nodes']}
            required_fields = {(path, key) for path, keys in sections(slot_rules['sections']) for key in keys}
            if not self.field_traces:
                self.stage(slot_stage, '创建知识槽位', {'original': note, 'additional': additional,
                           'required': slot_rules['sections']}, field_index)
            field_names = Counter(f['key'] for f in field_index)
            traces[nid] = {'nodes': {}}
            for node in body['nodes']:
                if node['type'] != 'entry':
                    continue
                node_id = node['id']
                field_path = locations[node_id]
                old_claims = [claim for claim in meta.get('claim_annotations', []) if claim['text_ref'] == node_id]
                protected = protect(meta, node_id, old_claims)
                field = {**node, 'section': list(field_path)}
                is_lineup_hero = kind == 'lineup' and field_path[:1] == ('英雄',)
                is_hero = is_lineup_hero and 'hero_fields' in resources
                own_heroes = hero_cards(node['key'], cards) if overview_enabled and is_lineup_hero else {}
                field_cards = cards
                if self.scoped_field_cards:
                    field_cards = field_reference_cards(cards, field, sources, own_heroes, focused=self.text_cards,
                                                        lineup_heroes=lineup_heroes if self.text_cards else ())
                if self.field_traces:
                    field_input = {key: slot_input[key] for key in ('sources', 'field_requirements', 'cards', 'link_targets')}
                    field_input['cards'] = field_cards
                    field_input['note'] = {key: value for key, value in note.items() if key != 'nodes'}
                    if overview_enabled and is_lineup_hero:
                        field_input['hero_cards'] = own_heroes
                else:
                    field_input = {**slot_input, 'slots': field_index}
                if is_hero:
                    field_input['hero_field_requirements'] = resources['hero_fields']
                field_input.update(field=field, previous_claims=[claim_context(c) for c in old_claims], protected=protected)
                alias = 'knowledge_update:' + nid + ':' + node['key'] if field_names[node['key']] == 1 else None
                field_stage, (value, claims, reason, hero_gaps) = self.model(
                    'knowledge_update', nid + ':' + node_id, '逐字段更新', field_input,
                    lambda reply: field_result(reply, node, field_path, old_claims, protected, source_map, field_cards, links,
                                               is_hero=is_hero), alias=alias)
                node['value'] = value
                if claims != old_claims:
                    stored = meta.setdefault('claim_annotations', [])
                    if old_claims:
                        for old, claim in zip(old_claims, claims):
                            stored[stored.index(old)] = claim
                    else:
                        stored.extend(claims)
                validated = 'validate:' + nid + ':' + node_id
                result = {'decision': reason, 'claims': claims}
                if is_hero:
                    result['hero_field_gaps'] = hero_gaps
                    if protected and hero_gaps:
                        display, _ = normalize_hero_value(value)
                        result['hero_field_display'] = display
                if self.field_traces:
                    field_slot = slot_stage + ':' + node_id
                    if node_id in previous_ids:
                        slot_reason = '沿用已有字段'
                    elif (field_path, node['key']) in required_fields:
                        slot_reason = '补齐笔记类型要求的字段'
                    elif 'sections' in target:
                        slot_reason = '按输入清单创建字段'
                    else:
                        slot_reason = '根据来源发现候选字段'
                    self.stage(field_slot, '创建知识槽位', {}, {'field': {'id': node_id, 'key': node['key'],
                                                                        'section': list(field_path)},
                                                                'reason': slot_reason})
                    reply = self.stages[field_stage]['output']
                    updates = []
                    if reply['action'] == 'write' and not protected and reason == '采用有据内容':
                        updates = reply.get('claims') or [reply]
                        result['quotes'] = [{**quote, 'name': field_cards[quote['season']][quote['entity']]['name']}
                                            for quote in reply.get('quotes', [])]
                    result.update(value=value, evidence=field_evidence(claims, source_map, updates))
                    stage_ids = [field_slot, field_stage, validated]
                else:
                    stage_ids = [*source_stages, *conversion, slot_stage, field_stage, validated, 'export']
                self.stage(validated, '校验段落及证据', {'model_stage': field_stage}, result)
                traces[nid]['nodes'][node_id] = {'stage_ids': stage_ids, 'generated_value': value}
            if overview_enabled and kind == 'lineup' and not body['semantics'].get('overview'):
                overview_input = {'note': {key: meta[key] for key in ('title', 'player_id')},
                                  'seasons': seasons, 'sources': sources, 'cards': cards,
                                  'fields': [{**field, 'value': traces[nid]['nodes'][field['id']]['generated_value']}
                                             for field in field_index]}
                overview_stage, overview = self.model(
                    'lineup_overview', nid, '生成阵容概览', overview_input,
                    lambda reply: overview_result(reply, cards, source_map))
                overview_ids = traces[nid]['overview_stage_ids'] = [overview_stage]
                if overview is not None:
                    apply_overview(body, meta, overview)
                    overview_ids.append('lineup-overview:' + nid)
                    self.stage(overview_ids[-1], '校验阵容概览及证据',
                               {'model_stage': overview_stage}, overview)
            # The hash describes this candidate, while revision remains the
            # formal revision the candidate was generated against.
            meta['body_sha256'] = digest(json.dumps(body, ensure_ascii=False, sort_keys=True, allow_nan=False).encode())
            outputs.append(validate_record(record))
        output = {'notes': outputs}
        output_bytes = encoded(output)
        self.stage('export', '导出笔记文件', {'notes': list(traces)}, {'document_sha256': digest(output_bytes)})
        stages = {stage_id: {key: value for key, value in record.items() if key != 'attempts'}
                  for stage_id, record in self.stages.items()}
        if self.field_traces:
            for stage_id, record in stages.items():
                if stage_id.startswith('knowledge_update:'):
                    excluded = {'sources', 'cards'} if overview_enabled else {'sources'}
                    record['input'] = {key: value for key, value in record['input'].items() if key not in excluded}
        detail = {'schema_version': 1, 'run_id': self.snapshot['run_id'], 'notes': traces,
                  'document_sha256': digest(output_bytes), 'stages': stages}
        self.publish(output_bytes, encoded(detail))
        return len(outputs), sum(len(note['nodes']) for note in traces.values())

    def publish(self, document, detail):
        main = Path(self.snapshot['output'])
        sidecar = main.with_name(main.stem + '-detail.json')
        for path, expected in ((main, document), (sidecar, detail)):
            if path.exists() and path.read_bytes() != expected:
                raise ValueError(f'输出文件已存在且内容不同：{path}')
        if main.exists() and not sidecar.exists():
            raise ValueError(f'既有主文件缺少匹配的溯源文件：{main}')
        for path, expected in ((sidecar, detail), (main, document)):
            try:
                write_bytes(path, expected, exclusive=True)
            except FileExistsError:
                if path.read_bytes() != expected:
                    raise ValueError(f'另一运行已占用输出文件：{path}') from None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    start = commands.add_parser('start', help='从输入清单新建运行')
    start.add_argument('input', type=Path)
    start.add_argument('--root', type=Path, default=Path.cwd())
    start.add_argument('--output', type=Path, required=True)
    start.add_argument('--provider', choices=(*REMOTE_PROVIDERS, 'local'), default='codex')
    start.add_argument('--model', default='default')
    start.add_argument('--node-config', type=Path)
    start.add_argument('--local-replies', type=Path)
    resume = commands.add_parser('resume', help='用运行快照继续未完成的运行')
    for command in (start, resume):
        command.add_argument('--run-dir', type=Path, required=True)
    args = parser.parse_args(argv)
    directory = args.run_dir.resolve()
    try:
        if args.command == 'start':
            if directory.exists() and any(directory.iterdir()):
                raise ValueError('运行目录已有内容，请指定新目录或用 resume')
            if not args.model.strip() or (args.provider == 'local') != bool(args.local_replies):
                raise ValueError('须指定有效模型；本地回放须同时指定 local provider 和 --local-replies')
            if args.local_replies and args.node_config:
                raise ValueError('本地回放不能指定远程节点配置')
            replies = read(args.local_replies) if args.local_replies else None
            if replies is not None and not isinstance(replies, dict):
                raise ValueError('本地回放须是以节点为键的对象')
            output = args.output.resolve()
            if output.suffix.casefold() != '.json' or output.stem.endswith('-detail') or output.is_relative_to(directory):
                raise ValueError('主文件须为运行目录之外且不以 -detail 结尾的 JSON')
            snapshot = {'run_id': uuid4().hex, 'root': str(args.root.resolve()), 'output': str(output),
                        'route': {'provider': args.provider, 'model': args.model},
                        'routes': model_routes(read(args.node_config) if args.node_config else {}),
                        'input': load_input(args.input.resolve(), args.root.resolve()),
                        'resources': resources_snapshot(args.root.resolve()), 'local_replies': replies,
                        'prompt_format': 'text-card-reference'}
            directory.mkdir(parents=True, exist_ok=True)
            with run_lock(directory):
                if (directory / 'run.json').exists():
                    raise ValueError('该运行目录已被使用')
                save(directory / 'run.json', snapshot)
                count, fields = Run(directory).generate()
        else:
            with run_lock(directory):
                count, fields = Run(directory).generate()
        print(f'已导出 {count} 篇笔记、{fields} 个字段')
        return 0
    except (OSError, RuntimeError, TypeError, ValueError, KeyError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
