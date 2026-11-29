# 万象棋知识生成工作流实施计划

> 执行使用 superpowers:subagent-driven-development。步骤按完成状态勾选。

**目标**　生成可直接打开、编辑、逐段追溯和送审的 schema6 笔记文件。

**设计**　每次运行导出一个 `notes` 包和同名溯源文件。笔记页复用结构化编辑器，送审由服务端现有提案系统处理。

**代码**　Python 工作流和提案服务，React/TypeScript 笔记和提案页面。

**依据**　[知识工作流设计](../specs/2026-11-27-knowledge-generation-design.md)

## 交接格式

- 主文件为 `{notes: [{body, metadata}]}`。`body` 是 schema6。`metadata.id` 和 `metadata.type` 固定，已有笔记保留生成时 `metadata.revision`，新笔记没有正式 `revision`。
- 溯源文件使用 `{schema_version: 1, run_id, notes, stages}`。`notes[noteId].nodes[nodeId]` 保存 `stage_ids` 和 `generated_value`。`stages[stageId]` 保存 `label`、`input`、`output` 和模型节点的 `prompt`。编辑器保留生成记录，通过 `generated_value` 区分本地改稿。
- `POST /api/proposals/note-bundle/submit` 接收 `{document, detail?}`，响应 `{ids, issues?}`。`issues` 是 `{note_id, node_id?, message}` 数组。提案记录按段暴露从对应私有提案读取的溯源。数据库审批权限和本地文件授权沿用各自的既有规则。

## 任务一　工作流

- [x] 用测试钉住多笔记、原样保留字段也逐条调用模型、输入不改动、主文件和溯源配对、重复输出和恢复，以及字幕缓存、证据定位和真实 prompt。
- [x] 在 `workflow/knowledge_generation/` 实现输入清单、文字稿准备、三类槽位、字段模型调用、校验及文件导出。延用模板的模型配置，为文字稿纠错和知识更新提供独立模型节点。引用规范落实为工作流自有参考资料和 prompt 模板。
- [x] 运行 `python -m unittest discover -s workflow/knowledge_generation -p 'test_*.py'`，补 CLI 示例和本地回放示例。

## 任务二　笔记文件模式

- [x] 验证可选择工作流 JSON 并切换包内笔记，任何身份都能编辑目录与工作流文件，浏览器无法回写时可下载，编辑后的送审版本与显示内容一致。
- [x] 扩展 `frontend/src/FileNotesWorkspace.tsx` 和文件读取工具，复用现有结构化编辑交互，与知识目录入口并存。文件溯源复用折叠 prompt 的交互。把保存版本交给送审入口，按身份显示数据库操作并保留未保存保护。
- [x] 运行文件笔记和相关 React 测试，检查桌面与窄屏布局。

## 任务三　送审和审批

- [x] 测试证据差异、新增章节、整篇新建和有关联的变更，测试旧基线、有冲突的独立段落、身份权限及重复提交。
- [x] 在 `frontend/note_import.py` 和现有提案服务中增加工作流文件入口，复用校验、差异及事务。提案支持新建笔记和依赖组。已生成的溯源关联提交版本，存储遵从提案权限。数据库模式展示逐段差异和溯源。
- [x] 运行提案服务回归、前端类型检查和生产构建，使用本地运行验证导出、打开、编辑、送审和审批。

## 复核重点

- 新旧笔记同批，类型明确，已有节点 ID 和正式基线可追踪。
- 本地编辑账户权限独立于数据库送审，文件权限拒绝时能安全导出副本。
- 原内容保留、编辑后内容、人工新增分别能在溯源页辨认。
- 依赖变更一起批准，版本冲突及重试不会造成重复或部分应用。
