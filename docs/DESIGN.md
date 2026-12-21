# DSH 待办浮窗插件 · 设计方案与迭代记录

> 本文是 v0.1.0 的设计与迭代记录，保留了开发过程中的决策与反馈；部分早期章节描述的是当时状态，最终行为以 [README](../README.md) 与实现为准。

> 状态：**设计已定稿，按第 9 节决策开发**。所有"已核实"结论都来自本机安装的 DSH 源码（路径见文末）。
>
> **已拍板**：D1 = A'（页内浮层 + 常驻细条，二期再看真桌面窗）｜D3 = 单 JSON 文件 + 自动备份｜
> D4 = 单工具 `todo` + action｜D5 = 克制动效｜D2 = HTTP 路由 + 按需拉取。
> 本期**不做**：真桌面置顶窗、SSE 推送、SQLite、系统提示注入（全部留作二期）。

---

## 1. 一句话结论

做一个**纯网页浮层**插件 `dsh-todo`：宿主侧一个 JSON 文件 + 一个 AI 工具，页面侧一个挂在 `shell.overlay` 的浮窗卡片。
不引入新的进程、不引入构建链、不引入第三方运行时依赖 —— 目标增量开销 **≈2MB 宿主内存 + ≈25KB 页面脚本**，同时把"我很忙"变成一眼能看懂的信息设计。

---

## 2. 需求拆解与验收标准

| # | 你的原话 | 我理解的功能 | 验收标准 |
|---|---|---|---|
| R1 | 桌面显示 + 整体拖动 + 列表拖动 | 浮窗可拖到屏幕任意位置；列表项可在象限间拖动改级别 | 拖完位置被记住，重启仍在原处；拖拽 60fps 不掉帧 |
| R2 | 简洁、低内存（公司电脑性能一般） | 无额外进程、无动画库、无轮询 | 宿主 RSS 增量 < 3MB；页面常驻脚本 < 30KB；空闲 0 定时器 |
| R3 | 数据安全、别只放内存 | 每次修改立刻落盘，原子写，坏文件不覆盖 | 强杀进程后重新打开，数据完好；文件损坏时有 `.bak` |
| R4 | 低内存基础上要有动效、能给领导看、能缩放 | CSS-only 动效 + 0.8~1.6 倍缩放 + "忙碌度"可视化 | 动效只用 transform/opacity，可被"减少动态效果"关闭 |
| R5 | AI 一次创建多项 | 一个批量 `todo` 工具，落同一份数据 | 模型一次调用能写入多条并按象限落位 |

---

## 3. 技术基础（已核实，非推测）

这些是设计的地基，全部在本机 DSH 源码里确认过：

### 3.1 浮层插槽 `shell.overlay` —— 天生就是给浮窗用的

`@deepseek-ai/dsh-client-ui-layout/src/client/index.ts:97-107` 明确写着：

> Frame-wide floating layer, above every column and outside their scroll containers.
> … The layer itself is click-through — **entries opt back into pointer events** — so an occupant never blocks the app underneath.

即：这是根作用域的列表插槽，覆盖整个窗口、盖在所有列之上、**层本身鼠标穿透**，谁注册谁自己开 `pointer-events: auto`。
渲染位置：`AppFrame.tsx:281`、`:328`（`<div className={css.overlayLayer} data-shell-overlay>`）。
同一插槽已有官方占用者：`chat.quota-notice`、`context-menu`、`file-drag.feedback`、`plugin-manager.refresh-toast`、`schedule.delete-toast`、`open-in-app.toast`。**新增条目是并列关系，不替换任何东西。**

### 3.2 "谁在跑" 页面侧就能直接读到，不需要我自己造轮子

`docs/subsystems/slots.md:103-118` 列了框架给**每个作用域**（含 `shell.overlay`）的钩子：

| 钩子 | 我能拿到什么 |
|---|---|
| `useSessionStatus` | 每个会话 `{ running, pendingInteraction, completionUnread }`（`dsh-client-ui-session/src/client/index.ts:59-72`） |
| `useSessions` | 会话列表与元数据（标题、cwd 等） |
| `usePanelInfo` | 当前主面板 |

**这意味着 R4 的"显示正在跑的任务"不需要宿主轮询、不需要 SSE**：页面订阅框架已经推好的状态即可，忙闲变化会自己驱动重渲染。

### 3.3 插件形态与安装

- 一个 bundle = `package.json`（`dsh.bundle.patch` + `dsh.client`）+ `cordis.patch.yml`（`- insert: - id/name/config`）+ 宿主 `index.js` + 浏览器 `client.js`。
- 浏览器侧脚本格式（模板 `templates/decoration/client.js`）：
  ```js
  window.__ModuleLoader__.load({ id: '<包名>', factory(require) {
    const React = require('react')
    return { inject: ['slots'], apply(ctx) { ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'todo.overlay' }, Card)) } }
  }})
  ```
  —— **不需要打包器**，手写一个 ESM/IIFE 脚本即可。
- 安装：`plugin_manager install_bundle`（绝对目录）→ 在 **插件** 页确认 → 新会话生效。

### 3.4 宿主侧四件套（都有现成范式）

| 能力 | 用法 | 参考实现 |
|---|---|---|
| 注册 AI 工具 | `ctx.tools.register(defineTool({...}))`，`inject: ['tools']` | `@deepseek-ai/dsh-tool-todo/src/index.ts` |
| 注册 HTTP 路由 | `ctx.webServer.register({ kind: 'prefix', path, handler })`，返回 disposer | `dsh-pet/src/host/plugin/http-route.ts:72` |
| 落盘目录 | `~/.dsh`（`$DSH_HOME` 可覆盖），`dshHomePath(...)` | `@deepseek-ai/dsh-home-paths/src/index.ts:160` |
| 生命周期 | 所有注册走 `ctx.effect()`，卸载自动摘除 | `references/practices.md` |

### 3.5 为什么**不能**用 localStorage 存业务数据

`@deepseek-ai/dsh-host-webserver/src/index.ts:108`：`Listen port; zero requests an OS-assigned port.`
本次会话的页面是 `http://127.0.0.1:38916` —— 端口由系统分配，**下次启动很可能是新端口 = 新 origin = localStorage 清空**。
所以"存在浏览器里"直接违反 R3。业务数据必须落在宿主磁盘上。

### 3.6 视觉只能用主题 token

可用别名 token（`dsh-client-ui-theme/src/client/index.ts:153-168`）：
`--dsw-alias-bg-base / bg-layer-1 / bg-layer-2 / bg-overlay / border-l1 / border-l2 / brand-primary / label-primary / label-secondary / state-error-primary / state-warn-primary / state-success-primary / state-idle-primary / specific-sidebar-fill`。
规则：容器与控件**只用 token**（亮/暗自动跟随），字面色只允许出现在插画里。这样主题升级不会把我的浮窗变成白底黑字。

---

## 4. 架构

### 4.1 建议形态（默认方案 A'）

```
┌─ DSH 窗口 ────────────────────────────────────────────┐
│  侧栏  │            对话区               │  右栏      │
│        │                                 │            │
│        │   ┌── 浮窗（shell.overlay 里的一个 entry）──┐ │
│        │   │ [拖这里]  TODO   12 件 · 3 在跑  −  ⤢ │ │
│        │   │ ▍P0 交付巡检报告            今日 ×      │ │
│        │   │ ▍P1 写周报                  明天 ×      │ │
│        │   └───────────────────────────────────────┘ │
└───────────────────────────────────────────────────────┘
        ▲ 折叠后只剩窗口右上角一条细条（常驻细条）
```

两种状态，同一份组件：

- **展开态**：卡片，可拖、可缩放、可勾选。
- **常驻细条**：贴在窗口边缘的 12px 高细条 / 小药丸，只显示"件数 + 在跑数 + 四色密度段"。这是**给领导看的那一面**——不需要他读字，扫一眼就知道满不满。

### 4.2 数据流（单向、无轮询）

```
             ┌──────────────────────────────┐
  AI 工具 ───▶│  Host: TodoStore（内存副本   │───▶ ~/.dsh/plugins/dsh-todo/todos.json
  (ctx.tools) │  + 串行队列 + 原子写）        │      （tmp → rename，坏文件留 .bak）
             └──────────────┬───────────────┘
                            │ HTTP GET/POST /dsh-todo/...
                            ▼
             ┌──────────────────────────────┐
  用户点击 ──▶│  Client: 浮窗组件             │◀── useSessionStatus（框架直推，零成本）
             └──────────────────────────────┘
```

- **读**：挂载时拉一次；窗口重新可见/聚焦时再拉一次；写操作成功后用响应体更新（不做二次读）。
- **写**：乐观更新 → POST → 失败则回滚 + 卡片顶部一条红字提示（不弹窗）。
- 不轮询。没有 WebSocket / SSE（多开窗口才需要，见 D5）。

### 4.3 三种"桌面显示"的对比（D1 决策依据）

| 方案 | 内存增量 | 领导能不能看到 | 工程量 | 结论 |
|---|---|---|---|---|
| **A 页内浮层**（仅卡片） | ~0（同进程） | 切到 DSH 才看到 | 小 | 可用但不够 |
| **A' 浮层 + 常驻细条**（推荐） | ~0 | 在 DSH 里任何面板/任何会话都在 | 小+ | ✅ 默认 |
| B 真·桌面置顶窗 | **+100~200MB**（独立 Electron 进程，首次还要下 ~100MB 运行时） | 任何程序之上 | 大（要写 helper 主进程、托盘、置顶看门狗） | ❌ 与 R2 冲突，可做二期 |

> 说明：B 是 dsh-pet 桌面模式的路子，能真正做到"永远在屏幕上"。代价是一个常驻 Electron 进程，公司电脑吃不消。**二选一或先 A' 后 B。**

---

## 5. 数据模型与持久化（R3）

两个文件，职责分开，避免"拖一下窗口就重写一遍待办列表"：

```
~/.dsh/plugins/dsh-todo/
  todos.json      # 业务数据，只在增删改完成时写
  todos.json.bak  # 最近一次成功写入的上一版（损坏时兜底）
  ui.json         # 位置/缩放/折叠/锁定，拖动结束 debounce 300ms 写
```

```ts
interface TodoItem {
  id: string                    // "t-<base36 时间>-<seq>"，重启不撞
  title: string                 // 1~120 字
  importance: 'high' | 'low'    // 重要 / 不重要
  urgency: 'high' | 'low'       // 紧急 / 不紧急
  done: boolean
  archived: boolean             // 归档 = 从列表隐藏，不删数据
  order: number | null          // 同象限内的手动顺序（拖动结果）
  dueAt: number | null          // 毫秒时间戳，可空
  createdAt: number             // 列表右侧展示「创建 HH:mm」
  updatedAt: number
  completedAt: number | null
  archivedAt: number | null
  source: 'user' | 'ai'         // 谁建的，便于把 AI 灌的和对自己的区分开
}

interface TodoFile { version: 1; items: TodoItem[] }
interface UiFile   { version: 1; x: number; y: number; scale: number
                     collapsed: boolean; barMode: boolean; locked: boolean
                     lastQuadrant: 'q1' | 'q2' | 'q3' | 'q4' }
```

写盘纪律（照抄 dsh-pet 已验证的做法，并补两点）：

1. **串行队列**：所有读改写排队，不会交错。
2. **原子写**：写 `todos.json.tmp` → `rename` 覆盖；进程被强杀也不会留半个 JSON。
3. **缓存只是磁盘副本**：落盘成功后才替换内存缓存，读不到写了一半的状态。
4. **坏文件不静默覆盖**（比 dsh-pet 更保守）：解析失败 → 改名 `todos.corrupt-<时间>.json` 保留现场 → 从 `.bak` 恢复 → 都失败才用空列表，并在浮窗里显示一条黄色提示。

**语义**：一份全局待办，跨会话共享（不是你某个会话的计划清单——那是内置 `todo_write` 的领域，两者不重叠、不互改）。

### 5.1 归档（不是删除）

- 归档 = `archived: true` + `archivedAt`，数据留在同一个 `todos.json` 里，随时 `restore`。
- 头部 🗄 图标切"待办 / 归档"两态；归档视图里每条只有「恢复」和「×（真删）」，没有勾选、没有改色、不能拖。
- 归档项不计入头部计数、不进密度条、**不进 AI 的 `todo list`**——它是用户收起来的东西，不该被模型再报一遍。
- 不做"归档后自动清理"：删不删由用户决定。

### 5.2 为什么这版不做筛选器

考虑过三种筛选：按象限（只看红）、按状态（只看未完成）、按时间（今天到期）。判断是**暂时都不做**：

1. 条目量级：现在 3~10 条，四象限排序已经把"该先做什么"表达完了，筛完剩下的反而更难看。
2. 成本不对称：一个筛选器要加一组按钮 + 一个持久化状态 + 空结果态，而它解决的是"条目多到看不完"——那正是归档该出场的时候。
3. 真到 100+ 条时，用户要的不是筛选而是**搜索**（按标题找），那是另一个决定。

所以本期用「完成（划线沉底）+ 归档（隐藏）+ 四象限排序」三件套覆盖"列表太长"，等实际条目量上来再谈筛选。

---

## 6. AI 接口（R5）

宿主注册一个模型可调用的工具，和浮窗按钮**共用同一份宿主方法**（`references/user-actions.md` 的"一个操作、两个调用方"）。

### 推荐：单工具 + action（省 context，一次可提交多项）

```ts
ctx.tools.register(defineTool({
  name: 'todo',
  description: '管理用户的全局待办清单（浮窗里显示的那份）。add 可一次提交多项；'
             + '列表按重要/紧急四象限排序，important+urgent 排最前。',
  parameters: {
    action: { type: 'string', required: true, enum: ['add', 'list', 'update', 'remove'] },
    items:  { type: 'array', description: 'action=add 时必填，一次 1~20 项',
              items: { type: 'object', additionalProperties: false, properties: {
                title:      { type: 'string', required: true, description: '一句话，祈使句，≤120 字' },
                importance: { type: 'string', enum: ['high','low'], description: '重要吗，默认 high' },
                urgency:    { type: 'string', enum: ['high','low'], description: '紧急吗，默认 low' },
                dueAt:      { type: 'string', description: '可选，YYYY-MM-DD 或 YYYY-MM-DD HH:mm' },
              } } },
    id:    { type: 'string', description: 'action=update/remove 时单个 id' },
    patch: { type: 'object', description: 'action=update 时的字段：title/importance/urgency/dueAt/done' },
    scope: { type: 'string', enum: ['open','done','all'], description: 'action=list 时范围，默认 open' },
  },
  output: { schema: {...}, render: (_a, v) => [{ type: 'text', text: `待办 ${v.open} 项未完成，${v.running} 项进行中。` }] },
  execute(args) { /* 校验 → store 方法 → 返回快照 */ },
}))
```

选它的理由：1 个 schema 进 context（约 180 token）而不是 4 个（约 500+）；`add` 天生支持批量，正好对上"AI 一次给我一堆事"。
`update` 一次只改一条是可接受的（改单条的场景少），如果你要批量改我再加 `ids`。

### 另外可选

- **B 四个独立工具** `todo_add / todo_list / todo_update / todo_remove`：模型更不容易用错参数，但 context 成本 ×3。
- **C 复用内置 `todo_write`**：❌ 不行。它是**整表替换 + 会话内计划**（`dsh-tool-todo/src/index.ts:137` "The COMPLETE task list, replacing any previous list"），用来存长期待办会被下一次调用整表清掉。

### 上下文注入（可选，二期）

用 `ctx.systemPrompt.section()` 在系统提示里塞一行"当前有 N 项未完成待办"，让模型主动提醒你。
默认**关闭**：每次请求都多一段 prompt，且你会看到 token 计费上涨。开关放 `Config`。

---

## 7. 界面设计

### 7.1 结构（展开态，宽 300px / 高最多 60vh）

```
┌────────────────────────────────────────┐
│⠿ 待办       12 件 · 3 正在跑  🗄 🔒 ▾│  ← 头部：标题 / 计数 / 归档开关 / 锁定 / 收起
│  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬   ← 忙碌密度条（4 色分段，宽度=占比）
├────────────────────────────────────────┤
│▌ ●● 交付巡检报告  创建 16:03 今天 18:00 ● ×│  ← Q1：红左轨(3px)+粗体+最外层
│▌ ●● 回复安监邮件  创建 09:12     明天 ● ×│  ← Q2：绿左轨+缩进 5px
│▌ ○○ 整理素材     创建 09:40     周五 ● ×│  ← Q3：琥珀左轨+缩进 10px
│▌ ○○ 看那篇论文   创建 12-11 15:20    ● ×│  ← Q4：灰左轨+缩进 14px+弱化
├────────────────────────────────────────┤
│ ◉ 巡检报告分析                         │  ← 正在跑的会话（最多 4 行）
│ ● 周报整理                             │  ← 跑完未确认的会话
│ +3 个会话                              │  ← 超出 4 条的部分，点一下展开
├────────────────────────────────────────┤
│ ＋ 添加待办              ● ● ● ●   ↵ │  ← 添加行：带底色的输入框 + 象限点 + 提交
└──────────────────────────────────────◢┘  ← 右下角斜线握把：拖动改宽高
```

### 7.2 层级与颜色（R1 "用层级表示紧急/重要"）

四象限用 **三条冗余编码**，不靠单一颜色（色盲/投屏失真也能读）：

| 象限 | 颜色（token） | 左轨 | 缩进 | 字重 | 排序 |
|---|---|---|---|---|---|
| Q1 紧急·重要 | `state-error-primary` 红 | 3px | 0 | 600 | 1 |
| Q2 重要·不紧急 | `state-success-primary` 绿 | 2px | 5px | 400 | 2 |
| Q3 紧急·不重要 | `state-warn-primary` 琥珀 | 2px | 10px | 400 | 3 |
| Q4 不紧急·不重要 | `state-idle-primary` 灰 | 2px | 14px | 400 + 72% 不透明 | 4 |

> 配色演进：Q2 先用过 `brand-primary`，但在这台机器的主题里它渲染成近黑色，四象限里最健康的一格反而读成"没有状态"，于是换成绿色（该主动做的正事）；"已完成"因此改为中性深色勾，绿色不再兼职两种含义。

**改颜色的入口**：条目右侧一个彩色圆点（显示当前象限），点一下展开四个色块选一个（展开 180ms：`max-height` + `opacity` + `margin-top`）。展开后这个圆点变成 **×（取消）**；点别处、按 Esc、或再点 × 都收起——**默认就是取消，不会误改**。改颜色只改重要/紧急，**不改顺序**。

版面：条目之间留 2px，条目内上下 padding 6px，展开时再加 6px 间距 + 3px 内边距，避免四个色块挤在行里。

**拖动 = 只改顺序**：按住条目主体拖 6px 后出现一条插入线，松手把这条插到那个位置；跨象限拖拽不生效（象限由颜色决定）。数据侧是每条的 `order` 字段，宿主在 `reorder` 时对同象限整组重排 0..n-1，避免浮点间隙越用越碎。

### 7.3 尺寸与字号（R4）

两条互相独立的入口，对应两种不同的"看更多"需求：

| 入口 | 改变什么 | 范围 | 为什么 |
|---|---|---|---|
| **右下角斜线握把拖拽** | 卡片**宽 / 高**（`ui.w` / `ui.h`） | 宽 240~640，高 140~视口 | 会话标题、待办正文大多是被宽度截断的；变宽比整卡放大更有用 |
| **`Ctrl + 滚轮`** | 整卡**字号缩放**（`ui.scale`，CSS `zoom`） | 0.8~1.6，0.05 一档 | 需要"整体看着更大一点"时用；`zoom` 是布局级缩放，文字不会糊 |

- 位置与缩放分开：外层 `.dst-root` 只用 `translate3d` 平移，内层 `.dst-card` 承担 `zoom`，两者互不干扰。
- 高度未设（`ui.h === null`）时是自适应，只受 `62% / scale` 的 `max-height` 约束；一旦拖过纵向握把就锁定为该像素高度。
- 放大后视觉高度不涨：`max-height` 按缩放补偿，再由 `clampToFrame` 夹回可视区。
- 宽、高、字号都写 `ui.json`，重启保持。

第一次实现踩过的坑：用 `transform: scale()` 做缩放时整卡被提升为合成层、按 1.0 栅格化后拉伸，**文字发糊**；现在缩放只走 `zoom`，宽高只走布局尺寸，两条路都不经过 bitmap 拉伸。

### 7.4 动效（R4，全部 CSS，无 JS 动画循环）

| 动效 | 实现 | 成本 | 目的 |
|---|---|---|---|
| 运行呼吸点 | 1 个 6px 圆点 `opacity .35↔1`，1.8s | 合成层，≈0 | "它在干活" |
| 按钮按下 | `:active { transform: scale(.9) }` 120ms | 合成层 | 点下去有反馈，不僵硬 |
| 勾选完成 | 圆圈 `scale(.75→1.12→1)` + 变绿 | 合成层 | 完成有"啪"的一下 |
| 新条目进入 | `translateY(3px)+opacity` 160ms | 一次 | 知道加进去了 |
| 悬停/选中 | `background-color` / `border-color` 120~140ms 过渡 | 一次着色 | 鼠标移动不跳变 |
| 提示条出现 | `opacity` 160~180ms | 一次 | 错误/告警不突兀 |
| 拖拽 | 无过渡 | — | 跟手 |

- 全部走 `transform`/`opacity`/`color`，不碰 `width/height/margin`；同时动画元素 ≤ 3 个。
- `@media (prefers-reduced-motion: reduce)` 把所有动画和过渡都关掉。
- **没有** `requestAnimationFrame` 常驻循环；唯一定时器是展开状态下的 60s 走格（刷新"已逾期"），收起立即 `clearInterval`。

### 7.5 常驻药丸（R4 "给领导看"）

折叠态不是消失，而是缩成一颗药丸：

```
▮█▓▒ 12 件 · ◉3 ›
 ↑密度段  ↑未完成数 ↑在跑数 ↑可展开
```

- 位置沿用卡片的 x/y（不自动吸边——吸边会让"收起再展开"时卡片跳位，比飘在内容上更烦）；想贴边就把它拖过去。
- 只有 4 段彩色 + 两个数字 + 一个展开箭头，字号 11px，不抢视线但"满"看得见。
- 拖动能继续用；点一下展开；键盘 Tab 聚焦 + Enter/Space 也能展开。

### 7.6 交互清单（与实现一致）

已实现：

- 点勾选框 → 完成（再点撤销）；悬停显示 `×`，点第一下变「删除？」确认态，第二下才真删（2.6s 超时自动取消）。
- 底部输入框回车或点 `↵` → 新建；四个色点选象限（默认「重要不紧急」）。保存失败时**草稿不清空**，并给出"没保存成功"提示。
- **列表拖动**：按住条目主体拖 6px → 列表换成四个投放区 → 松手落到哪个区就改成哪个象限。
- 头部任意空白处拖动 → 整张卡片移动；`pointermove` 里只写 `style.transform`，不走 React state。
- **右下角斜线握把**按住拖动连续缩放；`Ctrl + 滚轮` 备用；`▾` 收成药丸；锁图标切换防误拖（锁定后握把隐藏）。
- 药丸态：点一下展开；拖动同样生效（点与拖靠 3px 阈值区分）。
- 键盘：按钮可 Tab 聚焦 + Enter 触发；药丸可 Tab 聚焦 + Enter/Space 展开。

本期未做（已记录在 13.3）：双击行内改标题、右键菜单、Esc 收起、方向键在列表内移动焦点。

---

## 8. 性能与安全

### 8.1 预算（可测）

| 项 | 目标 | 实测 / 测法 |
|---|---|---|
| 宿主内存增量 | < 3MB | 无新增进程、无轮询；JSON 常驻内存为清单副本（< 100KB 量级） |
| 页面脚本 | < 100KB 未压缩 | **99.0KB（gzip 24.0KB）**，一次性加载 |
| 宿主脚本 | — | 39.6KB（gzip 12.1KB） |
| 空闲定时器 | 0（展开时有 1 个 60s 走格） | 代码审查：只有 `setInterval` 那一处，收起即清 |
| 请求次数 | 挂载 1 次 + 每次操作 1 次 | 无轮询：焦点/可见性变化与新会话跑完时才对账 |
| 拖拽帧率 | ≥ 55fps | 只写 `style.transform`，单合成层；待真机 DevTools 确认 |

### 8.2 安全

- **不新增网络出口**：不加 `dsh.client.external`，不引 CDN，不读外部 URL。
- **本地路由围栏**：`/dsh-todo/*` 前缀路由只接受 `Sec-Fetch-Site: same-origin`，拒绝带外部 `Origin` 的请求（防其他网页 CSRF 改你的待办）。
- **只写自己的目录**：`~/.dsh/plugins/dsh-todo/`，不碰 profile、不碰 `cordis.patch.yml`（配置改动用 `configEditor`，见 `references/configuration.md`）。
- **不写会话日志**：不 append 自定义事件类型（会破坏 session 重开），待办是插件私有数据。
- **XSS**：标题纯文本渲染，不用 `dangerouslySetInnerHTML`；长度硬上限 120 字。

---

## 9. 决策结果（已拍板）

| # | 决策 | 结果 | 备注 |
|---|---|---|---|
| **D1** | 显示形态 | **A' 页内浮层 + 常驻细条**；B 真桌面窗留二期 | 本期零额外进程 |
| **D2** | 数据通道 | **HTTP 前缀路由 + 按需拉取** | 无轮询、无长连接 |
| **D3** | 存储 | **单 JSON 文件 + 自动备份 + 原子写** | `~/.dsh/plugins/dsh-todo/` |
| **D4** | AI 工具 | **单工具 `todo` + action** | add 支持批量 |
| **D5** | 动效 | **克制**：同时动画元素 ≤ 3 | 尊重 `prefers-reduced-motion` |
| **D6** | 真桌面窗 | **二期再评估** | 前置条件：A' 用满一个月仍觉得不够 |

另有两条默认值（已按此实现）：
- 包名 `dsh-todo`，中文名「待办浮窗」，英文「Todo float」。
- 不注册全局快捷键，只做卡片内交互。

---

## 10. 里程碑（已完成 M0–M5）

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 | 骨架：package/patch/locale/icon + `shell.overlay` 里一张卡片 | ✅ 插件页有条目，浮窗已上线 |
| M1 | 拖动 + 位置持久化 + 缩放 + 折叠药丸 + 锁定 | ✅ `ui.json` 已见页面的写入 |
| M2 | 宿主 TodoStore + 路由 + 浮窗增删改勾 | ✅ `host-test.mjs` 16/16 |
| M3 | AI 工具 `todo`（add/list/update/remove，add 批量） | ✅ schema 已推入本会话 |
| M4 | 运行态（`useSessionStatus`）+ 密度条 + 动效 | ✅ 已实现（运行态条数待真机确认） |
| M5 | 图标、README、UX 复核、安装验收 | ✅ 安装 `applied`；UX 复核对源码做，真机观感待你确认 |

每阶段用**已连接的页面**验收，不做 mock HTML 预览（`references/verification.md` 明确禁止）。

---

## 11. 风险与未验证项

| 风险 | 说明 | 处置 |
|---|---|---|
| ✅ 已排除：前缀路由可达性 | `GET /dsh-todo/state` 在页面同源端口返回 200 | 已实测 |
| ⚠️ 未确认：`useSessionStatus` 在 `shell.overlay` 是否可用 | 文档写 "every scope"，未在本机看到运行态条 | 取不到就自动降级为 0（不显示），不会报错；真机看一眼即可确认 |
| 视觉观感未经截图确认 | 无浏览器控制权 | 需要你扫一眼：亮/暗主题、字号、间距 |
| 多窗口/多标签页同时开 | 两份 UI，后写覆盖先写 | 无版本号，靠下次对账拉齐（可接受） |
| 浮窗挡内容 | 用户可能嫌碍事 | 可收起成药丸、可锁定、可缩放、可拖到角落 |
| 缩放到 1.6 倍在 1080p 小屏可能占太多 | 缩放后按可视区夹回，不会跑出屏幕，但会盖住对话区 | 建议日常 1.0~1.25 |

---

## 12. 参考源码索引（核实依据）

```
<install>/node_modules/@deepseek-ai/
  dsh-client-ui-layout/src/client/index.ts:97-107        shell.overlay 定义（click-through）
  dsh-client-ui-layout/src/client/AppFrame.tsx:281,328   overlay 渲染
  dsh-client-ui-session/src/client/index.ts:59-72        SessionStatus
  dsh/docs/subsystems/slots.md:103-118                   每作用域可用钩子
  dsh-client-ui-theme/src/client/index.ts:153-168        --dsw-alias-* token 清单
  dsh-tool-todo/src/index.ts                             工具注册范式 + 为何不复用
  dsh-host-webserver/src/index.ts:52:108                 路由 API / port 0
  dsh-home-paths/src/index.ts:160                        ~/.dsh 解析
  dsh-agent-preset/skills/dsh-doc/templates/decoration/  插件骨架模板
~/.dsh/profiles/desktop/node_modules/dsh-pet/
  src/host/todo/store.ts                                 原子写 + 串行队列范式
  src/host/routes/todos.ts                               路由校验范式
  src/host/plugin/http-route.ts:72                       webServer.register 用法
  src/host/work-status.ts                               会话事件聚合（备选方案）
```

---

## 13. 实施记录（v1.1）

### 13.1 已交付

插件位于 `plugin/`（`install_bundle` 以软链方式装进 profile，改文件即改插件）：

```
plugin/
  package.json        dsh.bundle.patch + dsh.client（platform: web, immediately）
  cordis.patch.yml    insert 一行 id/name = dsh-todo
  index.js            宿主：TodoStore + /dsh-todo 路由 + todo 工具（零 @deepseek-ai 依赖）
  client.js           浏览器：shell.overlay 里的浮窗（手写，无打包器，只 require('react')）
  locale/{zh,en}.json meta.title/description + UI 词条
  icon.svg            36×36 三行色点清单图标
  README.md           插件页详情（meta.detail 未配置，回落到 README）
```

### 13.2 已验证

| 项 | 结论 | 证据 |
|---|---|---|
| 宿主装配 | ✅ | `plugin_manager install_bundle` → `application: applied`，`warnings: []` |
| `todo` 工具注册 | ✅ | 安装后 DSH 直接推送了 `todo` 的工具 schema（本会话可见） |
| HTTP 路由 | ✅ | `GET /dsh-todo/state` → 200 `{ok:true,items:[]}` |
| 写入 / 排序 / 落盘 | ✅ | POST 三条后 `todos.json` 字段与 q1→q2→q4 顺序正确 |
| 备份 | ✅ | `todos.json.bak` 自动生成 |
| 跨站围栏 | ✅ | 带外部 `Origin` 的请求 → 403 |
| 坏文件恢复 | ✅ | 现场改名为 `todos.corrupt-*.json`，从 `.bak` 恢复并置 `warning` |
| 页面半侧上线 | ✅ | `ui.json` 被页面写入（`{x:1101,y:419,scale:1,mode:"card"}`），说明 client bundle 已加载并完成首次定位 |
| 渲染不炸 | ✅ | `_tools/client-render-test.mjs` 7/7（卡片/药丸/空态/拖动投放区/错误态/锁定态/加载态） |
| 宿主逻辑 | ✅ | `_tools/host-test.mjs` 16/16（增删改查、象限排序、权限围栏、坏文件恢复、缺服务降级） |

### 13.3 未验证 / 已知缺口

- **视觉未经浏览器截图确认**：本会话没有浏览器控制权，配色、间距、动效的实际观感需要你眼睛过一遍。
- 首次安装后若没看到浮窗，**刷新一次页面**（Ctrl+R）即可；之后随 DSH 启动自动加载。
- 未做行内改标题（要改走 AI 或删了重加）。
- 多开窗口不同步（后写覆盖，下次对账拉齐）。
- `meta.detail` 未配置，插件页详情回落到 README（无预览图）。

### 13.4 UX 复核结论与已修项

复核方式：一个只读的 UX 评审 subagent 通读 `client.js` / `index.js` / 本设计文档后给出结论；它看不到渲染结果，只做源码级判定，因此结论分「确定缺陷」与「需真机确认」两档。

**已修（按影响排序）**

| # | 问题 | 修法 |
|---|---|---|
| 1 | 卡片长高后**伸出窗口下沿**，添加行点不到（定位只在 ready/scale/mode 变化时算一次） | 挂 `ResizeObserver`，尺寸变化就重新夹回可视区；只夹取、不写盘（用户没拖过，就不该产生位置变更） |
| 2 | 删除按钮 `opacity:0` 仍然可点，且无确认、无误删兜底 | hover 隐藏时同时 `pointer-events:none`；触屏（`hover:none`）常显；点第一下变「删除？」确认态，2.6s 后自动取消；`aria-label` 带上条目名 |
| 3 | 「输完就没了」：先清草稿再 POST、失败文案却说会自动重试；输入框 `disabled` 抢焦点；没有可见提交键 | 成功才清草稿；输入框不再禁用（只降透明度）；加 `↵` 提交键；空态补一句「四个色点 = 重要 / 紧急」；失败文案拆成 `loadFailed` / `saveFailed` |
| 4 | 头部 `−`（缩小）与 `▾`（收起）都是"变小"语义，容易点错 | 两个缩放按钮合并成一个**显示当前百分比的按钮**，点一下换一档；`Ctrl+滚轮` 保留 |
| 5 | 语义色读成"告警面板"：Q2「重要不紧急」用了告警琥珀 | Q2 换 `brand-primary` 蓝，Q3 换琥珀；顶部那条 2px 品牌色流光删除（语义像加载中，且干活时几乎常亮） |
| 6 | 命中区偏小（9px 色点 / 14px 勾选），9px 点错会静默落到相邻象限 | 用伪元素把热区扩到约 24px（不改视觉），色点间距 5→7px；勾选框 `title/aria-label` 随状态变（完成 ↔ 撤销完成） |
| 7 | 时序兜底：`fetch` 无超时（服务挂住时浮窗永远隐形）、写操作无序列号、服务端 `ui` 覆盖本地会把位置拉回 | 8s 超时；写操作加在途序号（旧响应丢弃）；`ui` 只由本窗口写入，写操作只接受服务端清单 |

**未采纳（并同步改了文档）**

- 药丸自动吸边：会让「收起 → 展开」时卡片跳位，比飘在内容上更烦。改为沿用卡片位置，想贴边自己拖。
- hover 300ms 自动展开：误触率高。改为点击展开。

**仍需真机确认**：亮/暗主题下的实际对比度、字号可读性、命中手感、药丸"一眼够不够满"。

### 13.5 第二轮验收反馈与修改（用户实测后）

| # | 用户反馈 | 原因 | 改法 |
|---|---|---|---|
| 1 | 百分比按钮点一下先变大又跳回 80%，交互很怪 | 单按钮"循环换档"在 160% 之后回到 80%，不是用户预期 | 删掉该按钮，改成**右下角斜线握把拖动缩放**（连续、方向直观），`Ctrl+滚轮` 保留 |
| 2 | 缩放后字变模糊 | `transform: translate3d(...) scale(...)` 把卡片提升为合成层，按 1.0 栅格化后拉伸 | 缩放改用 CSS **`zoom`**（布局级、按最终尺寸栅格化）；位置仍用 `translate3d` 纯平移，两者分开 |
| 3 | 添加待办输入框不够显眼 | 透明底、只有占位符 | 输入框包进带底色 + 边框的 `.dst-field`，聚焦时边框变品牌色；加 `＋` 前缀和 `↵` 提交键 |
| 4 | 想看到"正在跑"和"跑完未确认"的会话标题 | 原来只显示一个计数 | 读 `useSessionStatus` + `useSessions`，把 `running` 与 `completionUnread` 的会话**标题**列出来（最多 4 行，在跑的排前面），一起回答"我刚干了啥" |
| 5 | 按钮和文字都很僵硬，点击没反馈 | 只有 hover 背景，没有按下态 | 加 `:active` 缩放、勾选弹跳、悬停/聚焦过渡、提示条淡入；全部走 `prefers-reduced-motion` 可关 |

### 13.6 第三轮验收反馈与修改

| # | 用户反馈 | 原因 | 改法 |
|---|---|---|---|
| 1 | 想要"不固定长宽"，方便看全正在跑的任务名 | 之前只有整卡 `zoom`，宽度恒为 300px，长标题必然被 `text-overflow` 截断 | 握把改为**拖宽/拖高**（`ui.w` 240~640 / `ui.h` 140~视口）；`zoom` 退居 `Ctrl+滚轮`，专门管字号 |
| 2 | 图里的 `+4` 是什么意思 | 只显示了个数字，没有任何说明 | 改成 `+N 个会话`，并做成**可点展开/收起**的按钮；`aria-expanded` 同步 |
| 3 | 按 Ctrl+R 没反应 | **桌面版根本没有绑这个快捷键**（`lib/main.js` 里既无 `CmdOrCtrl+R` 也无 `forceReload`） | 文档改成"关掉窗口重开"；并说明平时改插件文件由客户端自己热替换，不用手动刷 |
| 4 | （顺带发现）会话列表里混着子代理 | 会话状态里同时有父会话和 subagent 子会话 | 保留子会话（它也是"我干了啥"的一部分），但用缩进 + 降低不透明度标记为子行 |
| 5 | （顺带修复）连续缩放会被打回 1.0 | 宿主 `normalizeUi` 用枚举档位校验 scale，0.05 步长的值不在表里就被重置 | 改成范围夹取（0.8~1.6，保留两位小数）；宽高同样走范围夹取 |

> ⚠️ 本轮改到了**宿主半侧**（`normalizeUi` 新增 w/h），必须**关掉 DSH 窗口重开**才会生效；只改客户端时不需要，页面会自己热替换。

### 13.7 第四轮验收反馈与修改

用户澄清需求后重做了两处交互语义：

| # | 反馈 | 原实现 | 改法 |
|---|---|---|---|
| 1 | 「拖动是想改层级（顺序），不是改颜色」 | 拖动后列表换成四个投放区，落哪个改哪个象限——**拖动同时改了重要性，且拖动时看不到自己的列表** | 拖动改为纯排序：列表保持可见，出一条插入线，松手落位；宿主新增 `order` 字段与 `reorder` 操作（同象限整组重编号） |
| 2 | 「重要性要有单独入口，右侧加个按钮，点一下弹出颜色」 | 只有"添加时"能用四个色点选象限，已有条目无法改 | 每条右侧加彩色圆点按钮 → 点开弹出四个色块（`max-height` + opacity 160ms）→ 选一个即改象限 |
| 3 | 「右下角的黑色没有代表性」 | Q2 用 `brand-primary`，该主题下是近黑色 | Q2 改 `state-success-primary` 绿；「已完成」的勾改成中性深色，避免绿色一色两用 |

> ⚠️ 本轮同样动了宿主（`order` 字段、`reorder` 路由、`normalizeUi` 的 w/h），需要**关掉 DSH 窗口重开**。

### 13.8 第五轮：颜色面板的可收起性与间距

| # | 反馈 | 改法 |
|---|---|---|
| 1 | 四个颜色挤在一起，上下空间不够 | 条目上下 padding 4→6px、`.dst-row` 最小高 21→22px、相邻条目加 2px 间距；展开态 `max-height` 24→34px、`margin-top` 4→6px、`padding-bottom` 3px、色块间距 10→12px |
| 2 | 不知道怎么关掉弹出的颜色框 | 展开后右侧圆点变成 **×（取消）**；另加"点别处 / Esc 自动收起"，语义默认是**取消**（不选就不改） |

实现要点：颜色面板与取消按钮都带 `data-color-ui` 栅栏，`document` 上用**捕获阶段** `pointerdown` 判断点击是否落在栅栏外——这样点面板内部的按钮不会被误判为"点别处"。

> ✅ 本轮之后不再需要手动重启：用 `plugin_manager set_plugin` 对 `include:dsh-todo` 做一次 disable→enable，就能让宿主半侧加载新代码（实测：`reorder` 从 400 变 404、`ui` 回显 `w/h`）。客户端仍然靠页面热替换。

### 13.9 第六轮：会话区只要主 agent

| # | 反馈 | 改法 |
|---|---|---|
| 1 | 「子代理怎么也加进来了，不需要子代理，只需要主 agent」 | 会话区过滤掉 `origin === 'subagent'` 的行（13.7 里"保留 + 缩进"的方案作废），子代理干的活由所属主会话代表；`+N 个会话` 与头部计数同源，一并跟着变小 |

顺带记录一个数据迁移坑：老版建出来的条目没有 `order` 字段，而新版新增条目会带数字 `order`，排序时数字恒小于空值——新条会插到老条前面。现在载入时按象限组补齐序号并落盘（实测已给现有 3 条补好），载入后统一再排一次序，磁盘顺序不再影响展示顺序。

### 13.10 第七轮：创建时间 + 归档

| # | 需求 | 实现 |
|---|---|---|
| 1 | 每条右侧显示创建时间，精确到分钟 | 行内新增 `.dst-created`：今天 `创建 16:03`、更早 `创建 12-11 15:20`，10px 弱化、`tabular-nums`，悬停显示完整时间戳 |
| 2 | 归档（隐藏不删除）+ 上方查看按钮 | 数据加 `archived` / `archivedAt`；头部 🗄 图标切换「待办 / 归档」；归档视图每条只剩「恢复」和「×（真删）」，没有勾选/改色/拖动，也没有添加行；归档项不计入头部计数与密度条，也不在 AI 的 `list` 里 |
| 3 | 要不要做筛选 | **不做**，理由写在 [5.2](#52-为什么这版不做筛选器)：条几十条以内靠"完成沉底 + 归档 + 四象限排序"，真到上百条该做的是搜索不是筛选 |

实测（真实 HTTP 探针）：新增 → 归档（`archived=true`、`archivedAt` 有值）→ 确认从列表和工具视图中消失 → 恢复 → 删除，前后条目数一致，没有留下痕迹。

### 13.11 第八轮：完成结果 + 关联会话

| # | 需求 | 实现 |
|---|---|---|
| 1 | 勾完成时填完成结果 | 点圆圈不再立即置完成，而是展开一个输入框（默认「任务完成」且全选，直接打字覆盖）→ 回车/✓ 才写盘；Esc、点别处、再点圆圈都是取消。宿主新增 `complete(id, note)`：置 `done` + `completedAt` + `note` |
| 2 | 完成的任务在结果右侧显示完成时间 | 条目第二行：`完成结果 …  完成 17:20`；跨天补月-日。撤销完成时清 `completedAt` 但**保留 note**（重新完成时输入框会带出上次结果） |
| 3 | 关联会话、点击跳转 | 宿主在 AI 的 `add` / `update` 里写入 `sessionId`（`exec.agent.session.id`，后写覆盖 = 最后处理它的会话）；客户端用 `useSessions` 的 `byId` 把 id 还原成标题，点 `▸ 标题` 调 `uiWorkspace.openSession(sessionId)` |

**这个功能好不好实现？** 好实现，因为 DSH 已经提供了现成的导航入口，不用自己造：

- 跳转：`@deepseek-ai/dsh-client-ui-workspace` 注册了 `uiWorkspace` 服务，`openSession(sessionId)` 一行就能切会话（dsh-pet 也是这么跳的）；通过 slot 注册时的 `inject` 面把这个回调递给组件，不碰任何私有 DOM。
- 关联：宿主侧 `exec.agent.session.id` 直接可用，写入时记一笔即可；标题放客户端用 `useSessions` 现查，所以会话改了标题也能跟着变。

代价与限制：会话被删/不在列表里时标题显示「未知会话」（点击无效）；只能由 AI 的写入自动关联，**没有手动"绑定到某个会话"的选择器**（那需要一个会话挑选弹窗，本期不做）。

> 上面最后一条已在 13.12 补上。

### 13.12 第九轮：手动绑定会话

| # | 需求 | 实现 |
|---|---|---|
| 1 | 手动绑定会话 | 条目悬停 → 右侧 🔗 按钮 → 展开候选列表（取 `useSessions` 里的**主会话**，按 `updatedAt` 倒序前 12 条）→ 点一个即绑定；已绑定的话列表底部多一条「取消关联」。宿主侧只是复用 `update` 的 `sessionId` patch（`null` = 解绑），没加新接口 |

实现细节：

- 候选列表与"忙碌会话"同源同规则（过滤 `origin === 'subagent'`），避免绑定到子代理；
- 点击别处 / Esc / 再点 🔗 都会收起，和颜色面板、完成结果框同一套取消语义（三个面板共用一份 document 捕获监听，用 `data-*-ui` 栅栏区分）；
- 手动绑定与 AI 自动关联**互相覆盖**：谁最后写谁生效，符合"这条最后是谁在处理"的直觉。

### 13.13 第十轮：会话选择改成卡片内弹窗

用户截图反馈：内联候选列表"全部挤在一起"。

**根因**：`.dst-links` 是 `display:flex; flex-direction:column` + `max-height:118px`，而里面的行没有 `flex-shrink:0`——超过高度时 flex 把每行压扁，文字互相叠。这是布局 bug，不是数据多。

**改法**：干脆按用户建议做成弹窗。

- 点 🔗 后在**卡片内部**覆盖一层 `.dst-picker`（`position:absolute; inset:0`，不逃出卡片，所以不会被 `overflow:hidden` 裁掉）：标题「关联会话」+ 待办标题 + 可滚动的会话列表 + 底部「取消关联 / 取消」；
- 行改成 `flex:0 0 auto` 的 26px 高按钮，11.5px 字号；当前会话标「当前」；
- 打开弹窗时若卡片是自动高度，给 `minHeight: min(280px, 60vh)`，避免只露两行；
- 关闭路径：× / 取消 / 选完 / Esc / 点卡片外。

评审/自测记录：`client-render-test.mjs` 改成断言 `.dst-picker[role=dialog]`、`.dst-pick` 列表、当前项高亮、`data-kind=clear` 的取消关联按钮。

### 13.14 事故复盘：重启后浮窗变成 0 件

**现象**：DSH 意外重启（端口从 38916 变成 28693）后浮窗显示「0 件」+ 红字「连不上待办服务」。

**排查**：数据文件完好（`todos.json` 4029 字节、9 条）。`plugin_manager list_plugins` 里 `include:dsh-todo` 的 `fiberPhase: failed`，诊断：

```
cannot get property "webServer" without inject
```

**根因**（我的代码）：`apply()` 里写了

```js
const webServer = (ctx.get?.('webServer')) ?? ctx.webServer
```

`ctx.get()` 是安全的非抛访问器，但**兜底那半个 `ctx.webServer` 是直接读属性**。Cordis 对未在 `inject` 里声明的服务直接读属性会抛错。之前我每次都是通过插件管理器的 disable→enable 热载，那时 webServer 已经就绪、`ctx.get()` 有值，兜底从未执行——**冷启动时 webServer 还没起来，兜底被执行，整个插件 fiber 变 failed**，HTTP 路由没注册，页面自然连不上。同一处还有 `ctx.logger` 的直接读取，属于同一类问题。

**修复**：

```js
ctx.inject(['webServer'], (webCtx) => {
  webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: ROUTE, handler }), 'dsh-todo: http route')
})
```

用 `ctx.inject` 等可选服务就绪再注册；服务不存在时插件照常工作（AI 的 `todo` 工具不受影响）。日志也改成 `ctx.get('logger')` + 非属性兜底。

**回归测试**：测试脚手架里加了一个严格代理（读未声明属性就抛错），再模拟"webServer 一直没就绪"，断言 `apply` 不抛且工具仍注册；同时所有既有测试的 ctx 都改成同样严格的访问语义。

**顺带修的 UX**：连不上服务时原来显示「0 件 + 还没有待办」，和"数据丢了"长得一模一样。现在：

- 头部计数位显示「离线」而不是「0 件」；
- 列表区显示「连不上待办服务」+「重试」按钮，不再显示空态文案；
- 已经加载过数据、之后某次刷新失败时，保留列表并在底部挂一条小提示（不打断使用）。

### 13.15 第十一轮：拖动修好 + 虚影 + 位移动画

**现象**：拖条目没反应；拖动时的指示是一条很不明显的黑线。

**根因**（两个叠加）：

1. 列表排序是「象限 → order → 创建时间」，而 `reorder` 只在**同象限**里重排。把条目拖到别的色组，服务端重排后它又被按象限排回原位——用户看到的就是"拖不动"。用户的条目大多各自独占一个色组，于是每次都无效。
2. 指示器是 2px 的 `label-secondary` 细线，在浅色卡片上就是一条灰黑线，太弱。

**改法**：

| 项 | 改动 |
|---|---|
| 顺序模型 | 排序改成**只按 `order`**（再按创建时间）；颜色只决定外观。`reorder` 对整张列表重编号。文件版本 1→2，载入时按旧展示顺序（未完成→象限→order→创建时间）重编号一次，用户看到的位置不变 |
| 消耗/完成 | 完成不再"沉底"（`done` 不参与排序），完成后条目留在原位 |
| 拖动预览 | 被拖的条目**变成虚影**（虚线轮廓 + 半透明，隐藏勾选/圆点/删除等控件）并实时移动到落点位置；其它条目用 FLIP（`offsetTop` 差值 + `element.animate`）滑过去让位；松手才写盘 |
| 落点判定 | 拖动开始时拍一次各行中线快照，后续按快照判定，避免虚影移动造成抖来抖去 |
| 新条目 | 追加到整张列表末尾 |

**测试**：宿主加了"跨象限 reorder 也能改位置、颜色不变"和"v1 文件按旧顺序迁移成全局 order"；渲染侧改成断言"被拖项是 `data-ghost`、预览顺序正确、旧的插入线已移除"。

### 13.16 第十二轮：完成沉底 + 松手不再乱跳

| # | 反馈 | 改法 |
|---|---|---|
| 1 | 已完成应自动排到下面（上一轮把"完成沉底"一起去掉了，是我改过头） | 排序补回 `done` 优先：已完成排在所有未完成之后，组内仍按手动 `order`。宿主与客户端比较器保持一致 |
| 2 | 松手后别的条目也跟着跳一下 | 根因：`pointerup` 先把 `dragId/dropBefore` 清掉，列表立刻回到服务端旧顺序（FLIP 把每行动回原位），等 `reorder` 回包再动一次——看起来就是一片乱跳。改法：松手时把**预览顺序**存进 `pendingOrder` 顶住，服务端回包后（或请求失败）才清掉；预览里取"紧跟在被拖项之后的那条"作为 `before` 发给服务端 |
| 3 | 拖拽的落点范围 | 已完成/未完成是两个区：拖动只在同一区内生效（已完成沉底，不能和未完成混着排）；拖到未完成区末尾 = 落在第一条已完成之前 |

**测试**：宿主加"完成后自动排到未完成之后"；渲染加"未完成项拖到末尾仍停在未完成区""pendingOrder 生效"。

### 13.17 第十三轮：双击改名 + 关联会话移到左侧

| # | 需求 | 实现 |
|---|---|---|
| 1 | 任务创建后要能改名 | 双击标题进入行内编辑：输入框接替标题、自动聚焦并全选；回车 / 失焦保存，Esc 取消；空标题或没改就不发请求。用的是现成的 `update` 的 `title` patch |
| 2 | 关联会话挪到左侧、样式优化 | 条目行的 🔗 按钮从右侧按钮组移到**勾选框右侧**（标题之前）；第二行的会话标签从行尾挪到**行首**，改成圆角胶囊（link 图标 + 标题 + 细边框 + hover 变品牌色） |

实现要点：

- 双击依赖 `dblclick`，而拖动在 pointerdown 里会 `preventDefault()`（会吞掉兼容鼠标事件）。所以从**标题上按下**时改为不调 `preventDefault()`，改由 `user-select: none` 防止拖选文字；其它位置保持原样。
- 拖动与编辑的入口互斥：点在 `input` 上直接跳过拖动；进入改名会收起颜色/完成/会话三个面板。
- 会话标签的 `max-width: 46%`，标题过长时省略，不会把完成结果挤没。

### 13.18 第十四轮：跳会话先闪空壳 → 预载后切换

**现象**：点会话标签，先跳到一个"新会话"的样子，卡一下才到目标会话。

**根因**：之前直接调 `uiWorkspace.openSession(sessionId)`。它同步把主面板切过去（`replaceMain` → `selection.set` → `layout.selectPanel(null)`），但目标会话的历史还没加载完；这段时间里 `ConversationMainPanel` 的 `shellPhase === 'blank'`，画面就是空对话（看起来像新会话），等 `Session.open()` 回来才变成目标会话。

**改法**（客户端）：

- 先用 `ctx.get('sessions').retain(sessionId, { source: 'todoJump' })` 预载，等 `reference.ready`（共享的初始 `Session.open()` 落定），再调 `openSession` 切过去，最后 `release()`；
- 预载期间当前会话保持不变，不闪空壳；标签上显示"打开中"（`data-busy` + 呼吸动画）；
- 连点保护：每次点击递增序号，只有最后一次点击的会话会被真正切换；
- `retain` 失败（会话已删）时照旧尝试直接切换，失败静默。

用 `todoJump` 这个自有 source 标签而不是 `mainView`，避免影响别处基于 `retainedBy.mainView` 的判断。

### 13.19 第十五轮：新会话自动建待办 + 提示词引导

**需求**：用户新开会话时自动建一条 TODO；同时注入提示，让 Agent 开工前先维护 TODO，不用用户手动关联。

**实现（宿主为主）**：

| 项 | 做法 |
|---|---|
| 何时建 | 监听 `agent/created`；只认 `payload.source === 'startup'` 的新建主会话。`session.header.origin` 非空（subagent / side / rewind）跳过、`header.isSeeded`（fork）跳过、`resume` 跳过 |
| 建什么 | `TodoStore.ensureSessionTodo(sessionId, '新会话 · 待补充任务')`：source=`auto`，importance=high / urgency=low，sessionId 即当前会话；同 sessionId 已有条目（含归档/已完成）就不再建 |
| 落盘 | 监听器同步返回，写盘交给串行队列；失败只记日志，不影响会话创建 |
| 引导 | 注册 system prompt 段 `dsh-todo:first-step-todo`，order 520（PLAN_POLICY 500 之后），`interpolate: false`，文本按会话动态生成 |
| 引导内容 | 有本会话的待办 → 给出 id 与当前标题，要求开工前 `update` 成真实任务标题（并可按需设 importance/urgency/due）；没有 → 要求先 `add` 一条（工具自动关联会话）；完成时 `done: true` + `note` 写完成结果；一个会话只维护这一条，不要逐条建计划步骤 |
| 作用范围 | 子代理 / 旁路会话不注入；没有会话上下文（只组注册表）时返回空串 |
| 工具 | `todo list` 给本会话的条目加「（本会话）」标记，方便模型在清单里认出来 |
| 客户端 | 会话列表条目数变多时 `refresh(false)` 一次，新自动待办尽快出现在浮窗 |

**边界**：

- 只要新建了主会话就立刻建占位待办，哪怕用户还没发消息；被放弃的空白会话会留下「新会话 · 待补充任务」条目，可删除/归档（同一会话不会重复建）。
- 插件启用前就存在的存量会话不会补建自动待办；这些会话的引导会退化成「先用 add 新建一条」。
- `systemPrompt` 服务是可选的（同 `webServer`）；缺它时只自动建待办、不注入提示。
- 数据模型：`source` 增加 `auto`；文件版本仍是 2（向后兼容，旧版本读到 `auto` 会当成非 `ai`，不影响展示）。

**测试**（宿主 34 → 48）：监听已注册；新主会话自动建（占位标题 / sessionId / source=auto）；同会话幂等；resume / subagent / side / fork 不建；自动待办落盘；system prompt 段已注册且参数正确；有/无待办/子代理/无会话四种文本；`todo list` 的「（本会话）」标记只给本会话。
