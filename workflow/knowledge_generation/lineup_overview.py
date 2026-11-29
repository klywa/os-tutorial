"""Validate sourced lineup choices and project them into the shared note schema."""

from .notes import LINEUP_MODES, resolve_evidence


STAGES = ('early', 'middle', 'late')
SCOPES = {'early': '前期', 'middle': '中期', 'late': '后期', 'core_heroes': '核心英雄',
          'effect_cards': '推荐效果牌', 'talents': '推荐天赋'}


def overview_result(reply, cards, sources):
    if not isinstance(reply, dict):
        raise ValueError('阵容概览须返回对象')
    if reply.get('action') == 'gap':
        return None
    if set(reply) - {'compositions', 'core_heroes', 'effect_cards', 'talents', 'description', 'modes'}:
        raise ValueError('阵容概览含未知字段')
    by_id = {entity: card for season in cards.values() for entity, card in season.items()}
    evidence = {}
    evidence_groups = []

    def rows(values):
        if not isinstance(values, list) or any(not isinstance(row, dict) for row in values):
            raise ValueError('阵容概览中的成员、推荐和模式须逐项列出')
        return values

    def add_evidence(key, label, row):
        if key in evidence:
            raise ValueError('阵容概览在同一列表中引用了重复的条目')
        evidence[key] = resolve_evidence(row.get('evidence'), sources)
        excerpts = []
        for ref in row['evidence']:
            location, = resolve_evidence([ref], sources)
            first, last = ref['first'], ref['last']
            text = '\n'.join(segment['text'] for segment in sources[ref['source']]['segments'][first - 1:last])
            excerpt = {**location, 'first': first, 'last': last, 'text': text}
            if excerpt not in excerpts:
                excerpts.append(excerpt)
        evidence_groups.append({'label': label, 'evidence': excerpts})

    def card_id(row, key, category, scope):
        entity = row.get(key)
        if not isinstance(entity, str) or by_id.get(entity, {}).get('category') != category:
            raise ValueError(f'阵容概览的 {scope} 须使用所给卡库中对应类别的 ID')
        add_evidence(f'{scope}:{entity}', f"{SCOPES[scope]} · {by_id[entity]['name']}", row)
        return entity

    compositions = reply.get('compositions', {})
    if not isinstance(compositions, dict) or compositions.keys() - set(STAGES):
        raise ValueError('阵容概览阶段须为 early、middle 或 late')
    selections = {stage: [] for stage in STAGES}
    for stage, members in compositions.items():
        for row in rows(members):
            hero = card_id(row, 'hero', 'heroes', stage)
            role = row.get('role')
            necessity = row.get('necessity')
            if not isinstance(role, str) or not role.strip() or necessity not in ('required', 'optional'):
                raise ValueError('概览英雄须注明本阶段的实际职责和必要性')
            selections[stage].append({'hero': hero, 'role': role.strip(), 'necessity': necessity})
    result = {'compositions': selections, 'evidence': evidence, 'evidence_groups': evidence_groups}
    for key, category in (('core_heroes', 'heroes'), ('effect_cards', 'effect-cards'), ('talents', 'talents')):
        result[key] = [card_id(row, 'id', category, key) for row in rows(reply.get(key, []))]

    if 'description' in reply:
        row = reply['description']
        if not isinstance(row, dict) or not isinstance(row.get('text'), str) or not row['text'].strip():
            raise ValueError('阵容说明须为带证据的正文')
        add_evidence('description', '阵容说明', row)
        result['description'] = row['text'].strip()

    modes = []
    for row in rows(reply.get('modes', [])):
        mode = row.get('name')
        if mode not in LINEUP_MODES:
            raise ValueError('阵容概览使用了未知适用模式')
        add_evidence(f'mode:{mode}', '适用模式 · ' + mode, row)
        if not any(mode in segment['text'] for ref in row['evidence']
                   for segment in sources[ref['source']]['segments'][ref['first'] - 1:ref['last']]):
            raise ValueError('适用模式须在引用的来源原文中明确出现')
        modes.append(mode)
    result['modes'] = modes
    return result


def apply_overview(body, metadata, result):
    from frontend.server import workspace
    from overview import default_overview

    semantic = body['semantics']
    for key, value in workspace.default_meta({}).items():
        semantic.setdefault(key, value)
    for stage, members in result['compositions'].items():
        if not semantic['compositions'].get(stage):
            semantic['compositions'][stage] = members
    if not semantic['core_heroes']:
        semantic['core_heroes'] = result['core_heroes']
    has_overview_data = (result.get('description') or result['effect_cards'] or result['talents']
                         or result['core_heroes'] or any(result['compositions'].values()))
    if not semantic.get('overview') and has_overview_data:
        semantic['overview'] = default_overview(semantic)
        for preset in semantic['overview']['presets']:
            preset.update(description=result.get('description', ''), effect_cards=result['effect_cards'],
                          talents=result['talents'])
    if not metadata.get('modes') and result['modes']:
        metadata['modes'] = result['modes']
