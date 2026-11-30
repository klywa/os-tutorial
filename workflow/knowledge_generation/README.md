# 万象棋知识生成工作流

在项目根目录运行。每次运行导出一个工作流 JSON，其中包含全部目标笔记的 schema6 正文和附件。同名 `-detail.json` 保存逐段来源、输入输出和实际 prompt。运行目录保存输入快照和模型调用记录。

```powershell
$python = '.wxq-runtime/Scripts/python.exe'
& $python -m workflow.knowledge_generation.run start .\知识输入.json `
  --run-dir .\raw\knowledge-runs\第一稿 --output .\exports\知识结果.json `
  --provider codex --model default
```

## 输入清单

```json
{
  "sources": [
    {"transcript": "攻略.txt"},
    {"url": "https://www.bilibili.com/video/BV1xxxxxxxxx/?p=1"}
  ],
  "notes": [
    {"type": "other", "path": "knowledge/other/基础知识.json"}
  ],
  "targets": [
    {"type": "other", "title": "基础知识"},
    {"type": "other", "id": "auction-basics", "title": "拍卖规则"}
  ]
}
```

将示例链接替换为实际视频。文件路径相对于输入清单，`--root` 默认取当前目录。文字稿用 UTF-8，每行非空正文按顺序编号。B 站优先复用本地可读文字稿，采集新字幕或 ASR 时调用识别纠错节点。视频没有可核实时间轴的部分可用于查找上下文，证据引用使用实际可定位片段。

在视频来源上加 `"correct_asr": true`，可对已缓存的带段号文字稿再次执行识别纠错。修订仅用于这次运行，保留原段号和时间范围，原始转写文件仍可查阅。需要从空白笔记开始时，省略 `notes`，并使用尚未在正式库登记的新目标。

笔记类型可为 `player`、`lineup` 或 `other`。`notes` 可省略，所列笔记供槽位发现和识别链接目标参考。成功生成的文件只包含 `targets`。已有目标优先使用正式 ID。也可按明确标题匹配项目索引。路径默认读取同名 `.meta.json`，可通过 `metadata_path` 指定，也支持带 `body` 和 `metadata` 的单篇 JSON。选取一个已生成文件中的笔记时，填写该文件的 `path`、笔记的 `type` 和 `id`。新棋手或阵容目标须提供 `player_id`，如 `player:24`。阵容标题用 `阵容名-棋手名`。可选 `seasons` 指定卡牌数据适用季，默认 `S1`。

已有目标的所有字段和补齐槽位都逐条重审。新笔记的适用字段逐条生成。可在目标添加 `sections` 来显式提供补充字段，如 `[{"title":"基本规则／行动","keys":["买牌"]}]`，子章节路径以全角 `／` 分隔。省略时由槽位节点从本次来源补充。

模型每次更新一个字段，可阅读完整文字稿。文字稿在提示词中以分段纯文本呈现，保留来源编号、段号和已有时间范围。逐字段更新的 JSON 上下文提供段落名称、原文、已有证据和人工保护。段落内部 ID、排版标记和抓取信息不写进该提示词。每个字段单独记录槽位、正文和校验过的证据。

新运行的「知识槽位」「逐字段更新」「阵容概览」都用独立的「卡牌参考」文本章节，按赛季和类型分组。知识槽位和阵容概览参考整套阵容的匹配卡牌。逐字段更新优先按当前字段名称和原文筛牌，新条目也从提到该条目的文字稿句子查找关联卡牌。空白的阵容原理和运营段落可参考已识别的阵容英雄。每张卡沿用现有引用键，供引文和概览校验。卡牌的 `official_id` 和空字段省略。旧运行恢复时沿用快照中的提示词格式。

阵容英雄承担战斗职责时，使用适用赛季的卡牌属性、技能和效果解释原因。工作区的对应赛季官网卡库可补足工作流内置参考。阵容概览节点根据实际来源填写阶段成员、核心英雄、推荐天赋和效果牌，按稳定卡牌 ID 记录，并在溯源中保留每项的引用。

「英雄」章节每位英雄一个条目，依次显示作用、觉醒需求、等级投入、购买策略、上阵时机、出售时机、使用技巧、适合装备和获得途径。缺证据、漏填或空白的子项自动写成「待补充（该项的填写要求。）」并继续生成。溯源中的 `hero_field_gaps` 记录补位项，已有结论的证据照常校验。受人工保护的条目保留原文，补齐预览保存到校验阶段的 `hero_field_display`。

阵容目标可用 `modes` 明确指定已确认的「万象大赛」或「万象速决」。未指定时，生成只采用来源明确提到的适用模式。来源未能确认时，笔记阅读处显示「模式待确认」。

## 模型配置与恢复

模型通道与模板生成工作流一致。`codex` 使用本机 Codex CLI，`gemini` 使用 Gemini，`openai` 使用 Chat Completions 兼容的外部或自部署 API。全局提供 `--provider` 和 `--model`。用 `--node-config` 指定各模型节点的覆盖项。

```json
{
  "asr_correction": {"provider":"gemini","model":"gemini-flash-latest"},
  "knowledge_slots": {"provider":"codex","model":"default"},
  "knowledge_update": {"provider":"openai","model":"local-model","base_url":"http://localhost:8000/v1"},
  "lineup_overview": {"provider":"codex","model":"default"}
}
```

API 密钥使用环境变量。可用 `api_key_env` 为兼容 API 节点指定环境变量名。模板与写作规则随运行保存，知识更新时内联 `references/writing-strategy.md` 全文。更换本工作流的卡牌资料时更新 `knowledge/` 中对应赛季的独立快照。

```powershell
& $python -m workflow.knowledge_generation.run resume --run-dir .\raw\knowledge-runs\第一稿
```

恢复使用保存的输入和节点设置，重用通过校验的结果。输出目录中的同名文件应属于同次运行。占用路径的其他文件须移到合适的位置，或使用新的输出路径创建新运行。

### 本地回放

用 `--provider local --model editorial --local-replies .\回复.json` 在本机运行。固定的字段可按 `knowledge_update:<笔记ID>:<节点ID>` 提供回复。同一笔记内唯一的 key 可替代节点 ID。槽位用 `knowledge_slots:<笔记ID>`，阵容概览用 `lineup_overview:<笔记ID>`，语音纠错用 `asr_correction:T1` 等来源编号。

```json
{
  "knowledge_slots:auction-basics":{"sections":[{"title":"拍卖步骤","keys":["出价前检查"]}]},
  "knowledge_update:auction-basics:出价前检查":{"action":"write","value":"出价前先确认当前能量。","kind":"general_strategy","inference":false,"evidence":[{"source":"T1","first":1,"last":1}]}
}
```

证据编号对应所给文字稿中的实际原句。已有无新增证据的字段可返回 `{"action":"keep","reason":"本次资料未涉及该段"}`。缺少证据的槽位可返回 `{"action":"gap","reason":"缺少证据的具体内容"}`，原因可在「溯源」中查看。

## 审查

在「全部笔记」切换到文件模式，打开主文件，按同名规则加载 `-detail.json`。逐段点击「溯源」会直接显示该字段的正文、处理结果和来源证据。原始输入提示词可按 Markdown 标题逐层展开。用户可在本地编辑后选「转为提案」，再到数据库模式审查本次改动和同一份字段溯源。
