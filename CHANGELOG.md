# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.2.1] — 2026-12-21

### 发布

- 发布 npm 包 [`@solitude_zy/dsh-todo@0.2.1`](https://www.npmjs.com/package/@solitude_zy/dsh-todo)（`publishConfig.access: public`）；npm 上的 `dsh-todo` 已被其他作者占用。
- 包名、`cordis.patch.yml` 的 `name`、Host 导出的 `name` 与 Client 模块 id 统一为 `@solitude_zy/dsh-todo`；行 id（`dsh-todo`）、HTTP 路由、数据目录与工具名保持不变。
- 声明 `engines.dsh: ">=0.3.0-rc.4 <0.4.0"`；包内附带 `LICENSE`。
- README 增加 npm 安装方式与 npm 徽章。

## [0.2.0] — 2026-12-21

### 新增

- **新会话自动建待办**：宿主监听 `agent/created`，对新建的主会话（`source === 'startup'`，跳过恢复 / 子代理 / 旁路 / fork）自动建一条关联该会话的占位待办 `新会话 · 待补充任务`（`source: auto`）；同一会话只建一条。
- **Agent 引导注入**：注册 system prompt 段 `dsh-todo:first-step-todo`（order 520），按会话动态生成：有自动待办时让模型开工前用 `todo update` 改成真实任务标题，没有时先 `todo add` 一条；完成时标记 `done` 并写 `note`；子代理 / 旁路会话不注入。
- **工具信号**：`todo list` 给本会话的条目标记「（本会话）」。
- 客户端在出现新会话时顺手刷新一次，自动待办尽快出现在浮窗里。

### 测试

- Host 离线测试 34 → 48 项；Client 渲染路径测试 27 项。

## [0.1.0] — 2026-12-21

首个公开版本。

### 新增

- **四象限待办浮窗**：Q1 紧急且重要（红）、Q2 重要不紧急（绿）、Q3 紧急不重要（琥珀）、Q4 都不（灰）；颜色、色点、色轨、缩进与字重共同编码优先级。
- **完整任务流**：新增、完成并填写完成结果、撤销完成、双击改名、切换象限、拖动排序、截止时间、归档 / 恢复、二次确认删除。
- **浮窗交互**：拖动卡片、拖拽改宽高、`Ctrl` + 滚轮缩放、锁定位置、收起为常驻药丸；位置、尺寸、缩放等状态在重启后保留。
- **会话感知**：头部展示待办数、正在跑的会话数与主会话列表（正在跑 / 跑完未确认）；AI 写入时自动关联当前会话，也可在卡片内手动绑定并跳转。
- **AI 工具**：单一 `todo` 工具支持 `add`（1–20 条批量）/ `list` / `update` / `remove`，与浮窗共用同一份宿主存储。
- **本地持久化**：`~/.dsh/plugins/dsh-todo/` 下的 `todos.json`（version 2）、`todos.json.bak` 与 `ui.json`；串行队列、临时文件 + `rename` 原子写、损坏文件留证并从备份恢复。
- **多语言与主题**：简体中文 / English；界面只使用 DSH 主题变量，并遵循 `prefers-reduced-motion`。
- **工程化**：34 项 Host 离线测试 + 27 项 Client 渲染路径测试，GitHub Actions 在 Windows 与 Linux 上运行。

### 说明

- 仅支持 DSH Desktop / Web 的页内浮层，不做独立桌面置顶窗。
- 在 DSH `0.3.0-rc.4`、Windows 11 上完成实际运行验证。
- 非官方社区插件，与 DeepSeek 官方无关。

[0.2.1]: https://github.com/SolitudeZY/dsh-todo/releases/tag/v0.2.1
[0.2.0]: https://github.com/SolitudeZY/dsh-todo/releases/tag/v0.2.0
[0.1.0]: https://github.com/SolitudeZY/dsh-todo/releases/tag/v0.1.0
