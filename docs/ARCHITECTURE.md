# dsh-todo 架构说明

> 对应版本：v0.2.1。面向想读源码、排障或参与贡献的开发者；安装与使用请看[根目录 README](../README.md)。

## 概览

dsh-todo 是一个标准的 DSH bundle（npm 包名 `@solitude_zy/dsh-todo`）：一个 Host 插件（Node）加一个 Client 浮层（浏览器），存储在本地 JSON 文件里。

![架构总览](assets/architecture.svg)

| 部分 | 文件 | 职责 |
| --- | --- | --- |
| Host | `plugin/index.js` | `TodoStore`、HTTP 路由、`todo` 工具；零 `@deepseek-ai/*` 依赖 |
| Client | `plugin/client.js` | 挂在 `shell.overlay` 的浮窗；通过同源 `fetch` 读写 |
| 挂载声明 | `plugin/cordis.patch.yml` | 插入一行 `id: dsh-todo`、`name: '@solitude_zy/dsh-todo'` |
| 清单 | `plugin/package.json` | 包名 `@solitude_zy/dsh-todo`；`dsh.bundle.patch`、`dsh.client`（`platform: web`、`immediately: true`）；`engines.dsh: >=0.3.0-rc.4 <0.4.0` |

整个插件没有构建步骤：Host 入口直接是 ESM，Client 入口是 `window.__ModuleLoader__.load(...)` 手写模块，只从宿主的模块表 `require('react')`。

## 数据流

```
用户操作（浮窗点击/拖拽）
        │ 同源 fetch
        ▼
  client.js ──────────────►  /dsh-todo/*  ──►  TodoStore ──►  todos.json / ui.json
        ▲                         ▲                ▲
        │ 响应体直接更新视图         │                │
  useSessionStatus()              │         ctx.tools: todo
  useSessions()                   │                ▲
        ▲                         │                │
   DSH 状态直推                      └──── AI Agent（同会话自动关联）
```

- **读**：浮窗挂载时 `GET /dsh-todo/state` 拉一次；窗口重新聚焦、会话状态变化时再对账一次；
- **写**：先乐观更新界面 → `POST /dsh-todo/todo` → 成功用响应里的最新清单替换；失败回滚并提示，输入草稿保留；
- **不做轮询**：不设 `setInterval` 轮询服务；展开态有一个 60 秒的本地计时器，仅用于刷新「已逾期」的显示，收起时清除；
- **会话状态**：`useSessionStatus` / `useSessions` 是 DSH 给每个 slot 的标准 props，只筛选主会话（`origin !== 'subagent'`）。

## 新会话自动待办与提示词引导

Host 在 `apply(ctx)` 里：

1. `ctx.on('agent/created', ...)`：只处理 `payload.source === 'startup'` 的新建主会话；`session.header.origin !== undefined`（subagent / side / rewind）或 `header.isSeeded === true`（fork）跳过。命中时调用 `store.ensureSessionTodo(sessionId, '新会话 · 待补充任务')`（fire-and-forget，失败只记日志）：同一个 `sessionId` 只会有一条自动待办（含归档/已完成也算已有），`source` 为 `auto`。
2. `ctx.get('systemPrompt')?.section({ name: 'dsh-todo:first-step-todo', order: 520, interpolate: false, text })`：`text` 按 `AssembleContext.session` 动态生成。主会话有本会话的未归档待办 → 给出 id，要求开工前 `todo update` 成真实任务标题；没有 → 要求先 `todo add` 一条；完成后 `done: true` + `note`。子代理 / 旁路 / 无会话上下文返回空串。`systemPrompt` 是可选服务，缺失时只建待办不注入。
3. 客户端：会话列表条目数增加时 `refresh(false)` 一次，让新自动待办尽快出现在浮窗里。

开关：没有单独开关；卸载插件时 `ctx.on` 监听与 `ctx.effect` 里的 section 都会随插件生命周期撤销。

## Host HTTP API

所有路由挂在 `webServer` 的 `prefix: /dsh-todo` 下（`ctx.inject(['webServer'])` 等可选服务就绪后再注册；`webServer` 不存在时工具仍可用）。

| 方法 | 路径 | 请求体 | 响应 |
| --- | --- | --- | --- |
| `GET` | `/dsh-todo/state` | — | `{ ok, items, ui, warning }` |
| `POST` | `/dsh-todo/todo` | `{ op, ... }` | `{ ok, ... }`，通常带最新 `items` |
| `POST` | `/dsh-todo/ui` | `{ patch? }` 或直接是偏好对象 | `{ ok, ui }` |

`/dsh-todo/todo` 的 `op`：

| `op` | 参数 | 说明 |
| --- | --- | --- |
| `add` | `title`, 可选 `importance` / `urgency` / `due` | 新建一条（用户入口） |
| `toggle` | `id`, `done` | 只改完成状态 |
| `update` | `id`, `patch` | 改 `title` / `importance` / `urgency` / `dueAt` / `done` / `note` / `sessionId` |
| `complete` | `id`, `note` | 标完成并写入完成结果、完成时间 |
| `remove` | `id` | 删除一条 |
| `reorder` | `id`, `before`（可空） | 调整全局顺序 |
| `archive` | `id`, `archived` | 归档 / 恢复 |

约束与围栏：

- 只接受**同源**请求：`Sec-Fetch-Site` 不为 `same-origin` / `none` 时拒绝；有 `Origin` 时其 host 必须等于请求的 `Host`，否则 `403 { ok: false, error: 'forbidden' }`；
- 请求体上限 64 KiB，超过返回 `413`；非法 JSON 返回 `400`；响应带 `cache-control: no-store`；
- 未知 `op` / 不存在的 id 分别返回 `400 bad-op` / `404 not-found`。

## `todo` 工具契约

Host 在 `apply(ctx)` 里调用 `ctx.tools.register(createTool(store))`。工具只有一个，用 `action` 区分操作，以降低模型上下文开销：

| `action` | 必填 | 可选 | 说明 |
| --- | --- | --- | --- |
| `add` | `items[{ title }]` | `importance`, `urgency`, `due` | 一次 1–20 条；`importance` 默认 `high`，`urgency` 默认 `low` |
| `list` | — | `scope`（`open` 默认 / `done` / `all`） | 不含归档项；最多返回 30 条 |
| `update` | `id`, `patch` | `patch`: `title`, `importance`, `urgency`, `due`, `done`, `note` | 至少一个 `patch` 字段 |
| `remove` | `id` | — | 删除一条 |

返回值：`{ action, ok, summary, open, items }`。`items[]` 只包含 `id`、`title`、`level`（`q1`…`q4`）、`due`、`done`；`summary` 是给模型看的紧凑文本，`open` 是当前未完成数。

- 模型发起的 `add` / `update` 会由 `exec.agent.session.id` 自动写入 `sessionId`；后写覆盖前一次；
- `list` 的摘要会给本会话的条目加「（本会话）」后缀；
- 新会话自动生成的占位待办（`source: auto`）由模型在开工前 `update` 成真实任务；
- `due` 接受 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`（按本地时区解释）；空字符串清除截止时间；
- 最长标题 120 字、完成结果 300 字；清单条数上限 800（防御性封顶）；
- 工具直接调用 `TodoStore` 的方法，和页面 HTTP 路由共用同一份内存副本与队列。

## 存储格式

数据目录：`$DSH_HOME/plugins/dsh-todo/`（`DSH_HOME` 为空时是 `~/.dsh/plugins/dsh-todo/`）。

### `todos.json`

```jsonc
{
  "version": 2,
  "items": [{
    "id": "t-mxsmrhcz-3",          // t-<base36 时间>-<序号>，重启不碰撞
    "title": "交付巡检报告",
    "importance": "high",           // high | low
    "urgency": "high",              // high | low
    "dueAt": 1797597600000,         // 毫秒时间戳 | null
    "done": false,
    "note": "巡检报告已交付，甲方确认",
    "sessionId": "session-…",       // 最近处理它的主会话 | null
    "archived": false,
    "archivedAt": null,
    "order": 0,                     // 全手工顺序（新版为全局 order）
    "createdAt": 1797584248627,
    "updatedAt": 1797584748627,
    "completedAt": null,
    "source": "ai"                  // ai | user | auto
  }]
}
```

- 文件 version 2 起，顺序是**全局 `order`**（旧 v1 为象限内序号；载入时按旧展示顺序迁移为 0..n-1 并落盘）；
- `done` 的条目排在所有未完成条目之后，组内仍按手动顺序；
- 单条字段损坏时丢字段回默认，某条彻底无法解析则跳过该条，其余照常。

### `ui.json`

```jsonc
{ "version": 2, "x": 1101, "y": 419, "w": 420, "h": null,
  "scale": 1.15, "mode": "card", "locked": false, "lastQuadrant": "q2" }
```

- `x` / `y` 为上次位置；`w` 夹在 240–640，`h` 为 null（自适应）或 140–4000；`scale` 夹在 0.8–1.6；
- `mode`：`card` / `pill`；`locked` 锁定后不能拖、不能缩放；
- `lastQuadrant` 是底部输入框新建时上次选的象限（默认 `q2`）。

### 写入与恢复

1. 所有读写进入 `TodoStore.queue`，串行执行；前一个任务失败也不阻塞后一个；
2. 待办变更：若距离上次备份 ≥ 60 秒，先把旧的 `todos.json` 复制为 `todos.json.bak`；再写 `todos.json.tmp`，`rename` 覆盖 `todos.json`，最后才替换内存副本；
3. `ui.json` 同样走 `.tmp` → `rename`，但没有备份（偏好可重建）；
4. 读 `todos.json` 失败：原文件改名 `todos.corrupt-<ISO 时间>.json` 保留现场 → 尝试解析 `.bak` → 仍失败才用空清单，并设置 `warning: "recovered"`，浮窗顶部展示黄色提示；
5. 写失败向上抛错：HTTP 返回 500、工具抛错；此时内存仍是旧清单，不丢磁盘上已成功的数据。

## 客户端设计

- 入口：`plugin/client.js` 调用 `window.__ModuleLoader__.load({ id: '@solitude_zy/dsh-todo', factory(require) { ... } })`（客户端入口 id 与包名一致）；React 由 DSH 提供；
- 注入：`inject: ['slots', 'locale']`；`ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-todo.float', order: 30, locale: 'dsh-todo', inject: () => ({ openSession }) }, TodoFloat))`；
- 样式：只用 `--dsw-alias-*` 主题变量（亮/暗自动跟随）；CSS 写在模块里，无外部样式文件；
- 缩放：`Ctrl` + 滚轮改 `ui.scale`，使用 CSS `zoom`（不是 `transform: scale`，避免栅格化发糊）；位置用 `translate3d` 单独平移；
- 动效：`transform` / `opacity` 为主，`@media (prefers-reduced-motion: reduce)` 会关闭动画与过渡；
- 会话跳转：先用 `sessions.retain(id, { source: 'todoJump' })` 预载，`reference.ready` 后调用 `uiWorkspace.openSession(id)` 再 `release()`，避免切到一个没有历史的新会话空壳；用递增序号防止连点竞态；
- 无障碍：按钮带 `aria-label`；颜色面板、完成结果框、会话选择器统一 Esc / 点外取消语义。

## 测试

不需要 `npm install`，Node.js 22+ 即可运行：

```sh
node tests/host-test.mjs           # 48 项：存储、队列、排序、路由、工具、迁移、恢复、围栏、新会话自动待办与提示词段
node tests/client-render-test.mjs  # 27 项：React 替身环境中的渲染路径与交互状态
```

`host-test.mjs` 用临时 `DSH_HOME` 驱动真实的 Host 模块、HTTP handler 与工具；`client-render-test.mjs` 用 hook 顺序兼容的 React 替身运行 `client.js` 的渲染逻辑（不能验证视觉效果，但能覆盖结构、状态与交互分支）。

GitHub Actions（`.github/workflows/ci.yml`）在 `ubuntu-latest` 与 `windows-latest` 上用 Node 22 运行上述两组测试。

## 设计取舍

| 决策 | 原因 |
| --- | --- |
| 单个 `todo` 工具 + `action`，不是四个工具 | 一个 schema（约 180 token）代替四个；`add` 天然支持批量 |
| 统一使用 Host `TodoStore` | 浮窗点击与 AI 写入是「一个操作、两个调用方」，避免两套状态 |
| 只用本地 JSON，不上数据库 | 清单量级是几十条；简单、可读、方便备份；无额外进程与依赖 |
| 页内浮层，不做独立置顶窗 | 避免常驻 Electron 进程带来的内存开销；在 DSH 内随处可见 |
| 无动画库、无框架依赖 | 用 CSS transform/opacity；客户端只 require 宿主的 React |
| 颜色 + 缩进 + 色轨 + 字重的冗余编码 | 色弱、投屏失真时仍能读出层次；不靠单一颜色 |

## 已知限制

- 仅在 DSH 窗口内可见；不提供操作系统级的置顶窗或系统通知；
- 多窗口同时打开时不互相同步（后写覆盖）；
- 没有筛选 / 搜索；无重复任务、提醒、日历集成；
- 会话跳转依赖宿主提供的 `uiWorkspace` / `sessions` 服务，缺失时静默降级为不可跳转；
- 在 DSH 0.3.0-rc.4 / Windows 11 上实测；其他版本可能需调整。
