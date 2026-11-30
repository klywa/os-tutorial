"""Render the card data supplied to knowledge-generation model stages."""

from collections import defaultdict


TEMPLATES = {
    'heroes': ('英雄', ('tier', 'faction', 'keywords', 'effect', 'stats', 'attributes', 'skills')),
    'equipment': ('装备', ('attributes', 'stats', 'acquisition', 'effect')),
    'talents': ('天赋', ('tier', 'attributes', 'acquisition', 'effect')),
    'effect-cards': ('效果牌', ('tier', 'attributes', 'acquisition', 'effect')),
    'player-skills': ('棋手技能', ('attributes', 'acquisition', 'effect', 'options')),
    'players': ('棋手', ('attributes', 'effect', 'player_skill_groups')),
    'derivatives': ('衍生牌', ('acquisition', 'attributes', 'effect', 'stats', 'skills')),
}
METADATA = {'id', 'official_id', 'sources', 'skills_source', 'retrieved_at', 'version'}


def present(value):
    return value not in (None, '', [], {})


def text_value(value):
    if isinstance(value, dict):
        return '、'.join(f'{key} {text_value(item)}' for key, item in value.items()
                       if key not in METADATA and present(item))
    if isinstance(value, list):
        return '、'.join(text_value(item) for item in value if present(item))
    return str(value)


def labeled(lines, label, value):
    if not present(value):
        return
    text = text_value(value)
    if '\n' in text:
        lines.append(f'{label}：')
        lines.extend(f'    {line}' for line in text.split('\n'))
    elif text:
        lines.append(f'{label}：{text}')


def show_options(lines, options):
    labeled(lines, '选项', [item.get('name', '') if isinstance(item, dict) else item for item in options])


def show_skills(lines, skills):
    for skill in skills:
        labeled(lines, skill.get('name') or '技能', skill.get('effect') or skill.get('description') or skill.get('desc'))
        for row in skill.get('enhancements', []):
            level = row.get('level')
            labeled(lines, '强化' if level is None else f'{level}级强化', row.get('effect') or row.get('description'))


def show_player_groups(lines, groups):
    for group in groups:
        name = group.get('name') or '技能组'
        level = group.get('level')
        lines.append(name if level is None else f'{name}（{level}级）')
        for card in group.get('cards', []):
            labeled(lines, card.get('name') or '组内卡牌', card.get('effect'))
            if card.get('name') and not card.get('effect'):
                lines.append(card['name'])
            labeled(lines, '获得途径', card.get('acquisition'))
            labeled(lines, '可用阶段', card.get('stage'))
            show_options(lines, card.get('options') or [])


def render_card(entity, card, fields, candidate):
    title = card['name']
    if card.get('category') == 'heroes' and isinstance(card.get('awakened'), bool):
        title += '（觉醒）' if card['awakened'] else '（普通）'
    lines = [f'{title} · {entity}' + (' · 当前英雄' if candidate else '')]
    for field in fields:
        value = card.get(field)
        if field in ('attributes', 'stats'):
            for key, item in (value or {}).items():
                if key not in METADATA:
                    labeled(lines, key, item)
        elif field == 'skills':
            show_skills(lines, value or [])
        elif field == 'player_skill_groups':
            show_player_groups(lines, value or [])
        elif field == 'options':
            show_options(lines, value or [])
        elif field == 'faction':
            labeled(lines, '阵营', value.get('name') if isinstance(value, dict) else value)
        elif field == 'effect':
            labeled(lines, '效果', value or card.get('description') or card.get('desc'))
        else:
            labeled(lines, {'tier': '品阶', 'keywords': '关键词', 'acquisition': '获得途径'}[field], value)
    return '\n'.join(lines)


def render_card_reference(cards, *, hero_candidates=None) -> str:
    blocks = []
    for season, catalog in cards.items():
        groups = defaultdict(list)
        candidates = set((hero_candidates or {}).get(season, ()))
        for entity, card in catalog.items():
            category, fields = TEMPLATES.get(card.get('category'), ('其他卡牌', ('effect',)))
            groups[category].append(render_card(entity, card, fields, entity in candidates))
        blocks.extend('\n\n'.join([f'## {season} · {category}', *entries]) for category, entries in groups.items())
    return '\n\n'.join(blocks)
