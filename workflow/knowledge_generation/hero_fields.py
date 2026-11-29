import re


HERO_FIELD_REQUIREMENTS = {
    '作用': '填写英雄在该阵容的职责、相关机制、联动对象和实际收益。',
    '觉醒需求': '填写该英雄是否需要觉醒，需要时说明觉醒对该阵容或打法的增益和成立条件。',
    '等级投入': '填写该英雄应优先拉高等级、达到有依据的目标等级即可，还是无需专门投入。',
    '购买策略': '填写购买条件、张数和优先级，说明是见到就买、只买一张，还是按具体局势购买。',
    '上阵时机': '填写适合上阵的阶段或触发条件，以及有依据的站位、指定目标和操作顺序。',
    '出售时机': '填写可以出售的条件，以及应继续保留的情形。',
    '使用技巧': '填写适用条件、操作对象、具体动作和需要注意的原因。',
    '适合装备': '填写装备正式名称、适合原因和实际效果，核对适用赛季。',
    '获得途径': '填写已确认的非普通商店获得途径，注明实际来源、前置条件和操作顺序。',
}
_ALIASES = {'获取方式': '获得途径', '获取途径': '获得途径'}
_LABEL = re.compile(r'(?:^|(?<=[\s。；;]))(' + '|'.join(
    (*HERO_FIELD_REQUIREMENTS, *_ALIASES, '其他作用')) + r')[：:]')
_GAP = re.compile(r'^(?:尚待确认|待确认|待补充|暂无资料|无证据|无依据|证据不足|缺少证据)(?:$|[。！!，,：:；;（(\s])')


def has_content(value):
    return isinstance(value, str) and bool(value.strip()) and not _GAP.match(value.strip())


def normalize_hero_value(value):
    labels = list(_LABEL.finditer(value))
    prefix = value[:labels[0].start()].strip() if labels else value.strip()
    fields = {}
    for index, match in enumerate(labels):
        label = _ALIASES.get(match[1], match[1])
        end = labels[index + 1].start() if index + 1 < len(labels) else len(value)
        content = value[match.end():end].strip()
        if has_content(content):
            fields[label] = '　'.join(filter(None, (fields.get(label), content)))
    rendered, gaps = render_hero_fields(fields)
    extra = '其他作用：' + fields['其他作用'] if '其他作用' in fields else ''
    return '　'.join(filter(None, (prefix, rendered, extra))), gaps


def render_hero_fields(fields: dict[str, str | None]) -> tuple[str, list[str]]:
    parts = []
    gaps = []
    for label, requirement in HERO_FIELD_REQUIREMENTS.items():
        content = fields.get(label)
        if has_content(content):
            content = content.strip()
        else:
            content = f'待补充（{requirement}）'
            gaps.append(label)
        parts.append(f'{label}：{content}')
    return '　'.join(parts), gaps
