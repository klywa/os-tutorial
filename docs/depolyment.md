# 两站日常更新：执行脚本

以下适用于已经部署好的网站。本地双向同步脚本只操作万象棋；服务器 `update-sites` 可以更新万象棋和 Pokilot。Pokilot 沿用服务器当前部署分支（例如 `master`），更新前需将代码上传到 GitHub 的同名分支；脚本不会切换分支。

## 内网版导出

在项目根目录执行 `./.wxq-runtime/Scripts/python.exe deploy/export_internal.py`，输出到同级的 `os-tutorial-internal`。导出使用空的知识索引、阵容名录、笔记匹配和模板库，包括清空模板事件和话术。卡牌资料、赛季卡库及图片随应用导出。内网版的 GitHub 仓库忽略整个 `/knowledge/` 和 `/templates/`。新克隆在首次启动时创建空库，并从 `website-data/` 恢复卡牌和图片。导出成功后会替换上一次输出目录，源项目数据保留。

## 首次安装服务器命令（只做一次）

先在 **Windows 本机 PowerShell** 上传本次代码，再上传安装脚本：

```powershell
Set-Location D:\GameProjects\os-tutorial
powershell -NoProfile -ExecutionPolicy Bypass -File .\publish-local.ps1
scp .\deploy\install-update-sites.sh root@klywa.xyz:/tmp/install-update-sites.sh
```

然后在 **服务器 SSH 窗口** 执行：

```bash
sudo bash /tmp/install-update-sites.sh
```

等显示“安装完成”，以后直接使用下面的日常命令。

首次升级若报 `Address already in use`：在本机重新执行本节的发布、上传安装脚本两步。确认成功后，在服务器执行下面这一条命令。万象棋会暂停访问直到安装完成，Pokilot 不受影响；安装失败会尝试恢复网站服务并保留失败提示。

```bash
bash /tmp/install-update-sites.sh --recover-port
```

## 如果更新报“clone 超过 180 秒”（恢复一次即可）

先在 **Windows 本机 PowerShell** 逐行执行。第一条发布命令成功后，再执行两条上传命令；上传时提示输入密码，填写服务器 root 的 SSH 密码：

```powershell
Set-Location D:\GameProjects\os-tutorial
powershell -NoProfile -ExecutionPolicy Bypass -File .\publish-local.ps1
scp .\deploy\release.py root@klywa.xyz:/tmp/os-tutorial-release.py
scp .\deploy\recover-os-tutorial-update.sh root@klywa.xyz:/tmp/recover-os-tutorial-update.sh
```

然后在 **服务器 root SSH 窗口** 执行：

```bash
bash /tmp/recover-os-tutorial-update.sh
```

保持窗口打开，等到显示“恢复完成”，再刷新网站。下载与构建期间旧网站继续运行。脚本若提示更新正在运行，等待原任务结束后再执行同一命令。若报 Git 连接错误或再次超时，保留完整输出。

恢复成功后，以后仍执行 `update-sites --os-tutorial`，不需要再次上传恢复脚本。

## 1. 本地代码、正式笔记 → GitHub

在 **Windows 本机 PowerShell** 执行：

```powershell
Set-Location D:\GameProjects\os-tutorial
powershell -NoProfile -ExecutionPolicy Bypass -File .\publish-local.ps1
```

完成后再更新服务器。本机统一使用 `http://127.0.0.1:5173/`。发布和拉取脚本会恢复缺失的本机服务，验收 5173 的首页、静态资源及 API，并通知已连接的 5173 页面刷新。

万象棋服务器已启用 `os-tutorial-update.timer`，每五分钟检查 Git 更新；有新提交时通过现有发布器构建、校验并切换版本，没有新提交则跳过构建。若要立即更新，仍可执行 `update-sites --os-tutorial`。

万象棋发布器只保留一份历史更新快照。只有新快照的正文、提案数据库和图片全部复制成功，才会清理旧快照。手动触发和定时触发共用这套规则。

新版本切换且健康检查通过后，发布器保留当前版本和上一个运行版本。更早的自动发布目录只有在工作区干净、没有待恢复的写入且本地分支都已包含在新版本时才清理。清理失败会记入更新日志，剩余文件会在下次成功发布后重试。账号、提案、卡牌等独立运行数据继续保存在各自目录。

`master` 推送也会触发 GitHub Actions 的 `Deploy Wanxiangqi` 工作流，立即调用同一更新器；五分钟定时检查保留作兜底。工作流使用专用受限 SSH 密钥，只接受部署提交的命令，不能执行任意服务器命令；部署串行执行，完成后核对目标提交已包含在运行版本中。工作流配置为 `.github/workflows/deploy-os-tutorial.yml`，仓库 Secrets 为 `OS_TUTORIAL_DEPLOY_KEY` 和 `OS_TUTORIAL_KNOWN_HOSTS`；私钥不放进 Git。查看仓库 Actions 页面可确认本次部署结果。

让 Codex 帮忙更新本项目时，默认执行本地 `publish-local.ps1`，成功后通过本机 `C:\Users\klywa\.ssh\id_ed25519` 连接 `root@klywa.xyz`，运行 `update-sites --os-tutorial`，最后核对服务器版本、服务状态和公网访问。密钥已配置，保留原有密钥和密码登录；不上传私钥，不默认更新 Pokilot。任一步失败先保留日志并查明状态，不重复强推或强制重启。

代码目录的 JavaScript 文件支持 `.js`、`.cjs` 和 `.mjs`。若提示“待上传提交含白名单外文件”，检查列出的路径并修复原因，再重跑同一条发布命令。检查范围包括尚未推送的提交历史，工作区干净或后来删除文件不会跳过历史检查；私有资料和凭据仍禁止上传。

发布成功或失败后都会检查本机前端。每次启动最长等待 120 秒，进程退出时最多自动重试 3 次。后台服务独立于发布窗口，关闭发布窗口后仍可访问 `http://127.0.0.1:5173/`。若恢复失败，输出会分别记录 Git 同步结果与本机验收错误，并显示进程信息和日志路径。

## 2. GitHub → 线上网站

在 **服务器 root SSH 窗口** 更新两站：

```bash
update-sites
```

只更新万象棋：

```bash
update-sites --os-tutorial
```

只更新 Pokilot：

```bash
update-sites --pokilot
```

若旧版报“Pokilot 分支必须是 app”，先在本机运行发布脚本上传修复，再在服务器依次执行：

```bash
update-sites --os-tutorial
update-sites --pokilot
```

普通 sudo 用户在命令前加 `sudo`。失败时停止后续更新，并显示日志路径；先保留日志处理错误，再重试。

## 3. 线上正式笔记 → 本地

本地和网站同时修改时，`publish-local.ps1` 按笔记与段落 ID 合并：不同段落自动合并，同段改文、删改或顺序分歧进入管理员右上角“同步冲突”。只有冲突笔记暂停正式编辑，其它笔记和提案可继续保存；处理前读者继续看服务器原展示版。网页可逐项选择版本或手工改稿；遇到新版本会要求重新核对并保留旧稿。不要手动解决 `.meta.json` 的 Git 冲突或整份选 ours/theirs。

`pull-local.ps1` 仅快进下载，不隐式上传；本地有改动或已分叉时先执行 `publish-local.ps1`。网站后台在临时目录合并代码，网络阶段不占用正文保存锁；部署前再次核对网站快照，期间有人保存便推迟切换。

历史存储通过 `knowledge/index.meta.json` 的 `storage_version: 2` 显式启用：当前附件只保存历史引用，完整旧文、证据和版本位于 Git 跟踪的 `knowledge-history/`，同步裁决位于 `knowledge-sync/`。先把兼容代码部署两端，再运行 `.codex/skills/wanxiangqi-knowledge/scripts/migrate_knowledge_history.py ROOT` 预演；核对容量与备份后加 `--apply`。迁移自动备份 `raw/backups/history-migration/`，原正文、稳定 ID 和旧版本 ID 保留；不改写 Git 历史。出错保留事务、日志和备份，修复原因再重跑。

线上管理员确认的正式笔记同步到 GitHub 后，在 **Windows 本机 PowerShell** 执行：

```powershell
Set-Location D:\GameProjects\os-tutorial
powershell -NoProfile -ExecutionPolicy Bypass -File .\pull-local.ps1
```

本机有未提交改动时先用发布脚本处理。无更新时复用正在运行的服务；有更新时按需构建并恢复服务。两种情形都验收 5173。更新脚本使用 8765 作为本机 API 端口。

首次升级遇到“不支持安全停止”时，在原服务窗口按一次 `Ctrl+C`，再运行脚本。脚本会保留其他项目的进程。本地同步与后台服务日志位于 `raw/local-sync/`。

打开网站后先使用已有账号登录；未登录不能浏览内容，`/os-tutorial/admin` 兼容相同登录页。管理员可在右上角切换管理员、编写员和浏览者身份；编写员提交提案供管理员审核，浏览者（viewer）仅可阅读、复制和导出。笔记标题右侧“导出json”按章节层级导出整篇阅读正文。本地服务继续免登录，本地调试不会自动上传，上传需明确运行发布脚本。

公网所有已登录角色均可访问“卡牌库”；官网同步控制只在本地管理员界面提供。服务器通过独立的 `os-tutorial-cards.timer` 每五分钟检查是否到期，北京时间每天 09:00 抓取官网，错过时补检，失败按原同步引擎退避重试。工作区、同步状态和不可变卡牌版本保存在 `/var/lib/os-tutorial/cards`，不会写回 Git 或修改正式笔记；代码发布也不会覆盖已同步版本。失败继续提供上次完整数据；成功切换后仅保留当前卡牌快照，已打开的页面遇到过期版本会自动重新载入。

首次启用或更新这两个单元时，在新代码部署完成后备份现有同名单元，将 `deploy/os-tutorial-cards.service`、`deploy/os-tutorial-cards.timer` 安装到 `/etc/systemd/system/`，运行 `systemd-analyze verify`，再执行 `systemctl daemon-reload` 和 `systemctl enable --now os-tutorial-cards.timer`。首次验收执行 `systemctl start os-tutorial-cards.service`，核对 service 的退出结果、timer 的下次检查时间及登录后 `/os-tutorial/api/cards/status`。日更过程不持有笔记保存或代码切换锁；不需要重启网站服务。

脚本显示更新成功后，刷新 https://klywa.xyz/os-tutorial/ 和 https://klywa.xyz/pokilot/ 检查网站。
