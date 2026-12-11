"""Optional presentation metadata. Members remain owned by compositions/variants."""
from copy import deepcopy
import re

STAGES = ('early','middle','late')
PLAYER_SKILL_FIELDS = ('skills', 'secret', 'exclusive')


def default_overview(meta):
    variants = meta.get('late_variants', []) or [{'id':'','name':'默认阵容'}]
    return {'version':1, 'presets':[{'id':v['id'] or 'default','name':v['name'], 'variant_id':v['id'],
        'description':'','placements':[],'reserves':[], 'talents':[], 'effect_cards':[],
        'talent_note':'','effect_note':'',
        'stages':{s:{'rounds':'','description':'','claim_refs':[],'reserves':[]} for s in STAGES},
        'players':[{'player':p,'skills':[],'secret':[],'exclusive':[],'description':''} for p in meta.get('players',[])]}
        for v in variants]}


def entity_refs(data):
    result = []
    for p in data.get('presets', []):
        for field in ('reserves','talents','effect_cards'): result += p.get(field, [])
        for place in p.get('placements', []): result += [place.get('hero')] + place.get('equipment', [])
        for stage in p.get('stages', {}).values(): result += stage.get('reserves', [])
        for player in p.get('players', []):
            result += [player.get('player')]
            for field in PLAYER_SKILL_FIELDS: result += player.get(field, [])
    return [r for r in result if r]


def remap(data, old_ids, new_id):
    for p in data.get('presets', []):
        for stage in p.get('stages', {}).values():
            stage['claim_refs'] = list(dict.fromkeys(new_id if r in old_ids else r for r in stage.get('claim_refs', []) if r not in old_ids or new_id))


def _previous_player_rows(players, previous):
    available = [row for row in previous if isinstance(row, dict)] if isinstance(previous, list) else []
    matches = [{} for _ in players]

    def memberships(row):
        skills = []
        for field in PLAYER_SKILL_FIELDS:
            values = row.get(field, [])
            skills.append(frozenset(value for value in values if isinstance(value, str))
                          if isinstance(values, list) else None)
        return row.get('player'), tuple(skills)

    # A player can have multiple rows. Keep exact matches first, then match
    # the same reference membership after reordering, then pair by player.
    for key in (lambda row: row, memberships, lambda row: row.get('player')):
        available_keys = [key(row) for row in available]
        for index, row in enumerate(players):
            identity = key(row)
            if matches[index] or identity not in available_keys:
                continue
            prior = available_keys.index(identity)
            matches[index] = available.pop(prior)
            available_keys.pop(prior)
    return matches


def validate(meta, rows, claims=None, *, previous=None, previous_claims=None,
             recheck_entities=False, reference=None):
    if 'overview' not in meta:
        return
    from semantic_changes import affected_references, rows_by_key

    data = meta['overview']
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('presets'), list) or not data['presets']:
        raise ValueError('阵容概览须为版本1且至少有一套方案')
    entities = {r['id']: r for r in rows}
    variants = rows_by_key(meta.get('late_variants', []))
    old = previous or {}
    old_variants = rows_by_key(old.get('late_variants', []))
    old_presets = rows_by_key(old.get('overview', {}).get('presets', []))
    known_claims = {c['id'] for c in claims} if claims is not None else None
    removed_claims = {c['id'] for c in previous_claims or []} - (known_claims or set())
    ids = set()

    def refs(values, category, old_values=()):
        if not isinstance(values, list) or any(not isinstance(v, str) for v in values) or len(values) != len(set(values)):
            raise ValueError('概览实体引用须为不重复的ID列表')
        for value in affected_references(values, () if recheck_entities else old_values):
            if entities.get(value, {}).get('category') != category:
                raise ValueError('概览实体类别无效：' + value)
            if reference is not None:
                reference(value)

    def text(row, keys):
        for key in keys:
            if not isinstance(row.get(key, ''), str):
                raise ValueError('概览说明须为文字')

    def heroes_for(source, by_id, variant_id):
        members = (by_id.get(variant_id, {}).get('members', []) if variant_id else
                   source.get('compositions', {}).get('late', []))
        return {member['hero'] for member in members}

    for preset in data['presets']:
        if not isinstance(preset, dict) or not isinstance(preset.get('id'), str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,120}', preset['id']) or preset['id'] in ids:
            raise ValueError('概览方案ID无效或重复')
        ids.add(preset['id'])
        old_preset = old_presets.get(preset['id'], {})
        text(preset, ['name', 'description', 'talent_note', 'effect_note'])
        if not preset.get('name', '').strip() and (not old_preset or preset.get('name') != old_preset.get('name')):
            raise ValueError('请填写概览方案名称：' + preset['id'])
        variant_id = preset.get('variant_id', '')
        old_variant_id = old_preset.get('variant_id', '')
        binding_changed = variant_id != old_variant_id
        if variant_id and variant_id not in variants and (binding_changed or variant_id in old_variants):
            raise ValueError('请先解除已删除组合的概览绑定：' + variant_id)
        heroes = heroes_for(meta, variants, variant_id)
        removed_heroes = heroes_for(old, old_variants, old_variant_id) - heroes
        for field, category in (('reserves', 'heroes'), ('talents', 'talents'), ('effect_cards', 'effect-cards')):
            refs(preset.get(field, []), category, old_preset.get(field, []))
        if not isinstance(preset.get('placements', []), list):
            raise ValueError('站位须为列表')
        old_placements = rows_by_key(old_preset.get('placements', []), 'hero')
        occupied, placed = set(), set()
        for cell in preset.get('placements', []):
            if not isinstance(cell, dict) or not isinstance(cell.get('hero'), str):
                raise ValueError('站位格式无效')
            row, col = cell.get('row'), cell.get('col')
            if type(row) is not int or type(col) is not int or not 0 <= row < 4 or not 0 <= col < 7:
                raise ValueError('站位超出四行七列棋盘')
            hero = cell['hero']
            if (row, col) in occupied or hero in placed:
                raise ValueError('站位格或英雄重复')
            occupied.add((row, col))
            placed.add(hero)
            if (hero not in old_placements or binding_changed or hero in removed_heroes) and hero not in heroes:
                raise ValueError('站位英雄必须属于当前后期组合：' + hero)
            refs([hero], 'heroes', old_placements)
            refs(cell.get('equipment', []), 'equipment', old_placements.get(hero, {}).get('equipment', []))
        if not isinstance(preset.get('stages'), dict) or set(preset['stages']) != set(STAGES):
            raise ValueError('概览须包含前中后期')
        for stage_id, stage in preset['stages'].items():
            if not isinstance(stage, dict):
                raise ValueError('阶段格式无效')
            old_stage = old_preset.get('stages', {}).get(stage_id, {})
            text(stage, ['rounds', 'description'])
            refs(stage.get('reserves', []), 'heroes', old_stage.get('reserves', []))
            values = stage.get('claim_refs', [])
            if not isinstance(values, list) or any(not isinstance(v, str) for v in values):
                raise ValueError('结论引用须为ID列表')
            if known_claims is not None:
                for value in affected_references(values, old_stage.get('claim_refs', []), removed=removed_claims):
                    if value not in known_claims:
                        raise ValueError('概览引用了不存在的结论：' + value)
        players = preset.get('players', [])
        if not isinstance(players, list):
            raise ValueError('棋手能力须为列表')
        if any(not isinstance(player, dict) for player in players):
            raise ValueError('棋手能力格式无效')
        old_players = _previous_player_rows(players, old_preset.get('players', []))
        for player, prior in zip(players, old_players):
            refs([player.get('player')], 'players', [prior['player']] if 'player' in prior else [])
            text(player, ['description'])
            for field in PLAYER_SKILL_FIELDS:
                refs(player.get(field, []), 'player-skills', prior.get(field, []))
