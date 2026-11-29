import unittest
from pathlib import Path

from workflow.template_generation.base_library import fixed_cases, seed_point, validate_cases
from workflow.template_generation.initialize import build_library, card_lookup, lineup_from_note, read_lineup
from workflow.template_generation.run import read


ROOT = Path(__file__).resolve().parents[2]


class InitializeTemplateTests(unittest.TestCase):
    def assert_upgrade_groups(self, lineup, expected_talent=None):
        event = "解释为何棋手升级"
        library = build_library(lineup)
        groups = [group for group in library["groups"] if group["event_name"] == event]
        self.assertEqual([group["extra_key"] for group in groups], ["2", "3", "4", "5", "6"])
        self.assertIn("解释为何棋手升级(arg1: int)", [entry["signature"] for entry in library["events"]])
        for group in groups:
            level = int(group["extra_key"])
            self.assertEqual(group["expression"], f'我方.阵容名称 == "{lineup.name}"')
            self.assertEqual(group["effective_expression"], group["expression"])
            self.assertEqual(group["utterances"], [])
            instruction = group["instruction"]
            self.assertIn(lineup.name, instruction)
            self.assertNotRegex(instruction, r"该(?:阵容|英雄|装备|效果牌|天赋)")
            cases = fixed_cases(group)
            self.assertIn(level, cases[0]["state"]["动作"].values())
            validate_cases(group, cases)
            self.assertEqual(seed_point(group, "阵容笔记")["strategy"], instruction)
            if level < 6:
                for phrase in (f"{level}级", "搜牌", "其他操作", "接下来的运营思路", "到几级之后做什么"):
                    self.assertIn(phrase, instruction)
            else:
                self.assertIn(expected_talent or "棋手专属天赋", instruction)
                self.assertIn("作用", instruction)

    def test_knowledge_note_generates_empty_groups_for_explicit_members_and_pairs(self):
        source = ROOT / "knowledge/lineups/开备韩信-姜导.json"
        lineup = read_lineup(source)
        library = build_library(lineup)
        groups = library["groups"]
        by_event = lambda fragment: {
            group["extra_key"] for group in groups if fragment in group["event_name"]
        }

        self.assertEqual(by_event("购买英雄"), {
            "韩信", "亚连", "狂铁", "云中君", "瑶", "牛魔", "弈星", "孙悟空", "雅典娜", "太乙真人",
        })
        self.assertEqual(by_event("第1次拍卖"), {"亚连", "云中君", "瑶"})
        self.assertEqual(by_event("第2次拍卖"), {"韩信", "孙悟空", "雅典娜", "太乙真人"})
        self.assertEqual(by_event("选择天赋"), {"双生相", "虚妄转生", "复印机", "魂祭绝刃"})
        self.assertEqual(by_event("购买效果牌"), {"临阵磨枪", "全军动员", "跳级"})
        self.assertEqual(by_event("转移装备"), {
            "韩信-*-凝渊", "韩信-*-无尽巨剑", "韩信-*-铸梦·逐风", "韩信-*-影牙", "韩信-*-金色圣剑",
            "韩信-*-百锻刀", "瑶-*-名刀·司命", "瑶-*-近卫荣耀", "韩信-*-自然法杖",
        })
        self.assertEqual({group["expression"] for group in groups}, {'我方.阵容名称 == "开备韩信"'})
        self.assertTrue(all(not group["utterances"] and "禁止依赖任何特定局势" in group["instruction"] for group in groups))
        self.assertEqual(len({group["id"] for group in groups}), len(groups))
        self.assertEqual(library, build_library(read_lineup(source)))
        self.assert_upgrade_groups(lineup, "姜导的专属天赋「完美演出」")

    def test_multiple_players_keep_one_level_six_group_without_guessing_talent(self):
        document = read(ROOT / "knowledge/lineups/开备韩信-姜导.json")
        player_entry = next(node for node in document["nodes"] if node.get("key") == "适用棋手")
        player_entry["value"] = "姜导、白歌"
        lineup = lineup_from_note(document, card_lookup(None), None, {})
        self.assertIsNone(lineup.exclusive_talent)
        self.assert_upgrade_groups(lineup)

    def test_player_card_supplies_explicit_talent_if_note_has_no_dedicated_section(self):
        document = read(ROOT / "knowledge/lineups/开备韩信-姜导.json")
        document["semantics"]["players"] = []
        player_entry = next(node for node in document["nodes"] if node.get("key") == "适用棋手")
        player_entry["value"] = "武凤"
        lineup = lineup_from_note(document, card_lookup(None), None, {})
        self.assert_upgrade_groups(lineup, "武凤的专属天赋「万鸟朝凤」")

    def test_markdown_adapter_matches_explicitly_named_sections(self):
        source = ROOT / "personal/开备韩信-姜导.md"
        if not source.exists():
            self.skipTest("需要本地 Markdown 示例")
        lineup = read_lineup(source)
        pairs = {(gear, hero) for gear, hero in lineup.equipment}
        self.assertIn(("红莲炎甲", "瑶"), pairs)
        self.assertIn(("名刀·司命", "韩信"), pairs)
        self.assertIn("百里玄策", lineup.heroes)
        self.assertIn("虚妄转生", lineup.talents)
        self.assertIn("跳级", lineup.effects)
        self.assert_upgrade_groups(lineup, "姜导的专属天赋「完美演出」")

    def test_excel_adapter_inherits_lineup_through_continuation_rows(self):
        source = ROOT / "personal/阵容定义表.xlsx"
        if not source.exists():
            self.skipTest("需要本地阵容定义表示例")
        lineup = read_lineup(source, lineup_name="逐鹿召唤蒙恬")
        self.assertIn("米莱狄", lineup.heroes)
        self.assertIn("苍", lineup.heroes)
        self.assertIn(("影牙", "苍"), lineup.equipment)
        self.assert_upgrade_groups(lineup)


if __name__ == "__main__":
    unittest.main()
