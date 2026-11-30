# 模板库三视图搜索与筛选实施计划

> **For agentic workers:** Use superpowers:executing-plans and verify each step before completion.

**目标** 让模板库三个浏览视图共用搜索和筛选，并让阵容侧栏只显示有结果的组合。

**设计** [模板库三视图搜索与筛选](https://chatgpt.com/space/page_09beeb59073c819196bfdf1cb70c3612)

**技术** React、TypeScript、Vitest 和现有浏览器验收脚本。

## 搜索和筛选

- [x] 在 `frontend/src/templates.test.ts` 验证事件多选取并集，并与两个搜索框及其他条件叠加。
- [x] 在 `frontend/src/templates.ts` 增加共用事件 ID 筛选。在 `frontend/src/TemplateLibrary.tsx` 复用同一批匹配组，保留事件分类侧栏的导航状态。
- [x] 在 `frontend/src/TemplateFilters.tsx` 和 `frontend/src/templates.css` 改用居中筛选窗口，保留事件类型的搜索、多选和清除。现有两个搜索框与该窗口入口同时提供给三个视图。

## 阵容结果

- [x] 在 `frontend/src/TemplateLineupBoard.test.tsx` 验证零结果组合不会列出，且顺序可用作回退选择。
- [x] 在 `frontend/src/TemplateLineupBoard.tsx` 和 `frontend/src/TemplateLibrary.tsx` 以共享查询结果更新阵容侧栏、看板和详情。保留通用英雄模板的继承和去重。
- [x] 运行前端测试与构建。在浏览器验证浮窗、跨视图状态、清空筛选及阵容空结果。
