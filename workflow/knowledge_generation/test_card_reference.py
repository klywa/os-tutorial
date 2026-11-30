import unittest

from .card_reference import render_card_reference
from .notes import checked_value


class CardReferenceTests(unittest.TestCase):
    def test_same_name_forms_keep_exact_reference_and_quotable_text(self):
        ordinary = '每当你对女娲使用效果牌时，获得3层【女娲神力】。'
        awakened = ordinary.replace('3层', '6层')
        cards = {'S2': {
            's2:ordinary': {'category': 'heroes', 'name': '女娲', 'awakened': False, 'effect': ordinary,
                            'stats': {'初始法力值': 0}, 'official_id': 'internal-only',
                            'retrieved_at': 'download-time', 'skills': [{
                                'name': '纯净能量', 'effect': '向目标发射能量。\n# 追加说明',
                                'enhancements': [{'level': 40, 'effect': '增加一道纯净能量。'}],
                            }]},
            's2:awakened': {'category': 'heroes', 'name': '女娲', 'awakened': True, 'effect': awakened},
        }}
        result = render_card_reference(cards, hero_candidates={'S2': ['s2:ordinary', 's2:awakened']})
        self.assertIn('## S2 · 英雄', result)
        self.assertIn('女娲（普通） · s2:ordinary · 当前英雄', result)
        self.assertIn('女娲（觉醒） · s2:awakened · 当前英雄', result)
        self.assertEqual(result.count('s2:ordinary'), 1)
        self.assertEqual(result.count('s2:awakened'), 1)
        self.assertIn('初始法力值：0', result)
        self.assertIn('    向目标发射能量。\n    # 追加说明', result)
        self.assertIn('40级强化：增加一道纯净能量。', result)
        self.assertNotIn('internal-only', result)
        self.assertNotIn('download-time', result)
        for entity, quote in (('s2:ordinary', ordinary), ('s2:awakened', awakened)):
            self.assertIn(quote, result)
            self.assertEqual(checked_value(quote, {'quotes': [{'season': 'S2', 'entity': entity, 'text': quote}]},
                                           cards, {}), quote)
        lines = result.split('纯净能量：\n', 1)[1].split('\n40级强化', 1)[0].splitlines()
        multiline_quote = '\n'.join(line.removeprefix('    ') for line in lines)
        self.assertEqual(checked_value(multiline_quote, {'quotes': [{
            'season': 'S2', 'entity': 's2:ordinary', 'text': multiline_quote,
        }]}, cards, {}), multiline_quote)

    def test_category_specific_properties_and_player_skill_groups(self):
        fixtures = {
            'equip': ('equipment', '装备', {'attributes': {'装备类型': '功能型', '获得途径': '铸造'}}, '装备类型：功能型'),
            'talent': ('talents', '天赋', {'tier': 4, 'attributes': {'解锁条件': '棋手达到6级'}}, '解锁条件：棋手达到6级'),
            'effect': ('effect-cards', '效果牌', {'attributes': {'费用': 0, '使用限制': '仅限前期'}}, '费用：0'),
            'player_skill': ('player-skills', '棋手技能', {'attributes': {'所属棋手': '常小娥'}}, '所属棋手：常小娥'),
            'player': ('players', '棋手', {'player_skill_groups': [{'name': '技能', 'level': 6, 'cards': [{
                'name': '月之特调', 'effect': '每累计提供等级时触发。', 'options': [{'name': '小菟送福', 'id': 'nested-key'}],
            }]}]}, '选项：小菟送福'),
            'derivative': ('derivatives', '衍生牌', {'stats': {'最大生命值': 5}, 'attributes': {'获得途径': '召唤'}}, '最大生命值：5'),
        }
        cards = {'S1': {key: {'category': category, 'name': name, 'effect': '', **details}
                        for key, (category, name, details, _) in fixtures.items()}}
        result = render_card_reference(cards)
        for key, (_, name, _, expected) in fixtures.items():
            self.assertIn(f'## S1 · {name}', result)
            self.assertEqual(result.count(f'{name} · {key}\n'), 1)
            self.assertIn(expected, result)
        self.assertIn('技能（6级）', result)
        self.assertNotIn('nested-key', result)
        self.assertNotIn('效果：\n', result)
        self.assertEqual(render_card_reference({'S1': {}}), '')
