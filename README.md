<div align="center">

<img src="docs/assets/logo.svg" alt="dsh-todo logo" width="96" height="96" />

# dsh-todo

**DeepSeek Harness 的四象限待办浮窗**

把重要的事，放在看得见的地方。

[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.4-4d6bfe)](#快速开始)
[![npm](https://img.shields.io/badge/npm-%40solitude__zy%2Fdsh--todo-cb3837?logo=npm)](https://www.npmjs.com/package/@solitude_zy/dsh-todo)
[![CI](https://github.com/SolitudeZY/dsh-todo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SolitudeZY/dsh-todo/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-0.2.1-blue)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-2ea44f)](#设计取舍)

[快速开始](#快速开始) · [核心特性](#核心特性) · [AI 工具](#让-ai-帮你记待办) · [架构](#架构) · [开发](#开发)

</div>

![dsh-todo — 四象限待办浮窗](docs/assets/hero.svg)

> 配图为矢量示意图；实际界面跟随 DSH 的亮/暗主题与字号设置。

---

## 项目定位

**dsh-todo** 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的一个社区插件：一张**始终浮在 DSH 窗口里**的可拖动待办卡片。

它解决的是「事情一多，就不知道先做哪件」的问题：

- **四象限优先级**：用颜色、缩进、色轨和字重共同表达「重要 / 紧急」，扫一眼就知道先做什么；
- **一眼可见的工作量**：头部显示待办数、正在跑的会话数；收起后变成一颗小药丸，仍然能看到四色密度条；
- **AI 原生**：在对话里说一句「帮我建三条待办」，模型通过 `todo` 工具一次写入多条，浮窗即时同步；
- **本地优先**：全部数据都是本地 JSON 文件，原子写入、带备份、坏文件可恢复，不联网、不遥测；
- **轻量**：没有额外进程、没有第三方运行时依赖、没有构建链；空闲时不轮询。

> **和会话计划清单的区别**：DSH 内置的 `todo_write` 是某个会话内的计划清单（整表替换、会话结束即失效）；`dsh-todo` 是跨会话的**长期待办清单**，两者互不覆盖。

## 核心特性

### 四象限：颜色 × 缩进

![四象限配色与缩进说明](docs/assets/quadrants.svg)

每个条目用四种冗余线索表达优先级，不只依赖颜色：

| 象限 | 语义 | 视觉 |
| --- | --- | --- |
| **Q1** | 紧急且重要 | 红色 · 无缩进 · 加粗 · 3 px 色轨 |
| **Q2** | 重要不紧急 | 绿色 · 缩进 5 px · 2 px 色轨 |
| **Q3** | 紧急不重要 | 琥珀色 · 缩进 10 px · 2 px 色轨 |
| **Q4** | 都不 | 灰色 · 缩进 14 px · 72% 不透明 |

- 头部四色**密度条**按各象限的未完成条目占比展开，一眼看出「今天忙的是什么性质的事」；
- 点条目右侧的彩色圆点即可改象限；点别处、按 `Esc` 或再点一次 `×` 都会取消，不会误改；
- 拖动条目只调整顺序，不改优先级；未完成与已完成各自独立排序，已完成自动沉到底部。

### 浮窗与交互

| 能力 | 说明 |
| --- | --- |
| 自由摆放 | 拖标题栏移动卡片；拖右下角斜线改宽度（240–640 px）与高度（最小 140 px） |
| 缩放字号 | `Ctrl` + 滚轮，整卡 0.8–1.6 倍缩放（CSS `zoom`，文字保持清晰） |
| 锁定 / 收起 | 锁图标打开后不可拖动或缩放；`▾` 收成药丸，点药丸展开 |
| 记住状态 | 位置、宽高、缩放、折叠、锁定、条目顺序、上次选择的象限全部持久化 |
| 快速新建 | 底部输入框回车或点 `↵`；右侧四个色点选择新条目的象限 |
| 完成与结果 | 点左侧圆圈 → 填写「完成结果」（默认「任务完成」）→ 回车确认；再次点击圆圈可撤销 |
| 行内改名 | 双击标题变为输入框，回车或失焦保存，`Esc` 取消 |
| 截止时间 | 支持 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`，逾期条目有视觉提示 |
| 归档 | 悬停点 `⇩` 藏入归档；归档只是隐藏，可随时恢复；归档项不计入工作量，也不进入 AI 的列表 |
| 删除保护 | 点 `×` 后变成「删除？」确认态，2.6 秒内再点一次才真正删除 |
| 双语界面 | 内置简体中文与 English，跟随 DSH 的语言设置 |

### 会话感知

- 头部实时显示 **`N 件 · M 正在跑`**，下方列出「正在跑」与「跑完未确认」的**主会话**标题（最多 4 条，`+N 个会话` 可展开）；
- 数据来自 DSH 自己的 `useSessionStatus` / `useSessions`，不轮询、不额外请求；
- **新会话自动建待办**：新建主会话时（`agent/created` 且 `source === 'startup'`，跳过恢复、子代理、fork）自动在浮窗里建一条 `新会话 · 待补充任务` 并关联该会话；
- **提示词引导**：向主会话注入一段 system prompt，让模型开工前先把这条待办改成真实任务标题（没有就先用 `todo add` 建一条），完成时标记 `done` 并写 `note`；
- 在 AI 对话里创建或修改待办时，会自动记下**当前会话**；也可以悬停条目点左侧 🔗，在卡片内的选择器里手动绑定一个主会话；`todo list` 会把本会话的条目标成「（本会话）」；
- 点会话标签会先预载会话，再切换过去，不闪「新会话」空壳。

## 让 AI 帮你记待办

直接说人话即可：

> 帮我建三条待办：交付巡检报告（今天 18 点前，最急最重要）、写周报（明天）、整理素材

模型会调用 `todo` 工具，和浮窗按钮共用宿主里的同一套 `TodoStore`：

| `action` | 用途 | 主要参数 |
| --- | --- | --- |
| `add` | 新建待办，一次 1–20 条 | `items[{ title, importance, urgency, due }]` |
| `list` | 查看清单，默认只返回未完成 | `scope: open \| done \| all` |
| `update` | 修改一条待办 | `id`、`patch{ title, importance, urgency, due, done, note }` |
| `remove` | 删除一条待办 | `id` |

- `importance` / `urgency` 取 `high` / `low`，默认分别为 `high` / `low`（即 Q2 重要不紧急）；
- 宿主会为新会话注册 system prompt 段（`dsh-todo:first-step-todo`，order 520）：模型开工前先 `update` 本会话的待办标题，做完标 `done` 并写完成结果；存量会话或没有待办时让它先 `add` 一条；子代理/旁路会话不注入；
- 结果返回 `summary`、当前未完成数 `open`，以及精简后的 `items[]`（`id` / `title` / `level` / `due` / `done`），方便继续改；
- 单次 `list` 最多返回 30 条，避免把整份清单灌进上下文；
- 写操作成功后，浮窗通过接口响应直接更新，不需要再次拉取。

## 快速开始

**前置要求**：可用的 DSH Desktop（已在 **DSH 0.3.0-rc.4 · Windows 11** 实测；`engines.dsh: >=0.3.0-rc.4 <0.4.0`）。插件本身没有 npm 依赖、无需构建。

### 方式一：从 npm 安装（推荐）

在 DSH 左侧 **插件 → 添加插件** 中输入 `@solitude_zy/dsh-todo`，或使用 CLI：

```sh
dsh plugin --profile desktop add @solitude_zy/dsh-todo
```

> npm 上的 `dsh-todo` 包名已被其他作者占用，所以本项目发布为作用域包 **`@solitude_zy/dsh-todo`**。刚发布的版本可能受 pnpm 24 小时发布等待期影响；要立刻安装请写明确版本号，例如 `@solitude_zy/dsh-todo@0.2.1`。

### 方式二：从源码安装

```sh
git clone https://github.com/SolitudeZY/dsh-todo.git
```

1. 打开 DSH 左侧的 **插件** 页 → 右上角 **添加插件**；
2. 填入克隆目录下 **`plugin` 文件夹的绝对路径**，例如 `E:\tools\dsh-todo\plugin`；
3. 确认安装 → 启用 `@solitude_zy/dsh-todo` → 打开任意会话即可看到浮窗。

或使用 DSH CLI（`desktop` 可按实际 profile 换成 `web`）：

```sh
dsh plugin --profile desktop add "file:<repo>/dsh-todo/plugin"
```

> 首次安装如果没看到浮窗，重新打开 DSH 窗口（或刷新 web profile 页面）即可；之后随 DSH 启动自动加载。

装好后在 **插件** 页确认 `@solitude_zy/dsh-todo` 已启用。卸载时在插件页移除它即可；数据目录不会被自动删除。

### 从源码运行测试

仓库的测试不需要安装任何依赖，Node.js 22+ 可直接运行：

```sh
node tests/host-test.mjs          # 宿主逻辑：存储、排序、路由、工具、恢复
node tests/client-render-test.mjs # 客户端渲染路径：卡片、药丸、拖拽、弹窗等状态
```

## 数据与隐私

默认数据目录为 `~/.dsh/plugins/dsh-todo/`；设置了 `DSH_HOME` 时使用 `$DSH_HOME/plugins/dsh-todo/`。

```text
~/.dsh/plugins/dsh-todo/
├─ todos.json              待办本体（每次修改立即落盘）
├─ todos.json.bak          上一版快照（约每 60 秒刷新）
├─ ui.json                 位置 / 宽高 / 缩放 / 折叠 / 锁定
└─ todos.corrupt-*.json    文件损坏时留下的现场（平时不会出现）
```

- **原子写**：先写 `.tmp`，再 `rename` 覆盖目标文件，进程被强杀也不会留下半个 JSON；
- **串行队列**：host 内所有读改写排队执行，两个入口（浮窗点击与 AI 工具）不会交错写坏数据；
- **坏文件不静默覆盖**：解析失败 → 把原文件改名 `todos.corrupt-<时间>.json` 留证 → 尝试从 `.bak` 恢复 → 仍失败才用空清单，并在浮窗顶部提示；
- **只在内存中替换成功写入的结果**：写盘成功前绝不更新缓存；写失败时前端保留草稿并给出「没保存成功」提示；
- **同源保护**：HTTP 路由只接受同源请求，跨站 `Origin` 返回 403；请求体上限 64 KiB；
- **无网络**：不发起任何网络请求，不上传任何数据，不包含遥测。

## 架构

![dsh-todo 架构总览](docs/assets/architecture.svg)

- **Host 半侧** `plugin/index.js`：零 `@deepseek-ai/*` 依赖；提供 `todo` 工具、`/dsh-todo/*` HTTP 路由与 `TodoStore`；可选服务 `webServer` 通过 `ctx.inject(['webServer'])` 延迟接入，服务尚未就绪时插件照常启动；
- **Client 半侧** `plugin/client.js`：手写浏览器模块（`window.__ModuleLoader__.load`），仅使用宿主 React；挂在根级 `shell.overlay` 插槽（id `dsh-todo.float`），不替换任何官方 UI；
- **数据流**：浮窗在挂载、窗口重新聚焦或会话状态变化时对账；每次写操作都会直接返回最新清单；
- **持久化**：`todos.json`（version 2，全局 `order`）与 `ui.json` 分离，前者只在待办变化时写，后者只在位置等偏好变化时写。

更完整的数据模型、HTTP 接口、工具契约与设计取舍见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**。

## 项目结构

```text
dsh-todo/
├─ plugin/                    # 可直接安装的 DSH bundle（无需构建）
│  ├─ package.json           #   dsh.bundle.patch + dsh.client
│  ├─ cordis.patch.yml       #   挂载一行 id/name = dsh-todo
│  ├─ index.js               #   Host：TodoStore + HTTP 路由 + todo 工具
│  ├─ client.js              #   Client：shell.overlay 待办浮窗
│  ├─ locale/{zh,en}.json    #   多语言
│  ├─ icon.svg               #   插件页图标
│  └─ README.md              #   DSH 插件页详情文案
├─ docs/
│  ├─ ARCHITECTURE.md        #   架构、数据模型、接口与取舍
│  ├─ DESIGN.md              #   设计与迭代记录
│  └─ assets/                #   纯 SVG 配图（hero / quadrants / architecture / logo）
├─ tests/
│  ├─ host-test.mjs          #   宿主逻辑离线测试
│  └─ client-render-test.mjs #   客户端渲染路径离线测试
├─ .github/workflows/ci.yml  # GitHub Actions：Windows + Linux 跑两组测试
├─ CHANGELOG.md
├─ LICENSE                    # MIT
└─ README.md
```

## 开发

- **无需安装依赖**：宿主只用 Node 内置模块；客户端是单个手写模块，React 从 DSH 的模块表 `require('react')` 获取；
- **改代码即生效**：`plugin/` 通过 `file:` / `link:` 形式装进 profile 后，DSH 的 HMR 会重载变更的插件（初装或升级后如未生效，可按 README 提示重新打开窗口）；
- **提交前跑测试**：`node tests/host-test.mjs`、`node tests/client-render-test.mjs`；
- **代码风格**：中文注释、JSDoc；不使用第三方运行时依赖；界面样式只使用 DSH 主题变量（`--dsw-alias-*`），并遵循 `prefers-reduced-motion`；
- **版本与变更**：见 [CHANGELOG.md](CHANGELOG.md)。

## 设计取舍与已知边界

- **只在 DSH 窗口里可见**：不做独立 Electron 置顶窗，避免额外常驻进程与上百 MB 内存；收起为药丸后可在 DSH 内任何面板、任何会话中常驻显示。
- **不做轮询**：挂载、聚焦、会话状态变化时才更新；多开窗口之间不实时同步（后写覆盖，下次对账拉齐）。
- **不做筛选器**：当前面向几条到几十条的日常清单；用「四象限排序 + 完成沉底 + 归档」控制长度。真的到了几百条，优先做搜索。
- **归档不是删除**：归档项保留在 `todos.json` 中，随时可恢复；AI 的 `list` 看不到归档项。
- **不做重复提醒 / 系统通知**：截止时间只是记录与视觉提示，不主动弹窗；
- **会话列表只列主会话**：子代理会话不进入头部的忙碌列表，它们的工作由所属主会话代表。

## 贡献与反馈

欢迎提 [Issue](https://github.com/SolitudeZY/dsh-todo/issues) 或 PR：请先跑一遍 `tests/` 里的两组测试，并在描述里写明 DSH 版本与复现步骤。更多使用细节也可查看 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。DeepSeek Harness 是 DeepSeek 的产品；本项目为非官方的社区插件，与 DeepSeek 官方无关。
