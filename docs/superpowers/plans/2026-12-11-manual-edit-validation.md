# 人工编辑最小必要校验实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**：全项目人工编辑只触发本次实际变动及其直接依赖所需的业务校验，允许逐项修复历史数据。

**架构**：各业务写入层在现有锁或事务下取得最新记录，完成合并、规范化和授权检查后，再比较最终候选记录。对新增、修改、删除和顺序变动分别应用业务规则。通过现有写入点和错误契约返回结果。

**技术栈**：Python、SQLite、JSON、React/TypeScript、unittest、Vitest。

**实施方式**：分任务实现，每项独立审查，最后做全项目回归审查。

**设计**：[人工编辑的最小必要校验](../specs/2026-12-11-manual-edit-validation-design.md)

**入口盘点**：[人工写入入口盘点与验收依据](2026-12-11-manual-edit-validation-inventory.md)

## 全局约束

- 稳定 ID 用于匹配对象和列表项。无独立 ID 的引用列表按引用值识别成员变化，排序规则单独检查。
- 保留现有权限、版本冲突、编辑锁、文档与存储结构、必要引用和事务保护。读取相关记录以核对唯一性或反向依赖仍属必要校验。
- 旧问题不得拦住无关改动。同一列表中可删掉旧失效项或修改另一项。已存在的旧数据原样保留，写入只应用本次提交。
- 全新记录校验全部初始字段。导入文件校验格式。既有记录经人工编辑、合并或审批写入时按最终差异校验。独立自动生成、同步和导入路径沿用现有契约。
- 使用临时目录和测试数据库复现旧数据状态。错误保留现有 API 状态和草稿行为，指出出错的对象或字段。

## 审阅重点

| 情况 | 所属任务和预期 |
| --- | --- |
| 完整载荷带着原样的旧 ID | 任务 2、4，保存通过，旧 ID 原样保留 |
| 调整列表顺序或仅修改其他项 | 任务 2，未改引用不触发当前卡库校验，排序相关规则仍生效 |
| 删除引用目标但引用字段没提交 | 任务 2、3，站位或模板依赖触发校验 |
| 多项写入中途遇到非法项或版本冲突 | 任务 3、4，沿用该入口的原子性和冲突语义 |
| 审批或人工解决冲突经过另一条调用链 | 任务 2、3，同样的最终改动得到同样的业务校验结果 |

命令从项目根目录运行，使用 `./.wxq-runtime/Scripts/python.exe -B`。下文 `<python>` 指这条命令。

## 任务 1 全项目写入盘点

**文件**：`frontend/server.py`、`frontend/website_server.py`、`frontend/src`、`.codex/skills/wanxiangqi-knowledge/scripts/wxq.py`，及这些入口调用的写入模块。产出是实施报告里的入口矩阵。

- [ ] 用 `rg -n 'def do_(POST|PUT|PATCH|DELETE)|self\.command|def main\(' frontend/server.py frontend/website_server.py .codex/skills/wanxiangqi-knowledge/scripts/wxq.py` 找到入口，从编辑控件、管理员命令和路由追到锁内写入点。
- [ ] 每个写入家族记录入口、记录与列表项的键、必要依赖、现有宽校验、现有测试和处理结论。至少覆盖笔记、模板、阵容名录、来源与文字稿、采集、卡牌标签、批注、使用率匹配、本地工作流笔记及管理设置。审批、历史恢复和人工冲突解决按实际落点列入。
- [ ] 对已按实际变动检查的入口记录理由。对新发现的宽校验补一个独立任务，注明文件、失败用例和验证命令，再进入全项目验收。相同写入逻辑只改一处。

## 任务 2 笔记正文、阵容概览与审批

**修改**：`.codex/skills/wanxiangqi-knowledge/scripts/json_store.py` 的 `edit` 和 `validate_semantics`，`workspace.py` 的 `validate_meta`，以及需要按依赖细化的 `overview.py`、`tactics.py`。保留入口签名和现有完整校验默认行为。

**测试**：`.codex/skills/wanxiangqi-knowledge/tests/test_note_edit_overview.py`、`test_json_overview.py`、`frontend/test_proposals.py`。

- [ ] 写回归用例。保存已知有效的概览，随后让卡库移除其中一个天赋 ID。断言正文、说明、同列表另一项的有效替换和纯重排可保存，旧引用未被改写。另断言新加未知 ID、删除仍在站位中的英雄和改赛季导致旧引用失效会失败，失败后版本和正文未改变。
- [ ] 通过现有条目/提案入口覆盖同一旧引用场景。断言直接保存与审批均保存有效正文，失效变更均被拒绝。用既有导入测试确认新建笔记的无效初始概览继续被拒绝。
- [ ] 运行 `<python> -m unittest discover -s .codex/skills/wanxiangqi-knowledge/tests -p 'test_note_edit_overview.py' -v`，预期正文或概览逐项编辑的回归场景在旧代码失败。
- [ ] 在统一写入处传入锁内旧记录。建议给 `validate_semantics(root, record, *, previous=None)` 增加可选参数。无旧记录继续走完整校验。提交最终候选时只校验有差异的语义项和必要依赖。保持正文结构、证据、版本和事务检查。删除后期成员、删除变阵及改变赛季分别检查受影响的站位、绑定或赛季引用。
- [ ] 重跑上述命令，并将模式分别替换为 `test_json_overview.py`、`test_note_create.py`。运行 `<python> -m unittest discover -s frontend -p 'test_proposals.py' -v`。预期新增及原有用例通过。
- [ ] 独立提交本任务的笔记改动及回归测试。

## 任务 3 模板组、事件与人工冲突解决

**修改**：`frontend/templates_store.py`、`templates_schema.py`、`templates_sync.py`，必要时接入 `templates_proposals.py`。保留现有公开写入入口，复用 `_commit(root, before, after, ...)` 的前后记录，并核对已有 `validated` 路径由谁提供校验。

**测试**：`frontend/test_templates.py`、`test_templates_proposals.py`、`test_templates_sync.py`。

- [ ] 构造带旧问题的模板库。改一条普通话术时同组旧问题不阻止保存，未改话术字节内容保持一致。修改事件参数影响所绑定条件时拒绝不兼容结果，无关组既有问题不阻止保存。新增非法引用仍拒绝。用人工解决单组冲突、固定话术保护、多项审批保留原子性和旧版本冲突各加一个针对性断言。
- [ ] 运行 `<python> -m unittest discover -s frontend -p 'test_templates*.py' -v`，记录预期的新回归失败及既有测试基线。
- [ ] 从锁内前后记录按事件、模板组、话术 ID 识别变动。在模板现有校验层为相关规则提供范围。事件签名变化时只找使用该事件且受变化规则影响的组，解决冲突时使用同样的比较。保留作用域、条件表达式、固定话术、撤档实体和全量导入原有保护。
- [ ] 重跑模板测试命令，预期全部通过。单独核对冲突提交生成的审计记录及失败时未写入部分变动。
- [ ] 独立提交模板改动及回归测试。

## 任务 4 阵容名录、来源、采集和盘点发现的其他入口

**已知文件**：`frontend/lineup_catalog.py` 的 `LineupCatalog.save(payload)`，`frontend/source_edit.py` 的 `save_metadata(root, sid, payload, store)`，`frontend/crawler.py` 的 `Store.save_creator(payload, create=None)`。现有 API 签名保留。若任务 1 找到其他宽校验，给该入口单独列回归和写入点。

- [ ] 在 `.codex/skills/wanxiangqi-knowledge/tests/test_lineup_catalog.py` 构造旧英雄或旧重复组合。只改排序或常用名时通过，新增无效英雄或制造重复组合时失败，旧版本仍返回冲突。
- [ ] 在同目录的 `test_source_edit.py` 用完整相同旧主题标签提交无关字段，断言可保存且旧标签保留。改成新的未知标签应失败。保留实际提交字段的权限和版本保护。
- [ ] 在同目录的 `test_crawler.py` 构造旧监听配置。只切换启停时无关旧字段不触发重验。启用动作若确实依赖配置项，失效的依赖应在该动作中拒绝。新增非法配置应失败。确认定时任务状态和失败后的写入结果。
- [ ] 用 `<python> -m unittest discover -s .codex/skills/wanxiangqi-knowledge/tests -p 'test_lineup_catalog.py' -v` 分别替换三个测试文件名运行，记录旧代码的新回归结果。
- [ ] 分模块在现有事务内应用实际差异。名录只在名称或英雄组成相应变化时查重和验引用，来源只检查变更的主题标签，采集区分编辑字段和启停必要前置条件。对其他已符合规则的入口保留其实现。
- [ ] 重跑三个命令，预期通过。对任务 1 新增子任务执行其定向测试。每个业务模块保留独立可验证的提交。

## 盘点补充的实施范围

- 本地模板 JSON 按原始记录的字段与条目差异写回，保留修改前后两次文件版本检查。严格导入继续检查全文件。
- 批注完成只检查已审阅目标范围内的结论和证据，包括挂到可见节点的迁移证据。
- 网站手工发布比较已保存提交和可信 Git 基准。重试重建基准，候选合并仍检查跨记录依赖，快路径才使用与发布内容一致的包输入。

## 任务 5 全项目回归和交付

- [ ] 逐行核对入口矩阵。每个入口有测试证据或已有局部校验的代码依据。自动路径的排除结论写明原有写入保护。
- [ ] 运行 `<python> -m unittest discover -s .codex/skills/wanxiangqi-knowledge/tests -v` 与 `<python> -m unittest discover -s frontend -v`。预期两套用例返回成功，记录任何已知基线失败并给出对照。
- [ ] 运行 `npm --prefix frontend test` 和 `npm --prefix frontend run build`。预期 Vitest 和生产构建都成功。
- [ ] 用隔离测试库走本地入口和网站入口。正文旧天赋复现、故意提交新失效引用、审批和失败后草稿四项分别读回验证。若只执行自动化集成测试，交付时据实记录浏览器验收状态。
- [ ] 检查最终差异没有批量改写历史引用或用户的未提交资料。交付入口矩阵、实际命令结果和仍保留的必要校验。
