# dsh-todo · 待办浮窗

**DeepSeek Harness 的四象限待办浮窗。** 浮在 DSH 窗口里的可拖动待办卡片：颜色与缩进表达优先级，收起成小药丸仍能看到工作量，AI 可通过 `todo` 工具批量记账。

> 完整介绍、矢量配图与架构说明：[GitHub 仓库 README](https://github.com/SolitudeZY/dsh-todo#readme)

## 特性

- **四象限优先级**：Q1 紧急且重要（红，无缩进，加粗）；Q2 重要不紧急（绿，缩进 5 px）；Q3 紧急不重要（琥珀，缩进 10 px）；Q4 都不（灰，缩进 14 px，弱化）。
- **浮窗**：拖标题栏移动，拖右下角改宽高，`Ctrl` + 滚轮缩放 0.8–1.6 倍，可锁定、可收起成药丸；状态持久化。
- **任务流**：新建、完成并填写完成结果、行内双击改名、改象限、拖动排序、设置截止时间、归档 / 恢复、二次确认删除。
- **会话关联**：AI 写入时自动记录当前会话；也可悬停条目点 🔗 手动绑定。头部实时显示「正在跑 / 跑完未确认」的主会话。
- **新会话自动建待办**：新建主会话时自动在浮窗里建一条 `新会话 · 待补充任务` 并关联该会话（恢复 / 子代理 / 旁路 / fork 不建）；同时向会话注入 system prompt，提示 Agent 开工前先把这条待办改成真实任务标题，完成后标记完成并写结果。
- **AI 工具**：`todo` 工具支持 `add`（一次 1–20 条）/ `list` / `update` / `remove`。
- **本地优先**：`~/.dsh/plugins/dsh-todo/` 下两个 JSON 文件；原子写、串行队列、`.bak` 备份、坏文件恢复。
- **轻量**：无额外进程、无第三方运行时依赖、无构建链、无网络请求。

## 安装

```sh
dsh plugin --profile desktop add @solitude_zy/dsh-todo
```

或在 DSH Desktop 的 **插件 → 添加插件** 中输入 `@solitude_zy/dsh-todo`。

从源码安装：在 **插件 → 添加插件** 中填入本仓库 `plugin/` 目录的绝对路径，或执行 `dsh plugin --profile desktop add "file:<repo>/dsh-todo/plugin"`。

测试环境：DSH `0.3.0-rc.4` · Windows 11。`engines.dsh: >=0.3.0-rc.4 <0.4.0`。npm：<https://www.npmjs.com/package/@solitude_zy/dsh-todo>。

## 使用速查

| 操作 | 做法 |
| --- | --- |
| 移动 / 缩放 | 拖标题栏 / 拖右下角斜线；`Ctrl` + 滚轮改字号 |
| 收起 | 点 `▾`；点药丸展开 |
| 新建 | 底部输入框回车或点 `↵`，色点选择象限 |
| 完成 | 点左侧圆圈 → 填「完成结果」→ 回车；再点圆圈撤销 |
| 改象限 | 点条目右侧彩色圆点 → 选颜色；`Esc` / 点别处取消 |
| 排序 | 按住条目上下拖；未完成与已完成各自排序，已完成自动沉底 |
| 改名 | 双击标题，回车 / 失焦保存，`Esc` 取消 |
| 关联会话 | 悬停条目 → 左侧 🔗 → 选择主会话；点标签跳转 |
| 归档 / 恢复 | 悬停 → `⇩`；标题右侧 🗄 切换归档视图 |
| 删除 | 点 `×` 后在 2.6 秒内再点一次「删除？」 |

## 让 AI 帮你记

直接说：

> 帮我建三条待办：交付巡检报告（今天 18 点前，最急最重要）、写周报（明天）、整理素材

模型调用 `todo` 工具，与浮窗按钮共用同一份 `TodoStore`：

| `action` | 用途 | 主要参数 |
| --- | --- | --- |
| `add` | 新增 1–20 条 | `items[{ title, importance?, urgency?, due? }]` |
| `list` | 查询（不含归档） | `scope: open \| done \| all`（默认 `open`） |
| `update` | 修改一条 | `id`, `patch{ title?, importance?, urgency?, due?, done?, note? }` |
| `remove` | 删除一条 | `id` |

`importance` / `urgency` 取 `high` / `low`，默认 `high` / `low`。返回 `summary`、`open` 与精简的 `items[]`；`list` 里本会话的条目会带「（本会话）」标记。

**自动待办与提示词注入**：新会话（`agent/created` 且 `source === 'startup'`，且不是子代理 / 旁路 / fork）会自动生成一条关联该会话的占位待办。宿主同时注册 system prompt 段 `dsh-todo:first-step-todo`，告诉模型开工前先用 `update` 把这条待办改成真正的任务标题（没有就先用 `add` 建一条），完成时 `done: true` 并在 `note` 里写完成结果。

> `todo` 是**跨会话的长期待办**，与 DSH 内置的会话计划清单 `todo_write` 是两套数据，互不覆盖。

## 数据与恢复

```text
~/.dsh/plugins/dsh-todo/
├─ todos.json              待办本体（version 2，全局 order）
├─ todos.json.bak          上一版快照（约每 60 秒刷新）
├─ ui.json                 位置 / 宽高 / 缩放 / 折叠 / 锁定
└─ todos.corrupt-*.json    解析失败时保留的现场
```

- 设置 `DSH_HOME` 时数据目录变为 `$DSH_HOME/plugins/dsh-todo/`；
- 写入先写临时文件再 `rename`；解析失败时保留现场 → 尝试从 `.bak` 恢复 → 仍失败才用空清单并提示；
- HTTP 路由只接受同源请求，跨站 `Origin` 返回 403。

## 已知边界

- 只在 DSH 窗口内可见，不做独立桌面置顶窗；
- 多开窗口不同步（后写覆盖）；无筛选 / 搜索 / 重复提醒 / 系统通知；
- 会话列表只列主会话（子代理不列）；
- 仅归档「藏起来」，不删除数据；归档项不进入 AI 的 `list`。

## 许可

[MIT](https://github.com/SolitudeZY/dsh-todo/blob/main/LICENSE) · 非官方社区插件，与 DeepSeek 官方无关。
