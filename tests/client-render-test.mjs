// Client-half render smoke test: runs plugin/client.js inside a vm sandbox with a seeded,
// hook-order-compatible React stand-in, then invokes the overlay component for each state.
// It cannot prove visual output (no browser), but it does prove the render path does not throw,
// that every rendered node has defined props/children, and that the state wiring reaches the DOM.
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'plugin', 'client.js'), 'utf8')

const noop = () => {}

function makeReact(seedFor) {
  let index = 0
  const refs = new Map()
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props === null || props === undefined ? {} : props, children: children.flat(Infinity) }
    },
    useState(initial) {
      const slot = index++
      const seed = seedFor(slot)
      const value = seed !== undefined ? seed : typeof initial === 'function' ? initial() : initial
      return [value, noop]
    },
    useRef(initial) {
      const slot = index++
      if (!refs.has(slot)) refs.set(slot, { current: initial })
      return refs.get(slot)
    },
    useMemo(factory) {
      index++
      return factory()
    },
    useCallback(fn) {
      index++
      return fn
    },
    useEffect() {
      index++
    },
    useLayoutEffect() {
      index++
    },
  }
  return { React, reset: () => { index = 0 } }
}

function run(scenario) {
  let component = null
  let factoryRef = null
  const sandbox = {
    console,
    window: {
      __ModuleLoader__: {
        load(info) {
          factoryRef = info.factory
        },
      },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: noop,
      removeEventListener: noop,
    },
    document: {
      baseURI: 'http://127.0.0.1:38916/',
      visibilityState: 'visible',
      querySelector: () => null,
      addEventListener: noop,
      removeEventListener: noop,
      elementFromPoint: () => null,
    },
    navigator: { language: 'zh-CN' },
    fetch: () => Promise.reject(new Error('render smoke test must not fetch')),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: noop,
    Date,
    Math,
    URL,
    Map,
    Set,
    JSON,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })

  if (factoryRef === null) throw new Error('client.js did not call window.__ModuleLoader__.load')
  const { React, reset } = makeReact((slot) => scenario.seeds(slot))
  const plugin = factoryRef((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module table request: ${name}`)
  })
  const ctx = {
    effect(fn) {
      return fn()
    },
    locale: { register: () => () => {} },
    slots: {
      inject: (_key, callback) => callback(),
      register: (_options, widget) => {
        component = widget
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  if (component === null) throw new Error('component was not registered into shell.overlay')

  reset()
  const tree = component(scenario.props())
  walk(tree)
  return tree
}

/** Assert every node has a usable type and no undefined child sneaks in. */
function walk(node, depth = 0) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, depth)
    return
  }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') {
    // 函数组件：真正调用一次，才能覆盖 GripIcon / LockIcon / CheckIcon / ChevronIcon / ResizeIcon 的渲染
    walk(node.type(node.props), depth + 1)
    return
  }
  if (typeof node.type !== 'string') throw new Error(`bad element type at depth ${depth}`)
  for (const child of node.children) {
    if (child === undefined) throw new Error(`undefined child inside <${String(node.type)}>`)
    walk(child, depth + 1)
  }
}

/** Find the first element carrying a class name anywhere in the tree. */
function findClass(node, className) {
  if (node === null || node === undefined) return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findClass(child, className)
      if (hit !== null) return hit
    }
    return null
  }
  if (typeof node !== 'object') return null
  if (typeof node.type === 'function') return findClass(node.type(node.props), className)
  if (node.props && typeof node.props.className === 'string' && node.props.className.split(' ').includes(className)) return node
  for (const child of node.children) {
    const hit = findClass(child, className)
    if (hit !== null) return hit
  }
  return null
}

/** Collect every element carrying a class name. */
function findAll(node, className, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, className, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') {
    findAll(node.type(node.props), className, out)
    return out
  }
  if (node.props && typeof node.props.className === 'string' && node.props.className.split(' ').includes(className)) out.push(node)
  for (const child of node.children) findAll(child, className, out)
  return out
}

const item = (id, title, importance, urgency, done = false, dueAt = null) => ({
  id,
  title,
  importance,
  urgency,
  done,
  dueAt,
  note: null,
  sessionId: null,
  archived: false,
  order: 0,
  createdAt: 1700000000000,
  completedAt: done ? 1700000000001 : null,
  source: 'ai',
})

const ui = (patch) => ({ x: 100, y: 200, scale: 1, mode: 'card', locked: false, lastQuadrant: 'q2', ...patch })

const baseState = (items, patch) => ({ items, ui: ui(patch), warning: null })

/** Seeds are 0-based hook slots: 2 = state, 4 = ready, 5 = placed, 10 = dragId, 12 = confirmId. */
function seedsFor(state, ready, placed, extra = {}) {
  return (slot) => {
    if (slot === 2) return state
    if (slot === 4) return ready
    if (slot === 5) return placed
    if (Object.prototype.hasOwnProperty.call(extra, slot)) return extra[slot]
    return undefined
  }
}

/**
 * 插槽属性：框架给每个作用域的 useSessionStatus / useSessions + locale 的 t。
 * @param running 正在跑的会话（标题数组）
 * @param unread 跑完未确认的会话（标题数组）
 */
const propsFor = (running = [], unread = []) => ({
  t: (key) => key,
  /* 来自注册时 inject 面：跳转会话的回调 */
  openSession: () => true,
  useSessionStatus: (selector) => {
    const map = new Map()
    for (const title of running) map.set(`sid-${title}`, { running: true, pendingInteraction: undefined, completionUnread: false })
    for (const title of unread) map.set(`sid-${title}`, { running: false, pendingInteraction: undefined, completionUnread: true })
    map.set('idle', { running: false, pendingInteraction: undefined, completionUnread: false })
    return selector(map)
  },
  useSessions: (selector) => {
    const byId = { idle: { id: 'idle', displayTitle: '空闲会话', running: false, updatedAt: 1 } }
    for (const title of running) byId[`sid-${title}`] = { id: `sid-${title}`, displayTitle: title, running: true, updatedAt: 30 }
    for (const title of unread) byId[`sid-${title}`] = { id: `sid-${title}`, displayTitle: title, running: false, updatedAt: 20 }
    return selector({ ids: Object.keys(byId), byId })
  },
})

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL  ${name} — ${error && error.message}`)
    if (error && error.stack) console.log(error.stack.split('\n').slice(1, 4).join('\n'))
  }
}

check('加载中（ready=false）渲染成未定位的药丸', () => {
  run({ seeds: seedsFor(baseState([], {}), false, false), props: () => propsFor() })
})

check('卡片态：四种象限 + 已完成 + 逾期 + 运行中', () => {
  const now = Date.now()
  const items = [
    item('t-a', '交付巡检报告', 'high', 'high', false, now - 3600000),
    item('t-b', '写周报', 'high', 'low', false, now + 86400000),
    item('t-c', '整理素材', 'low', 'high', true),
    item('t-d', '看论文', 'low', 'low'),
  ]
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true), props: () => propsFor(['巡检分析', '周报整理']) })
  const root = findClass(tree, 'dst-root')
  if (root === null) throw new Error('expected one .dst-root')
  if (root.props['data-mode'] !== 'card') throw new Error('expected card mode')
  if (root.props['data-locked'] !== 'false') throw new Error('expected unlocked')
  const rows = findAll(tree, 'dst-item')
  if (rows.length !== 4) throw new Error(`expected 4 items, got ${rows.length}`)
})

check('忙碌列表列出正在跑和跑完未确认的会话标题', () => {
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], {}), true, true), props: () => propsFor(['巡检分析'], ['周报整理']) })
  const rows = findAll(tree, 'dst-watch-row')
  if (rows.length !== 2) throw new Error(`expected 2 watch rows, got ${rows.length}`)
  const kinds = rows.map((row) => row.props['data-kind'])
  if (kinds[0] !== 'running') throw new Error(`running row should come first, got ${kinds.join(',')}`)
  const json = JSON.stringify(tree)
  if (!json.includes('巡检分析') || !json.includes('周报整理')) throw new Error('watch titles missing')
})

check('空清单显示空态文案', () => {
  const tree = run({ seeds: seedsFor(baseState([], {}), true, true), props: () => propsFor() })
  if (!JSON.stringify(tree).includes('dst-empty')) throw new Error('empty state class missing')
})

check('药丸态：密度段 + 计数 + 在跑数', () => {
  const items = [item('t-a', 'A', 'high', 'high'), item('t-b', 'B', 'high', 'low'), item('t-c', 'C', 'low', 'low')]
  const tree = run({ seeds: seedsFor(baseState(items, { mode: 'pill' }), true, true), props: () => propsFor(['巡检分析']) })
  const root = findClass(tree, 'dst-root')
  if (!root || root.props['data-mode'] !== 'pill') throw new Error('expected pill mode')
  const bar = findClass(root, 'dst-pill-bars')
  if (!bar) throw new Error('density bars missing')
  if (bar.children.length !== 3) throw new Error(`expected 3 density segments, got ${bar.children.length}`)
})

check('拖动中：被拖的条目变虚影，并预览落点顺序', () => {
  const items = [
    item('t-a', 'A', 'high', 'high'),
    item('t-b', 'B', 'high', 'high'),
    item('t-c', 'C', 'low', 'low'),
  ]
  /* 拖 a 到列表末尾：dropBefore=null → 预览顺序应为 b,c,a */
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true, { 10: 't-a', 11: null }), props: () => propsFor() })
  const rows = findAll(tree, 'dst-item')
  if (rows.length !== 3) throw new Error(`list should stay visible while dragging, got ${rows.length}`)
  const ghost = rows.filter((row) => row.props['data-ghost'] === 'true')
  if (ghost.length !== 1) throw new Error(`expected exactly one ghost row, got ${ghost.length}`)
  if (ghost[0].props['data-item-id'] !== 't-a') throw new Error('ghost should be the dragged item')
  const order = rows.map((row) => row.props['data-item-id']).join(',')
  if (order !== 't-b,t-c,t-a') throw new Error(`preview order wrong: ${order}`)
  if (JSON.stringify(tree).includes('dst-insert')) throw new Error('old black line should be gone')
})

check('点颜色按钮：弹出四个颜色选项，当前项高亮', () => {
  const items = [item('t-a', '要改颜色的这条', 'high', 'high'), item('t-b', 'B', 'low', 'low')]
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true, { 14: 't-a' }), props: () => propsFor() })
  const panel = findAll(tree, 'dst-colors')
  if (panel.length !== 2) throw new Error(`expected one colour panel per item, got ${panel.length}`)
  const open = panel.filter((node) => node.props['data-open'] === 'true')
  if (open.length !== 1) throw new Error('exactly one colour panel should be open')
  const options = findAll(open[0], 'dst-color-opt')
  if (options.length !== 4) throw new Error(`expected 4 colour options, got ${options.length}`)
  const active = options.filter((node) => node.props['data-active'] === 'true')
  if (active.length !== 1) throw new Error('current quadrant should be highlighted')
  /* 打开后右侧那个圆点变成取消按钮 */
  const cancel = findAll(tree, 'dst-color-cancel')
  if (cancel.length !== 1) throw new Error(`expected one cancel button, got ${cancel.length}`)
  if (cancel[0].children.join('') !== '×') throw new Error(`cancel should render ×, got ${cancel[0].children.join('')}`)
  if (cancel[0].props['data-color-ui'] !== 'true') throw new Error('cancel button must be inside the colour UI fence')
})

check('连不上服务：显示离线提示 + 重试，而不是"还没有待办"', () => {
  const tree = run({ seeds: seedsFor(baseState([], {}), true, true, { 6: 'load' }), props: () => propsFor() })
  const json = JSON.stringify(tree)
  if (!json.includes('dst-offline')) throw new Error('offline block missing')
  if (!json.includes('离线')) throw new Error('header should say offline instead of 0 items')
  if (json.includes('还没有待办')) throw new Error('empty copy must not show while the service is unreachable')
  const retry = findAll(tree, 'dst-picker-btn').find((node) => String(node.children.join('')).includes('重试'))
  if (!retry) throw new Error('retry button missing')
})

check('锁定态：data-locked 透出', () => {
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], { locked: true }), true, true), props: () => propsFor() })
  const root = findClass(tree, 'dst-root')
  if (!root || root.props['data-locked'] !== 'true') throw new Error('locked flag not propagated')
})

check('删除要先确认：第一下只进确认态', () => {
  const items = [item('t-a', '要删的这条', 'high', 'high')]
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true, { 12: 't-a' }), props: () => propsFor() })
  const confirm = findClass(tree, 'dst-del')
  if (!confirm) throw new Error('delete button missing')
  if (confirm.props['data-confirm'] !== 'true') throw new Error('confirm state not applied')
  if (confirm.children.join('') !== '删除？') throw new Error(`unexpected confirm label: ${confirm.children.join('')}`)
})

check('可拖宽高：卡片按 ui.w / ui.h 渲染，握把 label 带尺寸', () => {
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], { w: 420, h: 300 }), true, true), props: () => propsFor() })
  const handle = findClass(tree, 'dst-resize')
  if (!handle) throw new Error('resize handle missing')
  if (!String(handle.props['aria-label']).includes('420×300')) throw new Error(`unexpected label: ${String(handle.props['aria-label'])}`)
  const card = findClass(tree, 'dst-card')
  if (!card || card.props.style.width !== '420px' || card.props.style.height !== '300px') throw new Error(`unexpected card style: ${JSON.stringify(card && card.props.style)}`)
  if (card.props.style.maxHeight !== 'none') throw new Error('fixed height should drop maxHeight')
})

check('未设高度时只给 maxHeight，保持自适应', () => {
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], { w: 300, h: null }), true, true), props: () => propsFor() })
  const card = findClass(tree, 'dst-card')
  if (!card) throw new Error('card missing')
  if (card.props.style.height !== undefined) throw new Error('height should be auto')
  if (!String(card.props.style.maxHeight).endsWith('vh')) throw new Error(`unexpected maxHeight: ${String(card.props.style.maxHeight)}`)
})

check('忙碌会话超过 4 个时给出可展开的 "+N 个会话"', () => {
  const many = ['一', '二', '三', '四', '五', '六']
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], {}), true, true), props: () => propsFor(many) })
  const rows = findAll(tree, 'dst-watch-row')
  const visible = rows.filter((row) => !String(row.props.className).includes('dst-watch-more'))
  if (visible.length !== 4) throw new Error(`expected 4 visible rows, got ${visible.length}`)
  const more = findClass(tree, 'dst-watch-more')
  if (!more) throw new Error('expand affordance missing')
  if (!JSON.stringify(more).includes('+2')) throw new Error(`unexpected more label: ${JSON.stringify(more)}`)
})

check('子代理会话不进忙碌列表（只要主 agent）', () => {
  const tree = run({
    seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], {}), true, true),
    props: () => {
      const base = propsFor(['主会话'])
      return {
        ...base,
        useSessions: (selector) => {
          const byId = {
            'sid-主会话': { id: 'sid-主会话', displayTitle: '主会话', running: true, updatedAt: 9 },
            child: { id: 'child', displayTitle: '你要做一次评审', running: true, updatedAt: 8, origin: 'subagent' },
          }
          return selector({ ids: Object.keys(byId), byId })
        },
      }
    },
  })
  const rows = findAll(tree, 'dst-watch-row')
  if (rows.length !== 1) throw new Error(`expected only the main session, got ${rows.length}`)
  const json = JSON.stringify(rows)
  if (!json.includes('主会话')) throw new Error('parent session missing')
  if (json.includes('你要做一次评审')) throw new Error('subagent row should be filtered out')
})

check('添加行有关注态容器和提交键', () => {
  const tree = run({ seeds: seedsFor(baseState([], {}), true, true, { 7: '要加的内容' }), props: () => propsFor() })
  const field = findClass(tree, 'dst-field')
  if (!field) throw new Error('add field wrapper missing')
  const submit = findClass(tree, 'dst-submit')
  if (!submit) throw new Error('submit button missing')
  if (submit.props['data-ready'] !== 'true') throw new Error('submit should be ready when draft is non-empty')
})

check('每条右侧显示创建时间（到分钟）', () => {
  const created = new Date()
  created.setHours(9, 7, 0, 0)
  const tree = run({
    seeds: seedsFor(baseState([{ ...item('t-a', 'A', 'high', 'high'), createdAt: created.getTime() }], {}), true, true),
    props: () => propsFor(),
  })
  const label = findClass(tree, 'dst-created')
  if (!label) throw new Error('created label missing')
  const text = label.children.join('')
  if (!/09:07$/.test(text)) throw new Error(`created time should end with 09:07, got "${text}"`)
  if (!String(label.props.title).includes('创建于') && !String(label.props.title).includes('created')) throw new Error('created tooltip missing')
})

check('归档视图：只列归档项、可恢复、没有添加行', () => {
  const items = [
    item('t-a', '还在办', 'high', 'high'),
    { ...item('t-b', '已归档的', 'low', 'low'), archived: true, archivedAt: 1700000009999 },
  ]
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true, { 15: true }), props: () => propsFor() })
  const root = findClass(tree, 'dst-root')
  if (!root) throw new Error('root missing')
  const json = JSON.stringify(tree)
  if (json.includes('还在办')) throw new Error('active item should be hidden in archive view')
  if (!json.includes('已归档的')) throw new Error('archived item should be listed')
  if (!findClass(tree, 'dst-restore')) throw new Error('restore action missing')
  if (findClass(tree, 'dst-add')) throw new Error('add row should be hidden in archive view')
  if (!json.includes('归档')) throw new Error('archive title missing')
})

check('归档按钮是头部开关，带 aria-pressed', () => {
  const tree = run({ seeds: seedsFor(baseState([item('t-a', 'A', 'high', 'high')], {}), true, true), props: () => propsFor() })
  const toggle = findClass(tree, 'dst-btn')
  void toggle
  const any = findAll(tree, 'dst-btn').find((node) => node.props['data-archive-toggle'] === 'true')
  if (!any) throw new Error('archive toggle missing in header')
  if (any.props['aria-pressed'] !== false) throw new Error('archive toggle should report aria-pressed=false in active view')
})

check('点完成：弹出结果输入框，默认文字已填好', () => {
  const tree = run({
    seeds: seedsFor(baseState([item('t-a', '要完成的这条', 'high', 'high')], {}), true, true, { 16: 't-a', 17: '任务完成' }),
    props: () => propsFor(),
  })
  const boxes = findAll(tree, 'dst-complete')
  const open = boxes.filter((node) => node.props['data-open'] === 'true')
  if (open.length !== 1) throw new Error(`expected exactly one open completion box, got ${open.length}`)
  const input = findClass(open[0], 'dst-complete-input')
  if (!input) throw new Error('completion input missing')
  if (input.props.value !== '任务完成') throw new Error(`draft should be prefilled, got "${input.props.value}"`)
})

check('已完成：显示完成结果和完成时间', () => {
  const done = { ...item('t-a', '交付报告', 'high', 'high', true), note: '已交付，甲方确认', completedAt: Date.now() }
  const tree = run({ seeds: seedsFor(baseState([done], {}), true, true), props: () => propsFor() })
  const note = findClass(tree, 'dst-note-text')
  if (!note || note.children.join('') !== '已交付，甲方确认') throw new Error('note text missing')
  const time = findClass(tree, 'dst-done-time')
  if (!time) throw new Error('completion time missing')
  if (!/^完成 \d{2}:\d{2}$/.test(time.children.join(''))) throw new Error(`unexpected done time: ${time.children.join('')}`)
})

check('关联会话：显示会话标题，可点击跳转', () => {
  const task = { ...item('t-a', '巡检那条', 'high', 'high'), sessionId: 'sid-主会话' }
  const tree = run({ seeds: seedsFor(baseState([task], {}), true, true), props: () => propsFor(['主会话']) })
  const chip = findClass(tree, 'dst-session')
  if (!chip) throw new Error('session chip missing')
  if (!JSON.stringify(chip).includes('主会话')) throw new Error('chip should show session title')
  if (chip.props['data-session-jump'] !== 'true') throw new Error('chip should be a jump button')
})

check('会话标签在第二行最左侧', () => {
  const task = { ...item('t-a', '带结果的', 'high', 'high', true), sessionId: 'sid-主会话', note: '已完成', completedAt: Date.now() }
  const tree = run({ seeds: seedsFor(baseState([task], {}), true, true), props: () => propsFor(['主会话']) })
  const sub = findClass(tree, 'dst-sub')
  if (!sub) throw new Error('sub line missing')
  const first = sub.children.find((child) => child && child.props)
  if (!first || first.props.className !== 'dst-session') throw new Error('session chip should be the first thing on the sub line')
})

check('手动绑定会话：卡片内弹出会话选择弹窗', () => {
  const task = item('t-a', '要绑定的一条', 'high', 'high')
  const tree = run({ seeds: seedsFor(baseState([task], {}), true, true, { 18: 't-a' }), props: () => propsFor(['会话甲', '会话乙']) })
  const picker = findClass(tree, 'dst-picker')
  if (!picker) throw new Error('picker modal missing')
  const options = findAll(picker, 'dst-pick')
  if (options.length < 2) throw new Error(`expected session options, got ${options.length}`)
  const json = JSON.stringify(picker)
  if (!json.includes('会话甲') || !json.includes('会话乙')) throw new Error('session titles missing in picker')
  if (json.includes('取消关联')) throw new Error('unbound item should not offer an unlink row')
  if (picker.props.role !== 'dialog') throw new Error('picker should be a dialog')
})

check('已绑定时候选列表高亮当前会话并提供取消关联', () => {
  const task = { ...item('t-a', '已绑定的', 'high', 'high'), sessionId: 'sid-会话甲' }
  const tree = run({ seeds: seedsFor(baseState([task], {}), true, true, { 18: 't-a' }), props: () => propsFor(['会话甲']) })
  const picker = findClass(tree, 'dst-picker')
  const options = findAll(picker, 'dst-pick')
  const active = options.filter((node) => node.props['data-active'] === 'true')
  if (active.length !== 1) throw new Error(`current session should be highlighted, got ${active.length}`)
  const clear = findAll(picker, 'dst-picker-btn').find((node) => node.props['data-kind'] === 'clear')
  if (!clear) throw new Error('unlink button missing')
})

check('拖未完成项到末尾：只落到未完成区，已完成仍沉底', () => {
  const items = [
    item('t-a', 'A', 'high', 'high'),
    item('t-b', 'B', 'high', 'high'),
    item('t-c', 'C', 'low', 'low', true),
  ]
  const tree = run({ seeds: seedsFor(baseState(items, {}), true, true, { 10: 't-a', 11: null }), props: () => propsFor() })
  const ids = findAll(tree, 'dst-item').map((row) => row.props['data-item-id']).join(',')
  if (ids !== 't-b,t-a,t-c') throw new Error(`expected t-b,t-a,t-c, got ${ids}`)
})

check('松手后先用本地顺序顶住，列表不闪回旧顺序', () => {
  const items = [
    item('t-a', 'A', 'high', 'high'),
    item('t-b', 'B', 'high', 'high'),
    item('t-c', 'C', 'high', 'high'),
  ]
  const tree = run({
    seeds: seedsFor(baseState(items, {}), true, true, { 19: ['t-c', 't-a', 't-b'] }),
    props: () => propsFor(),
  })
  const ids = findAll(tree, 'dst-item').map((row) => row.props['data-item-id']).join(',')
  if (ids !== 't-c,t-a,t-b') throw new Error(`pending order should apply, got ${ids}`)
})

check('双击改名：进入编辑状态时标题变成输入框', () => {
  const tree = run({
    seeds: seedsFor(baseState([item('t-a', '原标题', 'high', 'high')], {}), true, true, { 20: 't-a', 21: '原标题' }),
    props: () => propsFor(),
  })
  const input = findClass(tree, 'dst-edit')
  if (!input) throw new Error('edit input missing')
  if (input.props.value !== '原标题') throw new Error(`draft should be the current title, got ${input.props.value}`)
})

const failed = results.filter((entry) => !entry.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) process.exit(1)
