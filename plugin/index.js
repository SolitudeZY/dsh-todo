/**
 * dsh-todo 宿主半侧：本地 JSON 存储 + 页面路由 + 模型工具。
 *
 * 职责边界：
 *  - 存储：单文件 `todos.json`（业务）+ `ui.json`（位置/缩放等偏好），全部走串行队列 + 原子写。
 *  - 路由：`/dsh-todo/state`（读）与 `/dsh-todo/todo`、`/dsh-todo/ui`（写），只给同源页面用。
 *  - 工具：模型侧唯一的入口 `todo`，和页面按钮共用下面同一批 store 方法。
 *
 * 始终成立：任何一次写入成功前不会替换内存缓存；解析失败不覆盖现场（改名留存 + 尝试 .bak）。
 * 不依赖任何 @deepseek-ai 包：工具定义用原始 JSON Schema，避免插件安装目录解析不到依赖。
 *
 * @module dsh-todo/index
 */

import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = '@solitude_zy/dsh-todo'
export const inject = ['tools']

/** 服务端路由段（不含页面挂载前缀）。页面侧自己拼前缀。 */
const ROUTE = '/dsh-todo'
/** 文件格式版本：字段或语义变化时递增（2 = 顺序改成全局 order，按象限排序作废）。 */
const FILE_VERSION = 2
/** 单条标题上限。 */
const TITLE_MAX = 120
/** 完成结果（note）上限。 */
const NOTE_MAX = 300
/** 清单条数上限（防御性封顶，正常用户远到不了）。 */
const ITEMS_MAX = 800
/** 单次请求体上限。 */
const BODY_MAX = 64 * 1024
/** 备份刷新间隔：活动频繁时不至于每秒复制文件。 */
const BACKUP_INTERVAL_MS = 60_000
/** 四象限展示顺序。 */
const LEVEL_ORDER = { q1: 0, q2: 1, q3: 2, q4: 3 }
const LEVEL_LABEL = { q1: '紧急且重要', q2: '重要不紧急', q3: '紧急不重要', q4: '都不' }
/** 新会话自动建待办时的占位标题：模型接手后会用 update 改成真正的任务标题。 */
const AUTO_TODO_TITLE = '新会话 · 待补充任务'
/** 模型引导段在 system prompt 里的名字与排序（挨着 PLAN_POLICY=500）。 */
const PROMPT_SECTION_NAME = 'dsh-todo:first-step-todo'
const PROMPT_SECTION_ORDER = 520

/** 界面偏好默认值。 */
const UI_DEFAULT = Object.freeze({
  x: null,
  y: null,
  w: 300,
  h: null,
  scale: 1,
  mode: 'card',
  locked: false,
  lastQuadrant: 'q2',
})

/**
 * 插件数据目录：`$DSH_HOME/plugins/dsh-todo`，未设置 DSH_HOME 时退回 `~/.dsh`。
 * @returns 绝对目录路径。
 */
function dataDir() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const home = configured === '' ? join(homedir(), '.dsh') : configured
  return join(home, 'plugins', 'dsh-todo')
}

/** 异常 → 一行可读原因（只进日志，不外泄给 HTTP 响应）。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 归一标题：去首尾空白、折叠内部空白、截断。
 * @param value - 任意输入。
 * @returns 合法标题；不可用时为 null。
 */
function normalizeTitle(value) {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  if (text === '') return null
  return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX) : text
}

/**
 * 归一「重要/紧急」为 high 或 low。
 * @param value - 任意输入。
 * @param fallback - 缺省值。
 * @returns 'high' | 'low'。
 */
function normalizeLevel(value, fallback) {
  return value === 'high' || value === 'low' ? value : fallback
}

/**
 * 归一"完成结果"：折叠空白、截断；空串表示没有结果。
 * @param value - 任意输入。
 * @returns 结果文本或 null。
 */
function normalizeNote(value) {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  if (text === '') return null
  return text.length > NOTE_MAX ? text.slice(0, NOTE_MAX) : text
}

/** 归一会话 id（只做形状校验，不解析含义）。 */
function normalizeSessionId(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > 80 ? text.slice(0, 80) : text
}

/**
 * 判断时间戳是否可用。
 * @param value - 任意输入。
 * @returns 有限数字时为 true。
 */
function isTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 象限：重要 × 紧急。
 * @param item - 任意带 importance/urgency 的对象。
 * @returns 'q1' | 'q2' | 'q3' | 'q4'。
 */
function levelOf(item) {
  const important = item.importance === 'high'
  const urgent = item.urgency === 'high'
  if (important && urgent) return 'q1'
  if (important) return 'q2'
  if (urgent) return 'q3'
  return 'q4'
}

/**
 * 稳定排序：**已完成的沉底**，同一组内按手动顺序，其次创建时间。
 * 颜色（重要/紧急）只决定外观，不参与排序——否则把条目拖到别的色组里会被排回去，前端看起来就是"拖不动"。
 * @param left - 条目。
 * @param right - 条目。
 * @returns 比较结果。
 */
function compareItems(left, right) {
  const doneDiff = (left.done === true ? 1 : 0) - (right.done === true ? 1 : 0)
  if (doneDiff !== 0) return doneDiff
  const leftOrder = typeof left.order === 'number' ? left.order : Number.MAX_SAFE_INTEGER
  const rightOrder = typeof right.order === 'number' ? right.order : Number.MAX_SAFE_INTEGER
  if (leftOrder !== rightOrder) return leftOrder - rightOrder
  return left.createdAt - right.createdAt
}

/**
 * 一串输入 → 合法条目；单条不可用则整批拒绝（宁可报错也不静默丢用户的待办）。
 * @param raw - 待归一化的条目。
 * @param now - 当前时间。
 * @param source - 创建方。
 * @param seqOf - id 序号来源。
 * @returns 条目数组。
 * @throws 当标题缺失或条目过多。
 */
function normalizeItem(raw, now, source) {
  if (raw === null || typeof raw !== 'object') throw new Error('待办条目必须是对象')
  const title = normalizeTitle(raw.title)
  if (title === null) throw new Error('待办标题必须是非空字符串')
  return {
    id: typeof raw.id === 'string' && /^t-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw.id) ? raw.id : null,
    title,
    importance: normalizeLevel(raw.importance, 'high'),
    urgency: normalizeLevel(raw.urgency, 'low'),
    dueAt: isTime(raw.dueAt) ? raw.dueAt : null,
    done: raw.done === true,
    /* 完成结果：勾完成时填的那句话。 */
    note: normalizeNote(raw.note),
    /* 关联会话：哪个会话处理过它（由 AI 工具写入，UI 只读）。 */
    sessionId: normalizeSessionId(raw.sessionId),
    /* 归档 = 从列表隐藏但保留数据（可恢复）。 */
    archived: raw.archived === true,
    archivedAt: isTime(raw.archivedAt) ? raw.archivedAt : null,
    /* 同一象限内的手动顺序：拖动调整，缺省 null（落到该组末尾，靠 createdAt 定序）。 */
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : null,
    createdAt: isTime(raw.createdAt) ? raw.createdAt : now,
    updatedAt: isTime(raw.updatedAt) ? raw.updatedAt : now,
    completedAt: isTime(raw.completedAt) ? raw.completedAt : null,
    source: raw.source === 'ai' || raw.source === 'auto' ? raw.source : source === 'ai' || source === 'auto' ? source : 'user',
  }
}

/**
 * 从磁盘内容恢复条目：读不出来的字段一律回默认，不让一个坏字段毁掉整份清单。
 * @param raw - 解析后的 items 字段。
 * @returns 条目数组。
 */
function restoreItems(raw) {
  if (!Array.isArray(raw)) return []
  const now = Date.now()
  const out = []
  for (const entry of raw.slice(0, ITEMS_MAX)) {
    try {
      const item = normalizeItem(entry, now, entry && entry.source === 'ai' ? 'ai' : 'user')
      // id 缺失只补一个，不丢这条：单条坏字段不该让用户的待办消失。
      if (item.id === null) item.id = `t-r${now.toString(36)}-${out.length.toString(36)}`
      out.push(item)
    } catch {
      /* 单条坏了就跳过，其余照常 */
    }
  }
  return out
}

/**
 * 归一界面偏好。
 * @param raw - 解析后的 ui 内容。
 * @returns 完整偏好对象。
 */
function normalizeUi(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const pickPoint = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null)
  const pickSize = (value, min, max, fallback) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, Math.round(value)))
  }
  return {
    x: pickPoint(source.x),
    y: pickPoint(source.y),
    /* 宽高可自由拖（不固定长宽），但要有下限免得缩成一条线。 */
    w: pickSize(source.w, 240, 640, 300),
    h: source.h === null || source.h === undefined ? null : pickSize(source.h, 140, 4000, null),
    /* 缩放是连续值（0.05 一档），不能按枚举列表校验，只夹范围。 */
    scale: typeof source.scale === 'number' && Number.isFinite(source.scale)
      ? Math.min(1.6, Math.max(0.8, Math.round(source.scale * 100) / 100))
      : 1,
    mode: source.mode === 'pill' ? 'pill' : 'card',
    locked: source.locked === true,
    lastQuadrant: Object.prototype.hasOwnProperty.call(LEVEL_ORDER, source.lastQuadrant) ? source.lastQuadrant : 'q2',
  }
}

/**
 * 解析模型或页面传来的截止时间：`YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`，按本地时区解释。
 * @param value - 字符串或 null。
 * @returns `{ value }` 或 `{ error }`。
 */
function parseDue(value) {
  if (value === null || value === undefined || value === '') return { value: null }
  if (typeof value !== 'string') return { error: 'due 必须是 YYYY-MM-DD 或 YYYY-MM-DD HH:mm' }
  const text = value.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(text)
  if (match === null) return { error: 'due 必须是 YYYY-MM-DD 或 YYYY-MM-DD HH:mm' }
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    match[4] === undefined ? 0 : Number(match[4]),
    match[5] === undefined ? 0 : Number(match[5]),
    0,
    0,
  )
  if (Number.isNaN(date.getTime())) return { error: 'due 不是有效日期' }
  return { value: date.getTime() }
}

/**
 * 时间戳 → 本地可读文本（模型与页面共用一份格式）。
 * @param value - 毫秒时间戳或 null。
 * @returns 文本或 null。
 */
function formatDue(value) {
  if (!isTime(value)) return null
  const date = new Date(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 待办存储：串行队列 + 原子写 + 坏文件留存。 */
class TodoStore {
  /**
   * @param directory - 数据目录。
   * @param log - 告警出口（可缺省）。
   */
  constructor(directory, log) {
    this.dir = directory
    this.file = join(directory, 'todos.json')
    this.uiFile = join(directory, 'ui.json')
    this.log = log
    this.queue = Promise.resolve()
    this.items = []
    this.ui = { ...UI_DEFAULT }
    this.loaded = null
    this.warning = null
    this.seq = 0
    this.hasFile = false
    this.lastBackupAt = 0
  }

  /**
   * 排队执行一次读写，前一个失败不影响后一个。
   * @param task - 任务体。
   * @returns 任务结果。
   */
  run(task) {
    const next = this.queue.then(task, task)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  /** 首次访问时载入磁盘内容（只载一次）。 */
  ready() {
    if (this.loaded === null) this.loaded = this.load()
    return this.loaded
  }

  /** 读取单个文件；不存在返回 null。 */
  async readText(path) {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        this.log?.warn?.(`[dsh-todo] 读取失败 ${path}：${messageOf(error)}`)
      }
      return null
    }
  }

  /** 载入待办与界面偏好。 */
  async load() {
    const raw = await this.readText(this.file)
    let version = FILE_VERSION
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw)
        this.items = restoreItems(parsed?.items)
        version = typeof parsed?.version === 'number' ? parsed.version : 1
        this.hasFile = true
      } catch (error) {
        version = await this.recover(error)
      }
    }
    /* v1 → v2：v1 的 order 是"象限内序号"，现在改成全局序号，按旧展示顺序重排一次并落盘。 */
    let migrated = null
    if (version < FILE_VERSION) {
      migrated = this.migrateToGlobalOrder()
    } else if (this.items.some((item) => typeof item.order !== 'number')) {
      /* v2 但有条目缺 order：按创建时间补在末尾。 */
      let tail = this.items.reduce((max, item) => (typeof item.order === 'number' && item.order > max ? item.order : max), -1)
      migrated = [...this.items]
        .sort((left, right) => left.createdAt - right.createdAt)
        .map((item) => (typeof item.order === 'number' ? item : { ...item, order: ++tail }))
    }
    if (migrated !== null) {
      try {
        await this.persistItems(migrated)
      } catch (error) {
        this.log?.warn?.(`[dsh-todo] 顺序迁移写盘失败，本次先按内存里的顺序排：${messageOf(error)}`)
      }
    }
    /* 磁盘顺序不一定是展示顺序（手改过文件、老版本写入等），读进来统一排一次。 */
    this.items = [...this.items].sort(compareItems)
    const rawUi = await this.readText(this.uiFile)
    if (rawUi !== null) {
      try {
        this.ui = normalizeUi(JSON.parse(rawUi))
      } catch {
        this.ui = { ...UI_DEFAULT }
      }
    }
  }

  /**
   * v1 → v2 迁移：v1 的展示顺序是「未完成在前 → 象限 → 组内 order → 创建时间」，已完成在后。
   * 按这个旧顺序重编号成全局 0..n-1，迁移后用户看到的位置不变，之后完全由拖动决定。
   * @returns 需要落盘的新数组。
   */
  migrateToGlobalOrder() {
    const sorted = [...this.items].sort((left, right) => {
      const doneDiff = (left.done === true ? 1 : 0) - (right.done === true ? 1 : 0)
      if (doneDiff !== 0) return doneDiff
      const levelDiff = LEVEL_ORDER[levelOf(left)] - LEVEL_ORDER[levelOf(right)]
      if (levelDiff !== 0) return levelDiff
      const leftOrder = typeof left.order === 'number' ? left.order : Number.MAX_SAFE_INTEGER
      const rightOrder = typeof right.order === 'number' ? right.order : Number.MAX_SAFE_INTEGER
      if (leftOrder !== rightOrder) return leftOrder - rightOrder
      return left.createdAt - right.createdAt
    })
    return sorted.map((item, index) => (item.order === index ? item : { ...item, order: index }))
  }

  /**
   * 坏文件处置：改名留存现场 → 尝试 .bak → 都失败才空清单。
   * @param error - 解析失败原因。
   */
  async recover(error) {
    this.warning = 'recovered'
    this.log?.warn?.(`[dsh-todo] 待办文件解析失败，尝试恢复：${messageOf(error)}`)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    try {
      await rename(this.file, join(this.dir, `todos.corrupt-${stamp}.json`))
    } catch {
      /* 改名失败也不影响后面从备份恢复 */
    }
    const backup = await this.readText(`${this.file}.bak`)
    if (backup !== null) {
      try {
        const parsed = JSON.parse(backup)
        this.items = restoreItems(parsed?.items)
        this.hasFile = true
        /* 备份是哪个版本就按哪个版本迁移：返回版本号给 load() 决定要不要迁移顺序。 */
        return typeof parsed?.version === 'number' ? parsed.version : 1
      } catch {
        /* 备份也坏：走空清单 */
      }
    }
    this.items = []
    return FILE_VERSION
  }

  /** 当前视图（同步，只在队列任务内调用）。 */
  view() {
    return {
      items: this.items.map((item) => ({ ...item })),
      ui: { ...this.ui },
      warning: this.warning,
    }
  }

  /** 落盘待办：临时文件写完再 rename；低频刷新 .bak。 */
  async persistItems(next) {
    const body = `${JSON.stringify({ version: FILE_VERSION, items: next }, null, 2)}\n`
    await mkdir(this.dir, { recursive: true })
    const now = Date.now()
    if (this.hasFile && now - this.lastBackupAt >= BACKUP_INTERVAL_MS) {
      try {
        await copyFile(this.file, `${this.file}.bak`)
        this.lastBackupAt = now
      } catch {
        /* 备份失败不阻塞写入 */
      }
    }
    const temp = `${this.file}.tmp`
    await writeFile(temp, body, 'utf8')
    await rename(temp, this.file)
    this.hasFile = true
    this.items = next
  }

  /** 落盘界面偏好（原子写，无备份）。 */
  async persistUi() {
    const body = `${JSON.stringify({ version: FILE_VERSION, ...this.ui }, null, 2)}\n`
    await mkdir(this.dir, { recursive: true })
    const temp = `${this.uiFile}.tmp`
    await writeFile(temp, body, 'utf8')
    await rename(temp, this.uiFile)
  }

  /** 读视图。 */
  snapshot() {
    return this.run(async () => {
      await this.ready()
      return this.view()
    })
  }

  /**
   * 追加条目并落盘（调用方必须已在串行队列内且已 ready()）。
   * @param inputs - 待新建的输入。
   * @param source - 'user' | 'ai' | 'auto'。
   * @returns `{ created, items, ui, warning }`。
   */
  async appendItems(inputs, source) {
    const now = Date.now()
    const created = []
    const next = [...this.items]
    for (const input of inputs) {
      this.seq += 1
      const item = normalizeItem({ ...input, done: false, source }, now, source)
      item.id = `t-${now.toString(36)}-${this.seq.toString(36)}`
      item.createdAt = now
      item.updatedAt = now
      item.completedAt = null
      item.source = source === 'ai' || source === 'auto' ? source : 'user'
      /* 排在整张列表末尾：新加的待办不该插队到用户手动拖过的顺序里。 */
      let tail = -1
      for (const existing of next) {
        const order = typeof existing.order === 'number' ? existing.order : -1
        if (order > tail) tail = order
      }
      item.order = tail + 1
      next.push(item)
      created.push({ ...item })
    }
    if (next.length > ITEMS_MAX) throw new Error(`待办条数已到上限 ${ITEMS_MAX}`)
    next.sort(compareItems)
    await this.persistItems(next)
    return { created, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
  }

  /**
   * 新建若干条。
   * @param inputs - 待新建的输入。
   * @param source - 'user' | 'ai'。
   * @returns `{ created, items, ui, warning }`。
   */
  add(inputs, source) {
    return this.run(async () => {
      await this.ready()
      return this.appendItems(inputs, source)
    })
  }

  /**
   * 新会话的自动待办：同一个会话只会有一条（按 sessionId 去重，已归档/已完成的也算）。
   * 已存在时什么都不做。
   * @param sessionId - 会话 id。
   * @param title - 占位标题。
   * @returns `{ created, items, ui, warning }`；created 为 null 表示本来就有。
   */
  ensureSessionTodo(sessionId, title) {
    return this.run(async () => {
      await this.ready()
      const sid = normalizeSessionId(sessionId)
      if (sid !== null && this.items.some((item) => item.sessionId === sid)) {
        return { created: null, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
      }
      if (sid === null) {
        return { created: null, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
      }
      return this.appendItems([{ title, importance: 'high', urgency: 'low', sessionId: sid }], 'auto')
    })
  }

  /**
   * 同步查某会话当前关联的未归档待办（供 system prompt 组装时快速取 id）。
   * 清单还没载入时返回 null。
   * @param sessionId - 会话 id。
   * @returns 条目或 null。
   */
  peekSessionTodo(sessionId) {
    const sid = normalizeSessionId(sessionId)
    if (sid === null) return null
    return this.items.find((item) => item.sessionId === sid && item.archived !== true) ?? null
  }

  /**
   * 局部更新一条。
   * @param id - 条目 id。
   * @param patch - 允许 title / importance / urgency / dueAt / done。
   * @returns `{ item, items, ui, warning }`；id 不存在返回 null。
   */
  update(id, patch) {
    return this.run(async () => {
      await this.ready()
      const index = this.items.findIndex((item) => item.id === id)
      if (index < 0) return null
      const previous = this.items[index]
      const next = { ...previous, updatedAt: Date.now() }
      if (patch.title !== undefined) {
        const title = normalizeTitle(patch.title)
        if (title === null) throw new Error('待办标题必须是非空字符串')
        next.title = title
      }
      if (patch.importance !== undefined) next.importance = normalizeLevel(patch.importance, previous.importance)
      if (patch.urgency !== undefined) next.urgency = normalizeLevel(patch.urgency, previous.urgency)
      if (patch.dueAt !== undefined) next.dueAt = isTime(patch.dueAt) ? patch.dueAt : null
      if (patch.note !== undefined) next.note = normalizeNote(patch.note)
      if (patch.sessionId !== undefined) next.sessionId = normalizeSessionId(patch.sessionId)
      if (patch.done !== undefined) {
        next.done = patch.done === true
        next.completedAt = next.done ? (previous.completedAt ?? Date.now()) : null
      }
      const list = [...this.items]
      list[index] = next
      list.sort(compareItems)
      await this.persistItems(list)
      return { item: { ...next }, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
    })
  }

  /**
   * 删除一条（幂等）。
   * @param id - 条目 id。
   * @returns `{ removed, items, ui, warning }`。
   */
  remove(id) {
    return this.run(async () => {
      await this.ready()
      const next = this.items.filter((item) => item.id !== id)
      const removed = this.items.length - next.length
      if (removed > 0) await this.persistItems(next)
      return { removed, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
    })
  }

  /**
   * 勾完成并写下完成结果。
   * @param id - 条目 id。
   * @param note - 完成结果；undefined 表示保留原来的。
   * @returns `{ item, items, ui, warning }`；id 不存在返回 null。
   */
  complete(id, note) {
    return this.run(async () => {
      await this.ready()
      const index = this.items.findIndex((item) => item.id === id)
      if (index < 0) return null
      const now = Date.now()
      const previous = this.items[index]
      const next = {
        ...previous,
        done: true,
        completedAt: previous.completedAt === null ? now : previous.completedAt,
        note: note === undefined ? previous.note : normalizeNote(note),
        updatedAt: now,
      }
      const list = [...this.items]
      list[index] = next
      list.sort(compareItems)
      await this.persistItems(list)
      return { item: { ...next }, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
    })
  }

  /**
   * 归档 / 取消归档（归档只是隐藏，不删数据）。
   * @param id - 条目 id。
   * @param archived - true 归档，false 恢复。
   * @returns `{ item, items, ui, warning }`；id 不存在返回 null。
   */
  archive(id, archived) {
    return this.run(async () => {
      await this.ready()
      const index = this.items.findIndex((item) => item.id === id)
      if (index < 0) return null
      const now = Date.now()
      const next = {
        ...this.items[index],
        archived: archived === true,
        archivedAt: archived === true ? now : null,
        updatedAt: now,
      }
      const list = [...this.items]
      list[index] = next
      list.sort(compareItems)
      await this.persistItems(list)
      return { item: { ...next }, items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
    })
  }

  /**
   * 调整同象限内的顺序（拖动只改位置，不改重要性）。
   * @param id - 被移动的条目。
   * @param beforeId - 移到这条之前；给了别的象限的 id 或 null 则落到本组末尾。
   * @returns `{ items, ui, warning }`；id 不存在返回 null。
   */
  reorder(id, beforeId) {
    return this.run(async () => {
      await this.ready()
      const moved = this.items.find((item) => item.id === id)
      if (moved === undefined) return null
      /* 整张列表一起重排：拖动是"改位置"，不再按颜色分组。 */
      const rest = this.items.filter((item) => item.id !== id).sort(compareItems)
      let insertAt = rest.length
      if (typeof beforeId === 'string' && beforeId !== '') {
        const at = rest.findIndex((item) => item.id === beforeId)
        if (at >= 0) insertAt = at
      }
      rest.splice(insertAt, 0, moved)
      const orders = new Map()
      rest.forEach((item, position) => orders.set(item.id, position))
      const now = Date.now()
      const next = this.items.map((item) => {
        const order = orders.get(item.id)
        if (order === undefined || item.order === order) return item
        return { ...item, order, updatedAt: item.id === id ? now : item.updatedAt }
      })
      next.sort(compareItems)
      await this.persistItems(next)
      return { items: this.items.map((item) => ({ ...item })), ui: { ...this.ui }, warning: this.warning }
    })
  }

  /**
   * 合并写入界面偏好。
   * @param patch - 部分偏好。
   * @returns `{ ui }`。
   */
  setUi(patch) {
    return this.run(async () => {
      await this.ready()
      this.ui = normalizeUi({ ...this.ui, ...patch })
      await this.persistUi()
      return { ui: { ...this.ui } }
    })
  }
}

/** 同源判定：挡住其他网页对本机端口的跨站请求。 */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }
  return true
}

/** 写 JSON 响应。 */
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/**
 * 读请求体并解析为对象。
 * @returns 对象；空体返回 {}；非法返回 null。
 * @throws 超过 BODY_MAX 时抛出 code=body-too-large。
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_MAX) {
      const error = new Error('body too large')
      error.code = 'body-too-large'
      throw error
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 构造 HTTP 处理函数。
 * @param store - 待办存储。
 * @param log - 告警出口。
 * @returns 处理函数。
 */
function createRouteHandler(store, log) {
  return async (req, res) => {
    try {
      if (!sameOrigin(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      const method = String(req.method ?? 'GET').toUpperCase()
      const url = new URL(String(req.url ?? '/'), 'http://127.0.0.1')
      const sub = url.pathname.slice(ROUTE.length)

      if (sub === '/state' && method === 'GET') {
        sendJson(res, 200, { ok: true, ...(await store.snapshot()) })
        return
      }

      if (sub === '/todo' && method === 'POST') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, error: 'bad-json' })
          return
        }
        const op = String(body.op ?? '')
        if (op === 'add') {
          const title = normalizeTitle(body.title)
          if (title === null) {
            sendJson(res, 400, { ok: false, error: 'bad-title' })
            return
          }
          const due = parseDue(body.due === undefined ? body.dueAt : body.due)
          if (due.error !== undefined) {
            sendJson(res, 400, { ok: false, error: due.error })
            return
          }
          const result = await store.add([{ title, importance: body.importance, urgency: body.urgency, dueAt: due.value }], 'user')
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'toggle') {
          const result = await store.update(String(body.id ?? ''), { done: body.done === true })
          if (result === null) {
            sendJson(res, 404, { ok: false, error: 'not-found' })
            return
          }
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'update') {
          const patch = body.patch !== null && typeof body.patch === 'object' ? body.patch : {}
          const result = await store.update(String(body.id ?? ''), {
            title: patch.title,
            importance: patch.importance,
            urgency: patch.urgency,
            dueAt: patch.dueAt,
            done: patch.done,
            note: patch.note,
            /* 手动绑定/解绑会话：null 表示清空 */
            sessionId: patch.sessionId,
          })
          if (result === null) {
            sendJson(res, 404, { ok: false, error: 'not-found' })
            return
          }
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'remove') {
          const result = await store.remove(String(body.id ?? ''))
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'reorder') {
          const result = await store.reorder(String(body.id ?? ''), body.before === undefined ? null : body.before)
          if (result === null) {
            sendJson(res, 404, { ok: false, error: 'not-found' })
            return
          }
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'complete') {
          const result = await store.complete(String(body.id ?? ''), body.note)
          if (result === null) {
            sendJson(res, 404, { ok: false, error: 'not-found' })
            return
          }
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (op === 'archive') {
          const result = await store.archive(String(body.id ?? ''), body.archived === true)
          if (result === null) {
            sendJson(res, 404, { ok: false, error: 'not-found' })
            return
          }
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        sendJson(res, 400, { ok: false, error: 'bad-op' })
        return
      }

      if (sub === '/ui' && method === 'POST') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, error: 'bad-json' })
          return
        }
        sendJson(res, 200, { ok: true, ...(await store.setUi(body.patch ?? body)) })
        return
      }

      sendJson(res, 404, { ok: false, error: 'not-found' })
    } catch (error) {
      if (error && error.code === 'body-too-large') {
        sendJson(res, 413, { ok: false, error: 'payload-too-large' })
        return
      }
      log?.warn?.(`[dsh-todo] 路由失败：${messageOf(error)}`)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal-error' })
      else res.end()
    }
  }
}

/** 工具返回用的精简条目。 */
function brief(item) {
  return { id: item.id, title: item.title, level: levelOf(item), due: formatDue(item.dueAt) ?? '', done: item.done }
}

/** 未完成条数（归档的不算，它们已经不在列表里了）。 */
function countOpen(items) {
  return items.reduce((sum, item) => (item.done || item.archived ? sum : sum + 1), 0)
}

/** 工具结果里的多行摘要（有条数上限，避免把整份清单灌进上下文）。 */
function summarize(lines, items) {
  const head = `当前未完成 ${countOpen(items)} 项。`
  return lines.length === 0 ? head : `${lines.join('\n')}\n${head}`
}

/**
 * 给模型的待办引导（system prompt 里的动态段落）。
 * 每次组装按当前会话生成：指向该会话的自动待办；没有的话让模型先建一条。
 * 子代理 / 旁路会话不参与：它们的活由父会话代表。
 * @param store - 待办存储。
 * @param context - 提示词组装上下文（`AssembleContext`，带 session）。
 * @returns 文本；没有主会话时为空串。
 */
function todoGuidance(store, context) {
  const session = context !== null && typeof context === 'object' ? context.session : null
  if (session === null || session === undefined) return ''
  const header = session.header ?? {}
  if (header.origin === 'subagent' || header.origin === 'side') return ''
  const sessionId = String(session.id ?? '')
  const todo = sessionId === '' ? null : store.peekSessionTodo(sessionId)
  const lines = ['【待办浮窗 dsh-todo · 开工前先写待办】']
  if (todo !== null) {
    lines.push(`本会话已自动建好一条待办（id=${todo.id}，当前标题「${todo.title}」）。`)
    lines.push('在开始动手之前，先用 `todo` 工具（action: "update"）把这条待办的 title 改成这次任务本身的一句话标题（祈使句、≤120 字）；按需设置 importance / urgency / due。')
  } else {
    lines.push('在开始动手之前，先用 `todo` 工具（action: "add"）新建一条待办（标题是这次任务本身的一句话，祈使句、≤120 字）；工具会自动把待办关联到本会话。')
  }
  lines.push('任务完成时，用 action: "update" 把这条待办标记 done: true，并在 note 里写一句完成结果。')
  lines.push('除非用户要求拆分，一个会话只维护这一条待办；不要把会话内的计划步骤逐条建进浮窗，也不要重复新建。')
  return lines.join('\n')
}

/**
 * 构造 `todo` 工具定义（原始 JSON Schema；本包不依赖 @deepseek-ai/dsh-tools）。
 * @param store - 待办存储。
 * @returns 可注册的工具定义。
 */
function createTool(store) {
  return {
    name: 'todo',
    description:
      '管理用户的待办浮窗清单：跨会话长期保留，和会话内的计划清单是两回事。'
      + '新会话会自动在浮窗里建一条关联本会话的待办；开工前用 update 把它的 title 改成这次要做的事，做完标记 done 并在 note 写结果。'
      + 'add 一次可提交 1~20 条；list 只读；update / remove 用返回的 id。'
      + '列表顺序由用户在浮窗里拖动决定（新加的排在末尾）；重要性 / 紧急度只是颜色标签，不改变位置。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'list', 'update', 'remove'],
          description: 'add 新建（可批量）| list 查询 | update 修改一条 | remove 删除一条。',
        },
        items: {
          type: 'array',
          description: 'action=add 时必填，1~20 条。',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '一句话，祈使句，最多 120 字。' },
              importance: { type: 'string', enum: ['high', 'low'], description: '重要吗，默认 high。' },
              urgency: { type: 'string', enum: ['high', 'low'], description: '紧急吗，默认 low。' },
              due: { type: 'string', description: '可选截止时间，YYYY-MM-DD 或 YYYY-MM-DD HH:mm。' },
            },
            required: ['title'],
          },
        },
        id: { type: 'string', description: 'action=update / remove 时的目标 id。' },
        patch: {
          type: 'object',
          description: 'action=update 时要改的字段，至少一个。',
          properties: {
            title: { type: 'string' },
            importance: { type: 'string', enum: ['high', 'low'] },
            urgency: { type: 'string', enum: ['high', 'low'] },
            due: { type: 'string', description: 'YYYY-MM-DD 或 YYYY-MM-DD HH:mm；传空字符串表示清除。' },
            done: { type: 'boolean' },
            note: { type: 'string', description: '完成结果（一句话），标记完成时建议一起写。' },
          },
        },
        scope: {
          type: 'string',
          enum: ['open', 'done', 'all'],
          description: 'action=list 的范围，默认 open。',
        },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          ok: { type: 'boolean' },
          summary: { type: 'string' },
          open: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                level: { type: 'string' },
                due: { type: 'string', description: 'YYYY-MM-DD HH:mm；无期限时为空字符串。' },
                done: { type: 'boolean' },
              },
            },
          },
        },
        required: ['action', 'ok', 'summary'],
      },
      render: (_args, value) => [{ type: 'text', text: String(value && value.summary ? value.summary : 'ok') }],
    },

    async execute(args, exec) {
      if (exec && exec.signal && exec.signal.aborted) throw new Error('aborted')
      const action = typeof args?.action === 'string' ? args.action : ''
      /* 记下"哪个会话动过这条"：由模型发起的写入都带上当前会话 id。 */
      const sessionId = normalizeSessionId(exec && exec.agent && exec.agent.session ? exec.agent.session.id : null)

      if (action === 'add') {
        const list = Array.isArray(args.items) ? args.items : []
        if (list.length === 0) throw new Error('action=add 需要 items 数组，且至少 1 条')
        if (list.length > 20) throw new Error('一次最多添加 20 条')
        const inputs = []
        for (const raw of list) {
          const title = normalizeTitle(raw?.title)
          if (title === null) throw new Error(`待办标题无效：${JSON.stringify(raw?.title ?? null)}`)
          const due = parseDue(raw?.due)
          if (due.error !== undefined) throw new Error(`${title}：${due.error}`)
          inputs.push({
            title,
            importance: normalizeLevel(raw?.importance, 'high'),
            urgency: normalizeLevel(raw?.urgency, 'low'),
            dueAt: due.value,
            sessionId,
          })
        }
        const result = await store.add(inputs, 'ai')
        const lines = result.created
          .slice(0, 10)
          .map((item) => `- [${levelOf(item)}] ${item.title}${item.dueAt ? `（${formatDue(item.dueAt)}）` : ''}  id=${item.id}`)
        return {
          action,
          ok: true,
          summary: summarize([`已加入 ${result.created.length} 条待办：`, ...lines], result.items),
          open: countOpen(result.items),
          items: result.created.slice(0, 20).map(brief),
        }
      }

      if (action === 'list') {
        const snapshot = await store.snapshot()
        /* 归档的不进模型视野：那是用户收起来的东西，不该被当成待办再报一遍。 */
        const active = snapshot.items.filter((item) => item.archived !== true)
        const scope = args?.scope === 'done' || args?.scope === 'all' ? args.scope : 'open'
        const filtered = active.filter((item) => (scope === 'all' ? true : scope === 'done' ? item.done : !item.done))
        const shown = filtered.slice(0, 30)
        const lines = shown.map(
          (item) =>
            `- [${levelOf(item)}] ${item.title}${item.dueAt ? `（${formatDue(item.dueAt)}）` : ''}${item.done ? ' [已完成]' : ''}  id=${item.id}`
            + (sessionId !== null && item.sessionId === sessionId ? '（本会话）' : ''),
        )
        const more = filtered.length > shown.length ? [`……还有 ${filtered.length - shown.length} 条未列出`] : []
        return {
          action,
          ok: true,
          summary: summarize([`${scope === 'open' ? '未完成' : scope === 'done' ? '已完成' : '全部'}待办 ${filtered.length} 条：`, ...lines, ...more], snapshot.items),
          open: countOpen(snapshot.items),
          items: shown.slice(0, 30).map(brief),
        }
      }

      if (action === 'update') {
        const id = typeof args?.id === 'string' ? args.id : ''
        if (id === '') throw new Error('action=update 需要 id')
        const patch = args?.patch !== null && typeof args?.patch === 'object' ? args.patch : {}
        const next = {}
        if (patch.title !== undefined) next.title = patch.title
        if (patch.importance !== undefined) next.importance = normalizeLevel(patch.importance, undefined)
        if (patch.urgency !== undefined) next.urgency = normalizeLevel(patch.urgency, undefined)
        if (patch.done !== undefined) next.done = patch.done === true
        if (patch.note !== undefined) next.note = patch.note
        if (patch.due !== undefined) {
          const due = parseDue(patch.due)
          if (due.error !== undefined) throw new Error(due.error)
          next.dueAt = due.value
        }
        if (Object.keys(next).length === 0) throw new Error('patch 至少要有一个字段：title / importance / urgency / due / done / note')
        /* 这次是哪个会话在动它，就把关联指到哪 */
        if (sessionId !== null) next.sessionId = sessionId
        const result = await store.update(id, next)
        if (result === null) throw new Error(`没有 id=${id} 的待办`)
        return {
          action,
          ok: true,
          summary: summarize([`已更新：${result.item.title} [${levelOf(result.item)}]${result.item.done ? ' [已完成]' : ''}  id=${result.item.id}`], result.items),
          open: countOpen(result.items),
          items: [brief(result.item)],
        }
      }

      if (action === 'remove') {
        const id = typeof args?.id === 'string' ? args.id : ''
        if (id === '') throw new Error('action=remove 需要 id')
        const result = await store.remove(id)
        return {
          action,
          ok: true,
          summary: summarize([result.removed > 0 ? `已删除 id=${id}。` : `id=${id} 不存在，没有删除任何条目。`], result.items),
          open: countOpen(result.items),
          items: [],
        }
      }

      throw new Error('action 必须是 add / list / update / remove 之一')
    },
  }
}

/**
 * 宿主入口：装配存储、HTTP 路由与 `todo` 工具。
 * @param ctx - Cordis 插件上下文。
 */
export function apply(ctx) {
  const log = (typeof ctx.get === 'function' ? ctx.get('logger') : undefined) ?? {
    warn: (...args) => console.warn(...args),
    info: (...args) => console.info(...args),
  }
  const store = new TodoStore(dataDir(), log)

  /* webServer 是可选服务：**不能**直接读 ctx.webServer —— Cordis 对未声明 inject 的服务访问会抛
     "cannot get property webServer without inject"，插件会整个启动失败（冷启动时 webServer 还没就绪尤其明显）。
     用 ctx.inject 等它可用后再注册路由；没有它时插件照常工作（AI 的 todo 工具不受影响）。 */
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(
        () => webCtx.webServer.register({ kind: 'prefix', path: ROUTE, handler: createRouteHandler(store, log) }),
        'dsh-todo: http route',
      )
    })
  } else {
    log?.warn?.('[dsh-todo] 当前上下文不支持注入 webServer：浮窗无法读写数据（AI 的 todo 工具仍可用）')
  }

  ctx.tools.register(createTool(store))

  /* 新会话 → 自动建一条关联本会话的待办（占位标题），模型接手后再改成真实任务标题。
     只认「新建的主会话」：恢复（source=resume）、子代理/旁路/回溯（header.origin）、fork（isSeeded）都不建。
     监听器同步返回，落盘交给串行队列；失败只记日志，不能影响会话创建。 */
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', (payload) => {
      try {
        if (!payload || payload.source !== 'startup') return
        const agent = payload.agent
        const session = agent ? agent.session : null
        if (!session) return
        const header = session.header ?? {}
        if (header.origin !== undefined || header.isSeeded === true) return
        const sessionId = session.id === undefined || session.id === null ? '' : String(session.id)
        if (sessionId === '') return
        store.ensureSessionTodo(sessionId, AUTO_TODO_TITLE).then(
          (result) => {
            if (result.created && result.created.length > 0) {
              log?.info?.(`[dsh-todo] 新会话 ${sessionId} 自动建待办 ${result.created[0].id}`)
            }
          },
          (error) => log?.warn?.(`[dsh-todo] 新会话自动建待办失败：${messageOf(error)}`),
        )
      } catch (error) {
        log?.warn?.(`[dsh-todo] 新会话自动建待办失败：${messageOf(error)}`)
      }
    })
  }

  /* 提示 Agent：开工前先有本会话的待办，做完标记完成。systemPrompt 是可选服务（同 webServer）。 */
  const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (systemPrompt !== undefined && systemPrompt !== null && typeof systemPrompt.section === 'function') {
    ctx.effect(
      () => systemPrompt.section({
        name: PROMPT_SECTION_NAME,
        order: PROMPT_SECTION_ORDER,
        interpolate: false,
        text: (context) => todoGuidance(store, context),
        retirement: '待办浮窗（dsh-todo）已卸载：本会话不再需要维护它的待办。',
      }),
      'dsh-todo: system prompt',
    )
  }

  /* 预热存储：system prompt 组装时用 peekSessionTodo 同步取"本会话的待办"，尽早加载好。 */
  void store.ready().catch(() => {})

  log?.info?.(`[dsh-todo] 已就绪，数据目录 ${store.dir}`)
}
