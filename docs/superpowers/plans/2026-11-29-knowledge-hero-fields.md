# 万象棋英雄九项字段实施计划

> 实施时按本计划逐步推进。本会话执行使用 `superpowers:executing-plans`，分派执行使用 `superpowers:subagent-driven-development`。

**目标**　知识生成工作流为每个阵容英雄输出九项内容，并生成常小娥建木双养 v2 笔记。

**实现方式**　维持 schema6 的单英雄条目。模型在同一次调用中提供具名子项，程序使用共享的填写要求补齐缺项，按固定顺序输出。沿用现有的证据校验、人工保护和导出流程。

**技术栈**　Python、unittest、现有本地模型回放与 schema6 文件模式。

**设计**　[万象棋英雄九项字段与常小娥建木双养笔记](https://chatgpt.com/space/page_731f5c43f0e48191976f508c2db3c919)

## 约束

- 正文顺序为作用、觉醒需求、等级投入、购买策略、上阵时机、出售时机、使用技巧、适合装备、获得途径。保留有据的「其他作用」补充。
- 缺项固定显示 `待补充。` 加该字段的填写要求。九项共用一份定义用于提示词和补位。补位说明可在溯源查到，不作为策略结论或证据。
- 「获得途径」沿用现行特殊渠道规则。使用视频或适用赛季的可靠资料支撑策略与机制。合法既有正文、引用、身份和人工保护继续有效。
- 此次真实样稿使用指定视频与 v1 作为输入，输出到 `personal/knowledge`。正式库无需批量迁移。

## 任务一　定义子项与补位规则

**文件**　新增 `workflow/knowledge_generation/hero_fields.py`。更新 `prompts/knowledge_update.md`、`prompts/knowledge_slots.md`、`references/slots.json`、`references/writing-strategy.md` 和同目录 `README.md`。相关回归放在 `test_run.py`。

- [ ] 建立按顺序排列的 `HERO_FIELD_REQUIREMENTS`（显示名与填写说明），逐项转入已批准的设计。说明从本赛季核对装备效果，购买写条件与张数，获得途径写实际来源、前置与顺序。对照项目的 `teaching-v4.md` 与 `acquisition.md` 校准写法。
- [ ] 提示词约定阵容英雄的 `write` 可带 `hero_fields` 对象，键为九项的显示名，值为有据文本。无法支撑的子项用 `null` 或省略。`value` 将由该对象渲染，现有 `claims`、`evidence`、`quotes` 接口用于内容核对。非英雄条目继续使用原回复格式。
- [ ] 提供 `render_hero_fields(fields: dict[str, str | None]) -> tuple[str, list[str]]`，返回九项正文与自动补齐的字段名。逐项判断缺键、空白、空值与「尚待确认」等纯缺证据标记。补位例为 `适合装备：待补充。填写装备正式名称、适合原因和实际效果，核对适用赛季。`。

## 任务二　接入字段更新和导出

**文件**　修改 `workflow/knowledge_generation/run.py`、`notes.py` 与 `test_run.py`。

- [ ] 增加本地回放测试 `test_lineup_hero_fills_missing_subfields_and_keeps_evidence`。同一英雄的一个有证据子项、缺键、空字符串和 `null` 同时出现时，断言输出包含九项，原有据文本和证据仍在，溯源只把缺项列为补位。断言占位文本不产生结论。
- [ ] 增加 `test_lineup_hero_keep_gap_and_protection_preserve_existing_text`。已有规范标签保留，旧未分项正文及相关结论与保护原样保留，`keep`、`gap` 与保护路径均可补位。旧整段未分项内容可单独保留在同一条目中，不能凭标签猜测将原段拆成策略结论。检查恢复再次生成不会重复补位。
- [ ] 使用 `.wxq-runtime/Scripts/python.exe -m unittest workflow.knowledge_generation.test_run` 验证新用例能捕获当前缺口。
- [ ] 在 `run.py` 通过阵容类型和 `英雄` 章节路径识别英雄字段，同一路径提供适用赛季卡牌与九项要求。把子项回复交给 `notes.py` 的现有字段更新逻辑，验证实际、有据的更新。补位在已验证正文上产生，不触发新增结论的证据校验。保留正确处理其他无效证据和无效回复的行为。
- [ ] 对无模型改写、旧回复、`keep`、`gap` 以及人工保护走同一九项输出检查。涉及人工保护时保留原文、结论和权限记录，检查受保护正文与候选展示能无损往返。把九项结果同步写入正文与字段溯源，记录补位字段名。已有格式正确的字段和快照不得重复附加占位文本。
- [ ] 运行 `.wxq-runtime/Scripts/python.exe -m unittest workflow.knowledge_generation.test_run workflow.knowledge_generation.test_media`，确认新用例和既有用例通过。核对非英雄字段、无效证据、恢复和本地回放，再用现有文件模式打开候选并查看溯源。

## 任务三　生成并检查常小娥建木双养 v2

- [ ] 在 `raw/knowledge-runs` 建立 v2 输入清单和运行目录。使用 `https://www.bilibili.com/video/BV1VFsb6AEV8/?p=1`，复用 `raw/BV1VFsb6AEV8_p1.md` 的 S2 时间轴文字稿。在 `notes` 用 `type: lineup`、`id: n-aea92a310a0435979b15` 加载 `personal/knowledge/常小娥建木双养-v1.json`。同 ID 作为生成目标，保持 `player:24` 绑定与 S2。
- [ ] 对照文字稿、v1 溯源和 S2 卡牌资料，核查 16 个旧条目的去留及每个确认项的来源。通过可用模型节点生成，或沿用 v1 的本地回放路线，用逐项有据的回复运行同一入口。
- [ ] 执行 `.wxq-runtime/Scripts/python.exe -m workflow.knowledge_generation.run start <v2输入清单> --run-dir <v2运行目录> --output personal/knowledge/常小娥建木双养-v2.json --provider <实际可用通道> --model <实际模型>`。本地回放使用 `--provider local --model editorial --local-replies <v2回复文件>`。确认主文件与同名 `-detail.json` 都生成。
- [ ] 读回候选。核对笔记身份、英雄条目数及增减依据，每条九项的顺序、完整性和缺项提示，逐项回查视频定位、卡牌形态与赛季。用工作流校验和现有文件模式检查正文和溯源能正常读取。交付时报告真实验收结果和待补充项。
