# 模板库统计看板实现计划

**目标** 在模板库按阵容统计已通过审核的模板，独立维护阵容行和英雄名单。

**架构** Python 模板接口保存独立看板文件，React 使用当前赛季、模式的模板快照和条件解析器计算统计。使用 TypeScript、原生 dialog 和 Vitest。

**设计** [已确认的统计看板方案](https://chatgpt.com/space/page_e30633f58a548191abc55eda2186ab13)

## 约束和验收重点

仅初审、复审通过可计数。注意无名单、清空名单、跨阵容条件、通用天赋和重复等级。知识笔记只用于初始化，不同步、不检查、不回写。

## 步骤

- [x] 在 frontend/src/templateStats.test.ts 覆盖分母、审核、去重和通用组边界。在 templateStats.ts 实现按阵容汇总，运行 npm.cmd test -- templateStats。
- [x] 在 frontend/template_stats.py 保存独立行，在 templates_http.py 提供 GET 和 POST /api/templates/statistics。用临时目录测试初始提取、新增、清空和重新读取。
- [x] 在 main.tsx 和 TemplateLibrary.tsx 接入动态切换。在 TemplateStatistics.tsx 实现五列表格和英雄弹窗，沿用模板库字体、深蓝底 #102438、正文 #e4edf4、分隔线 #35506a、次要文字 #a5b9c9、操作色 #72d5b5。用数字和文字区分覆盖情况。运行前端构建和导航回归测试。
