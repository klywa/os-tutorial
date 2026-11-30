# 阵容概览

根据这套阵容的来源和字段，提取可在前端复用的阵容概览。使用「卡牌参考」中名称旁的引用键，核对赛季、类别、正式名称和形态。通用介绍、对手、未实际推荐的尝试及其他阵容不纳入。不要从提到某英雄推断它在哪个阶段必需，证据不足时省略，不推测站位。

- `compositions` 按 `early`、`middle`、`late` 给出已确认的英雄，说明本阶段职责。必要性为 `required` 或 `optional`。转阵替补及临时打工卡按实际阶段标为可选。
- `core_heroes`、`effect_cards` 和 `talents` 只选有据的核心英雄、推荐效果牌及天赋。每项提供 `id` 和证据。不要混用普通、觉醒或同名异形态的 ID。
- `description` 可写简短的阵容说明，提供 `text` 和独立证据。不要总结没有可定位来源的内容。
- `modes` 仅在原文明确这套打法适用于「万象大赛」或「万象速决」时填写，所引段落须明确提到对应模式；模式未知用空列表。赛季、回合数、英雄和棋手身份无法单独证明模式。

只输出 JSON。阵容缺乏可确认资料时返回 `{"action":"gap","reason":"具体缺项"}`。正常结果可省略空项，例如：

```json
{"compositions":{"middle":[{"hero":"实际英雄ID","role":"过渡前排","necessity":"optional","evidence":[{"source":"T1","first":3,"last":4}]}]},"effect_cards":[{"id":"实际效果牌ID","evidence":[{"source":"T1","first":8,"last":8}]}],"modes":[]}
```
