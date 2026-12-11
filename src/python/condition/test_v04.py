import unittest

from . import ConditionError, choose_utterance
from .v04 import compile_expression, compile_template, load_library, choose, render
from .v04_legacy import adapt


EVENT = "解释为何转移装备"


class CurrentAuthoringSyntaxTests(unittest.TestCase):
    def test_match_start_uses_only_the_players_talent_list(self):
        event = "比赛开始"
        expression = 'any(我方.天赋列表, .名称 == "投资扭蛋")'
        library = load_library({"解释事件": {event: {"": [group("investment", "投资扭蛋使用技巧", expression=expression)]}}})
        talent = {"名称": "投资扭蛋"}

        state = {"我方": {"天赋列表": [talent]}}
        self.assertEqual(choose(library, event, state)["text"], "投资扭蛋使用技巧")
        self.assertNotEqual(choose(library, "解释为何准备战斗", state)["status"], "matched")
        for player in ({}, {"天赋列表": []}, {"天赋列表": [{"名称": "其他扭蛋"}]}):
            with self.subTest(player=player):
                state = {"我方": player, "对手": {"天赋列表": [talent]}}
                self.assertNotEqual(choose(library, event, state)["status"], "matched")

    def test_pool_and_position_in_conditions_and_slots(self):
        event = "解释为何购买效果牌"
        state = {"动作": {"选中": {"卡牌类型": "效果牌"}}, "卡池剩余": {"花木兰": 3}}
        expression = '卡池剩余.花木兰 == 3 and 卡池剩余["未收录"] == 0 and 动作.选中.卡池剩余数量 == 0 and 动作.选中.站位.排 == 0'
        self.assertIs(compile_expression(event, expression).evaluate(state), True)
        self.assertEqual(render(event, '库存{{卡池剩余["未收录"]}}，第{{动作.选中.站位.列}}列', state), '库存0，第0列')

    def test_dynamic_keys_are_legacy_read_only(self):
        source = '卡池剩余[动作.目标英雄.名称]'
        state = {"动作": {"目标英雄": {"名称": "花木兰"}}, "卡池剩余": {"花木兰": 3}}
        self.assertEqual(render(EVENT, '{{' + source + '}}', state), '3')
        with self.assertRaisesRegex(ConditionError, '字符串字面量'):
            compile_expression(EVENT, source + ' > 0', authoring=True)
        with self.assertRaisesRegex(ConditionError, '字符串字面量'):
            compile_template(EVENT, '{{' + source + '}}', authoring=True)

    def test_nested_predicates_are_legacy_read_only(self):
        source = 'any(我方.场上英雄列表, any(.装备列表, .名称 == "驱雷"))'
        self.assertIs(compile_expression(EVENT, source).evaluate({"我方": {"场上英雄列表": [{"装备列表": [{"名称": "驱雷"}]}]}}), True)
        with self.assertRaisesRegex(ConditionError, '嵌套聚合'):
            compile_expression(EVENT, source, authoring=True)


STATE = {
    "我方": {"场上英雄列表": [{"名称": "花木兰", "等级": 36}]},
    "对手": None,
    "动作": {
        "目标英雄": {"名称": "花木兰"},
        "原英雄": {"名称": "司空震"},
        "装备": {"名称": "驱雷"},
    },
}


def group(identifier, text, priority=0, expression=""):
    return {"id": identifier, "name": identifier, "event_id": "transfer",
            "priority": priority, "expression": expression, "explanation": "",
            "utterances": [{"id": identifier + "_1", "text": text}]}


class Version04Test(unittest.TestCase):
    def test_nested_conditions_keep_the_opponent_and_target_together(self):
        current = compile_expression(
            EVENT, '对手 != nil and any(对手.场上英雄列表, .名称 == "韩信" and .等级 >= 50)'
        )
        match = compile_expression(
            EVENT, 'any(对局.玩家列表, .是否存活 and .排名 != 我方.排名 and '
            'any(.场上英雄列表, .名称 == "韩信" and .等级 >= 100))'
        )
        for level, expected in ((49, (False, False)), (50, (True, False)),
                                (99, (True, False)), (100, (True, True))):
            opponent = {"是否存活": True, "排名": 2, "场上英雄列表": [{"名称": "韩信", "等级": level}]}
            state = {"我方": {"排名": 1}, "对手": opponent, "对局": {"玩家列表": [opponent]}}
            self.assertEqual(tuple(rule.evaluate(state) is True for rule in (current, match)), expected)
        state["对手"] = None
        self.assertIs(match.evaluate(state), True)
        opponent["场上英雄列表"][0]["等级"] = 99
        opponent["场上英雄列表"].append({"名称": "李信", "等级": 100})
        self.assertIs(match.evaluate(state), False)
        opponent["场上英雄列表"] = None
        self.assertIsNot(match.evaluate(state), True)

    def test_inner_equipment_predicate_uses_the_same_hero_as_the_tag(self):
        expression = compile_expression(
            EVENT, '对手 != nil and any(对手.场上英雄列表, "远程" in .标签 and '
            'any(.装备列表, .名称 == "寒霜侵袭"))'
        )
        ranged = {"标签": ["远程"], "装备列表": []}
        melee = {"标签": ["近战"], "装备列表": [{"名称": "寒霜侵袭"}]}
        state = {"对手": {"场上英雄列表": [ranged, melee]}}
        self.assertIs(expression.evaluate(state), False)
        ranged["装备列表"] = melee["装备列表"]
        self.assertIs(expression.evaluate(state), True)
        with self.assertRaises(ConditionError):
            compile_expression(EVENT, 'any(对局.玩家列表, any(我方.场上英雄列表, .等级 >= 100))')

    def test_acomia_core_level_is_an_integer_with_a_player_local_default(self):
        field = "阿科米亚核心等级"
        own = f"我方.{field}"
        opponent = f"对手 != nil and 对手.{field}"
        for expression, state, expected in (
            (f"{own} >= 10", {"我方": {field: 12}}, True),
            (f"{opponent} > {own}", {"我方": {field: 3}, "对手": {field: 7}}, True),
            (f"{own} == 0", {"我方": {}}, True),
            (f"{own} == 0", {"我方": {field: 0}}, True),
            (f"{own} == 0", {"我方": {field: None}}, True),
            (f"{own} == 0", {}, False),
            (f"{opponent} == 0", {"对手": {}}, True),
            (f"{opponent} == 0", {"对手": None}, False),
            (f"{opponent} == 0", {}, False),
            (f"{own} == {own}", {"我方": {field: "0"}}, False),
            (f"{own} == {own}", {"我方": {field: False}}, False),
            (f"{own} == {own}", {"我方": {field: 0.5}}, False),
            (f"any(对局.玩家列表, .{field} == 0)", {"对局": {"玩家列表": [{}]}}, True),
            ("我方.等级 == 0", {"我方": {}}, False),
        ):
            with self.subTest(expression=expression, state=state):
                result = compile_expression(EVENT, expression).evaluate(state)
                self.assertIs(result is True, expected)
        for expression in (f"对手.{field} == 0", f'{own} == "0"'):
            with self.subTest(expression=expression), self.assertRaises(ConditionError):
                compile_expression(EVENT, expression)

    def test_hero_pool_remaining_is_an_observed_integer(self):
        event = "解释为何从战场出售英雄"
        field = "卡池剩余数量"
        condition = compile_expression(event, f"动作.英雄.{field} <= 2")
        slot = "{{动作.英雄." + field + "}}张"
        for hero, matches, text in (
            ({field: 0}, True, "0张"),
            ({field: 2}, True, "2张"),
            ({field: 3}, False, "3张"),
            ({}, True, "0张"),
            ({field: None}, True, "0张"),
            ({field: "0"}, False, None),
            ({field: False}, False, None),
            ({field: 0.5}, False, None),
        ):
            with self.subTest(hero=hero):
                state = {"动作": {"英雄": hero}, "我方": {"场上英雄列表": [hero]}}
                self.assertIs(condition.evaluate(state) is True, matches)
                self.assertEqual(render(event, slot, state), text)
                predicate = compile_expression(event, f"any(我方.场上英雄列表, .{field} <= 2)")
                self.assertIs(predicate.evaluate(state) is True, matches)
        compile_expression("解释为何购买英雄", f"动作.选中.{field} <= 2")
        with self.assertRaises(ConditionError):
            compile_expression(event, f'动作.英雄.{field} == "2"')

    def test_hero_pool_map_uses_string_subscripts_and_keeps_unknown_values(self):
        name = "初遇神明·梦奇"
        lookup = '卡池剩余["初遇神明·梦奇"]'
        literal = compile_expression(EVENT, lookup + " < 2")
        dynamic = compile_expression(EVENT, "卡池剩余[动作.目标英雄.名称] < 2")
        in_predicate = compile_expression(EVENT, "any(我方.场上英雄列表, 卡池剩余[.名称] < 2)")
        field = compile_expression(EVENT, "动作.目标英雄.卡池剩余数量 < 2")
        for counts, matches, legacy_match, field_match, text in (
            ({name: 0}, True, True, True, "0张"), ({name: 1}, True, True, True, "1张"),
            ({name: 2}, False, False, False, "2张"), ({}, True, False, True, "0张"),
            (None, True, False, True, "0张"), ([], False, False, True, None),
            ({name: None}, False, False, True, None), ({name: False}, False, False, False, None),
            ({name: "0"}, False, False, False, None), ({name: 0.5}, False, False, False, None),
        ):
            hero = {"名称": name, "卡池剩余数量": counts.get(name) if isinstance(counts, dict) else None}
            state = {"卡池剩余": counts, "动作": {"目标英雄": hero}, "我方": {"场上英雄列表": [hero]}}
            with self.subTest(counts=counts):
                for rule, expected in ((literal, matches), (dynamic, legacy_match), (in_predicate, legacy_match), (field, field_match)):
                    self.assertIs(rule.evaluate(state) is True, expected)
                self.assertEqual(render(EVENT, "{{" + lookup + "}}张", state), text)
        self.assertIs(literal.evaluate({}), True)
        self.assertIsNot(compile_expression(EVENT, lookup + " != 0").evaluate({"卡池剩余": {}}), True)
        legacy_event, legacy_state = adapt({"事件": EVENT, "参数": {}}, {"卡池剩余": {name: 1}})
        self.assertIs(compile_expression(legacy_event, lookup + " < 2").evaluate(legacy_state), True)
        for bad in ("卡池剩余.梦奇.名称 < 2", "卡池剩余[0] < 2", "卡池剩余[我方.等级] < 2",
                    "我方.手牌列表[0].名称 == \"梦奇\"", "卡池剩余 == 卡池剩余"):
            with self.subTest(bad=bad), self.assertRaises(ConditionError):
                compile_expression(EVENT, bad)

    def test_runtime_lineup_membership_distinguishes_missing_and_empty_lists(self):
        event = '解释为何上阵英雄'
        root = '我方.阵容英雄名列表'
        included = compile_expression(event, '动作.英雄.名称 in ' + root)
        excluded = compile_expression(event, '动作.英雄.名称 not in ' + root)
        for player, expected in (({'阵容英雄名列表':['小乔']}, (True, False)),
                                 ({'阵容英雄名列表':[]}, (False, True)), ({}, (False, False)),
                                 ({'阵容英雄名列表':'小乔'}, (False, False))):
            state = {'我方':player, '动作':{'英雄':{'名称':'小乔'}}}
            self.assertEqual(tuple(rule.evaluate(state) is True for rule in (included, excluded)), expected)
        with self.assertRaises(ConditionError):
            compile_expression(event, 'any(我方.场上英雄列表, .名称 in ' + root + ')')
        with self.assertRaises(ConditionError):
            compile_expression(event, 'any(对局.玩家列表, "小乔" in .阵容英雄名列表)')
        compile_expression(event, 'any(我方.场上英雄列表, .英雄阵容定位 != "非阵容英雄")')

    def test_merge_requires_observed_result_and_crosses_a_threshold(self):
        event = "解释为何合成英雄"
        awakening = compile_expression(event, "not 动作.英雄.已觉醒 and 动作.合成后已觉醒 != nil and 动作.合成后已觉醒")
        threshold = compile_expression(event, "动作.合成后等级 != nil and 动作.英雄.等级 < 40 and 动作.合成后等级 >= 40")
        hero = {"名称": "曹操", "等级": 39, "已觉醒": False}
        for result, expected in (
            ({"合成后已觉醒": True, "合成后等级": 40}, (True, True)),
            ({"合成后已觉醒": False, "合成后等级": 39}, (False, False)),
            ({}, (False, False)),
        ):
            state = {"动作": {"英雄": hero, **result}}
            self.assertEqual(tuple(rule.evaluate(state) is True for rule in (awakening, threshold)), expected)

    def test_hand_sale_can_check_inspiration_candidates(self):
        event = "解释为何从手牌出售英雄"
        rule = compile_expression(event, (
            '我方.棋手名称 == "白歌" and 动作.英雄.名称 not in ["小乔", "甄姬"] and '
            'not 动作.英雄.已觉醒 and '
            'any(我方.手牌列表, .名称 == "灵感爆发") and '
            'any(我方.手牌列表, .卡牌类型 == "英雄" and not .已觉醒 and .名称 in ["小乔", "甄姬"])'
        ))
        hero = {"名称": "赵云", "已觉醒": False}
        skill = {"名称": "灵感爆发"}
        core = {"名称": "甄姬", "已觉醒": False, "卡牌类型": "英雄"}
        for sold, hand, expected in (
            (hero, [hero, skill, core], True),
            (hero, [hero, core], False),
            (hero, [hero, skill], False),
            ({**hero, "已觉醒": True}, [hero, skill, core], False),
        ):
            self.assertIs(rule.evaluate({"我方": {"棋手名称": "白歌", "手牌列表": hand}, "动作": {"英雄": sold}}), expected)

    def test_legacy_hero_argument_for_new_events(self):
        for event in ("解释为何合成英雄", "解释为何从手牌出售英雄"):
            with self.subTest(event=event):
                _, state = adapt({"事件": event, "参数": {"arg1": {"名称": "曹操"}}}, {})
                self.assertEqual(state["动作"]["英雄"]["名称"], "曹操")

    def test_predicate_reads_outer_scalar(self):
        condition = compile_expression(EVENT, 'any(我方.场上英雄列表, .名称 == 动作.目标英雄.名称)')
        self.assertIs(condition.evaluate(STATE), True)

    def test_optional_guard_on_each_executed_branch(self):
        condition = compile_expression(EVENT, "对手 == nil or (对手.主C != nil and 对手.主C.等级 > 40)")
        self.assertIs(condition.evaluate(STATE), True)
        with self.assertRaises(ConditionError):
            compile_expression(EVENT, "对手 == nil or 对手.主C.等级 > 40")

    def test_card_slots_render_name_and_guard_optional_card(self):
        self.assertEqual(render(EVENT, "{{动作.装备.名称}}，还差{{40 - sum(我方.场上英雄列表, .等级)}}级", STATE),
                         "驱雷，还差4级")
        self.assertIsNone(render(EVENT, "{{对手.主C.名称}}", STATE))
        self.assertEqual(render(EVENT, "{{动作.装备}}", STATE), "驱雷")
        self.assertIsNone(render(EVENT, "{{对手.主C}}", {"对手": {"主C": None}}))
        self.assertEqual(render(EVENT, "{{对手.主C}}", {"对手": {"主C": {"名称": "小乔"}}}), "小乔")

    def test_match_stage_uses_round_without_changing_action_stage(self):
        for number, stage in ((3, "前期"), (4, "中期"), (11, "中期"), (12, "后期")):
            with self.subTest(number=number):
                rule = compile_expression(EVENT, f'对局.比赛阶段 == "{stage}" and 对局.当前阶段 == "战斗阶段"')
                self.assertIs(rule.evaluate({"对局": {"当前回合数": number, "当前阶段": "战斗阶段"}}), True)

    def test_ignores_unknown_paths_before_validating_their_contents(self):
        valid = group("valid", "有效")
        del valid["explanation"]
        with self.assertLogs("src.python.condition.v04", level="WARNING") as logs:
            library = load_library({"未来事件": None, "解释事件": {
                "未来解释类型": None,
                EVENT: {"错误键": None, "花木兰-司空震-驱雷": [valid]},
            }})
        self.assertEqual(len(logs.records), 3)
        self.assertEqual(choose(library, EVENT, STATE)["text"], "有效")
        with self.assertRaises(ConditionError):
            load_library({"解释事件": {EVENT: {"花木兰-司空震-驱雷": [
                {**valid, "expression": "动作.未知字段 == 1"},
            ]}}})

    def test_strict_key_validation_rejects_reversed_and_nested_literal_comparisons(self):
        rule = 'not ("花木兰" != 动作.目标英雄.名称) and 动作.装备.名称 in ["驱雷", "影牙"]'
        document = {"解释事件": {EVENT: {"花木兰-*-驱雷": [group("known", "有效", expression=rule)]}}}
        self.assertEqual(choose(load_library(document), EVENT, STATE)["text"], "有效")
        with self.assertRaisesRegex(ConditionError, "已由额外信息键确定"):
            load_library(document, strict=True)
        with self.assertRaisesRegex(ConditionError, "已由额外信息键确定"):
            choose_utterance(document, {"事件": EVENT, "syntax_version": "0.5"}, STATE)

    def test_strips_only_determined_comparisons(self):
        from .v04 import strip_key_redundancy, validate_key_expression

        old = (
            '(动作.原英雄.名称 == "司空震" and "花木兰" == 动作.目标英雄.名称) or '
            '(动作.装备.名称 not in ["驱雷"] and 对手 == nil)'
        )
        rule = strip_key_redundancy(EVENT, "花木兰-*-驱雷", old)
        self.assertEqual(rule, '动作.原英雄.名称 == "司空震"')
        validate_key_expression(EVENT, "花木兰-*-驱雷", rule)
        independent = 'any(我方.场上英雄列表, .名称 == 动作.目标英雄.名称) and 动作.目标英雄.等级 > 12'
        self.assertEqual(strip_key_redundancy(EVENT, "花木兰-*-驱雷", independent), independent)
        numeric = strip_key_redundancy("解释为何棋手升级", "6", '6 <= 动作.目标等级')
        self.assertEqual(numeric, "")

    def test_mixed_card_guard_and_lineup_alias(self):
        with self.assertRaises(ConditionError):
            compile_expression("解释为何购买英雄", "动作.选中.等级 >= 10")
        expr = compile_expression("解释为何购买英雄", '动作.选中.卡牌类型 == "英雄" and 动作.选中.等级 >= 10')
        self.assertFalse(expr.evaluate({"动作": {"选中": {"卡牌类型": "效果牌", "等级": 10}}}))
        expr = compile_expression("解释为何建议向某阵容发展", '动作.阵容 == "河洛花木兰"')
        self.assertTrue(expr.evaluate({"动作": {"阵容": "河洛花木兰-明先生"}}))

    def test_wildcard_priority_and_render_fallback(self):
        library = load_library({"解释事件": {EVENT: {
            "花木兰-司空震-驱雷": [group("exact", "{{对手.主C.名称}}")],
            "花木兰-*-驱雷": [group("next", "给{{动作.目标英雄.名称}}")],
            "*-*-*": [group("fallback", "最后", 100)],
        }}})
        self.assertEqual(choose(library, EVENT, STATE), {
            "status": "matched", "id": "next", "utterance_id": "next_1",
            "event_id": "transfer", "text": "给花木兰",
        })
        self.assertEqual(choose(library, "解释为何刷新商店", STATE)["status"], "unconfigured")

    def test_duplicate_key_rejected(self):
        with self.assertRaises(ConditionError):
            load_library('{"解释事件":{"解释为何准备战斗":{"":[],"":[]}}}')
