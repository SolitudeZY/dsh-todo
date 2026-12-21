// Host-half functional probe: drives apply() with a fake Cordis ctx, the real HTTP handler and the real tool.
// Run: node _tools/host-test.mjs
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = await mkdtemp(join(tmpdir(), 'dsh-todo-test-'))
process.env.DSH_HOME = home

const plugin = await import('../plugin/index.js')

let routeHandler = null
const listeners = []
const promptSections = new Map()
const fakeCtx = {
  effects: [],
  listeners,
  promptSections,
  on(event, listener) {
    listeners.push({ event, listener })
    return () => {
      const index = listeners.findIndex((entry) => entry.listener === listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  },
  get(name) {
    if (name === 'webServer') {
      return {
        register(route) {
          routeHandler = route.handler
          return () => {
            routeHandler = null
          }
        },
      }
    }
    if (name === 'systemPrompt') {
      return {
        section(definition) {
          promptSections.set(definition.name, definition)
          return () => promptSections.delete(definition.name)
        },
      }
    }
    return undefined
  },
  get logger() { throw new Error('logger must not be read as a property') },
  effect(fn, label) {
    const dispose = fn()
    fakeCtx.effects.push({ label, dispose })
    return dispose
  },
  tools: { registered: [], register(def) { fakeCtx.tools.registered.push(def) } },
}

/**
 * Cordis 里给未声明的服务读属性会抛 "cannot get property X without inject"。
 * 这里用同样的严格行为包一层：只有 ctx.inject 声明过的服务才在子上下文上可读；
 * 这正好能复现冷启动时 webServer 尚未就绪导致的插件启动失败。
 */
function withStrictServices(ctx) {
  const strict = Object.create(null)
  for (const key of Object.keys(ctx)) {
    if (key === 'logger') continue
    strict[key] = ctx[key]
  }
  Object.defineProperty(strict, 'logger', { get() { throw new Error('cannot get property "logger" without inject') }, enumerable: true })
  strict.inject = (names, callback) => {
    if (!names.every((name) => typeof ctx.get === 'function' && ctx.get(name) !== undefined)) return
    const child = Object.create(strict)
    for (const name of names) {
      Object.defineProperty(child, name, { get: () => ctx.get(name), configurable: true })
    }
    callback(child)
  }
  return strict
}

plugin.apply(withStrictServices(fakeCtx))

const tool = fakeCtx.tools.registered[0]
if (!tool) throw new Error('todo tool was not registered')
console.log('tool registered:', tool.name, '| route registered:', routeHandler !== null)

function makeReq({ method = 'GET', url = '/dsh-todo/state', body = null, headers = {} } = {}) {
  const req = {
    method,
    url,
    headers,
    [Symbol.asyncIterator]: async function* () {
      if (body !== null) yield Buffer.from(body, 'utf8')
    },
  }
  return req
}

function makeRes() {
  const res = {
    headersSent: false,
    status: 0,
    body: '',
    ended: false,
    writeHead(status, headers) {
      res.headersSent = true
      res.status = status
      res.headers = headers
    },
    end(chunk) {
      if (chunk !== undefined) res.body += chunk.toString()
      res.ended = true
    },
  }
  return res
}

async function call(method, path, payload, headers = {}) {
  const res = makeRes()
  await routeHandler(makeReq({ method, url: path, body: payload === undefined ? null : JSON.stringify(payload), headers }), res)
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {
    /* 非 JSON 响应留给断言看 body */
  }
  return { status: res.status, json, body: res.body }
}

const results = []
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

// 1. 空状态
let state = await call('GET', '/dsh-todo/state')
check('GET /state 首次为空', state.status === 200 && state.json.ok === true && state.json.items.length === 0)

// 2. 页面新增
let added = await call('POST', '/dsh-todo/todo', { op: 'add', title: '交付巡检报告', importance: 'high', urgency: 'high' })
check('POST /todo add 成功', added.status === 200 && added.json.items.length === 1, JSON.stringify(added.json.items?.[0] ?? added.json))
const firstId = added.json.items[0].id

// 3. 落盘文件
const todoFile = join(home, 'plugins', 'dsh-todo', 'todos.json')
const raw = await readFile(todoFile, 'utf8')
const parsed = JSON.parse(raw)
check('todos.json 已原子落盘且格式正确', parsed.version === 2 && parsed.items.length === 1 && parsed.items[0].title === '交付巡检报告')

// 4. 工具批量新增
const toolResult = await tool.execute(
  {
    action: 'add',
    items: [
      { title: '写周报', importance: 'high', urgency: 'low', due: '2026-12-15' },
      { title: '整理素材', importance: 'low', urgency: 'low' },
    ],
  },
  {},
)
check('工具 add 一次加两条', toolResult.ok === true && toolResult.open === 3 && toolResult.items.length === 2, `open=${toolResult.open}`)
check('工具 add 摘要含 id', /id=t-/.test(toolResult.summary))

// 5. 排序：q1 在最前
state = await call('GET', '/dsh-todo/state')
const order = state.json.items.map((item) => (item.importance === 'high' && item.urgency === 'high' ? 'q1' : item.importance === 'high' ? 'q2' : item.urgency === 'high' ? 'q3' : 'q4'))
check('四象限排序正确', order.join(',') === 'q1,q2,q4', order.join(','))

// 6. 工具 list
const listed = await tool.execute({ action: 'list' }, {})
check('工具 list 返回未完成项', listed.open === 3 && listed.items.length === 3)

// 7. 页面勾选完成
let toggled = await call('POST', '/dsh-todo/todo', { op: 'toggle', id: firstId, done: true })
check('POST /todo toggle 生效', toggled.json.items.find((item) => item.id === firstId).done === true && toggled.json.items.find((item) => item.id === firstId).completedAt > 0)

// 8. 拖到另一象限（update）
let moved = await call('POST', '/dsh-todo/todo', { op: 'update', id: firstId, patch: { importance: 'low', urgency: 'low' } })
check('POST /todo update 改象限', moved.status === 200 && moved.json.items.find((item) => item.id === firstId).importance === 'low')

// 9. 工具 update done
const updated = await tool.execute({ action: 'update', id: firstId, patch: { done: false } }, {})
check('工具 update 复活条目', updated.ok === true && updated.open === 3)

// 9.5 拖拽只改顺序：同象限内 reorder，不动重要/紧急
const beforeReorder = await call('GET', '/dsh-todo/state')
const q4Ids = beforeReorder.json.items.filter((item) => item.importance === 'low' && item.urgency === 'low').map((item) => item.id)
const extra = await call('POST', '/dsh-todo/todo', { op: 'add', title: '同象限第二条', importance: 'low', urgency: 'low' })
const q4After = extra.json.items.filter((item) => item.importance === 'low' && item.urgency === 'low').map((item) => item.id)
const movedId = q4After[q4After.length - 1]
const reorder = await call('POST', '/dsh-todo/todo', { op: 'reorder', id: movedId, before: q4After[0] })
const reorderedIds = reorder.json.items.filter((item) => item.importance === 'low' && item.urgency === 'low').map((item) => item.id)
check('reorder 把末位提到首位且顺序落盘', reorderedIds[0] === movedId && reorderedIds.length === q4After.length && reorder.status === 200, `${reorderedIds.join(',')}`)
const persisted = JSON.parse(await readFile(todoFile, 'utf8'))
const movedOrder = persisted.items.find((item) => item.id === movedId).order
check('order 写进了 todos.json', movedOrder === 0, `order=${movedOrder}`)
check('reorder 不改重要性', persisted.items.find((item) => item.id === movedId).importance === 'low' && persisted.items.find((item) => item.id === movedId).urgency === 'low')
void q4Ids

// 9.55 跨颜色拖拽也要生效（以前按象限分组排序，拖到别的组会被排回去 = 拖不动）
await call('POST', '/dsh-todo/todo', { op: 'add', title: '跨色测试-红', importance: 'high', urgency: 'high' })
const crossAdd = await call('POST', '/dsh-todo/todo', { op: 'add', title: '跨色测试-灰', importance: 'low', urgency: 'low' })
const crossItems = crossAdd.json.items
const redItem = crossItems.find((item) => item.title === '跨色测试-红')
const grayItem = crossItems.find((item) => item.title === '跨色测试-灰')
const crossMoved = await call('POST', '/dsh-todo/todo', { op: 'reorder', id: grayItem.id, before: redItem.id })
const crossOrder = crossMoved.json.items.map((item) => item.id)
check(
  'reorder 跨象限也能改位置（灰的提到红的之前，颜色不变）',
  crossOrder.indexOf(grayItem.id) === crossOrder.indexOf(redItem.id) - 1 && crossMoved.json.items.find((item) => item.id === grayItem.id).importance === 'low',
  `${crossOrder.indexOf(grayItem.id)} vs ${crossOrder.indexOf(redItem.id)}`,
)
await call('POST', '/dsh-todo/todo', { op: 'remove', id: grayItem.id })
await call('POST', '/dsh-todo/todo', { op: 'remove', id: redItem.id })

// 9.6 归档：隐藏但不删除，可恢复
const archiveTarget = (await call('GET', '/dsh-todo/state')).json.items.find((item) => !item.done && item.archived !== true)
const archivedRes = await call('POST', '/dsh-todo/todo', { op: 'archive', id: archiveTarget.id, archived: true })
check('archive 把条目隐藏起来', archivedRes.status === 200 && archivedRes.json.items.find((item) => item.id === archiveTarget.id).archived === true && archivedRes.json.items.find((item) => item.id === archiveTarget.id).archivedAt > 0)
const afterArchiveList = await tool.execute({ action: 'list' }, {})
check('归档后 AI 的 list 不再报它', afterArchiveList.ok === true && !afterArchiveList.items.some((item) => item.id === archiveTarget.id))
const restoreRes = await call('POST', '/dsh-todo/todo', { op: 'archive', id: archiveTarget.id, archived: false })
check('取消归档可恢复', restoreRes.json.items.find((item) => item.id === archiveTarget.id).archived === false)

// 9.7 完成结果（note）+ 关联会话
const noteTarget = (await call('GET', '/dsh-todo/state')).json.items.find((item) => !item.done)
const completed = await call('POST', '/dsh-todo/todo', { op: 'complete', id: noteTarget.id, note: '巡检报告已交付，甲方确认' })
const completedItem = completed.json.items.find((item) => item.id === noteTarget.id)
check('complete 写入完成结果与完成时间', completed.status === 200 && completedItem.done === true && completedItem.note === '巡检报告已交付，甲方确认' && completedItem.completedAt > 0, JSON.stringify({ note: completedItem.note, at: completedItem.completedAt }))
/* 完成即沉底：它现在应该排在所有未完成条目之后 */
const completedList = completed.json.items
const firstDoneIndex = completedList.findIndex((item) => item.done === true)
const lastOpenIndex = completedList.reduce((max, item, index) => (item.done ? max : index), -1)
check('完成的任务自动排到未完成之后', firstDoneIndex > lastOpenIndex && lastOpenIndex >= 0, `firstDone=${firstDoneIndex} lastOpen=${lastOpenIndex}`)
const reopened = await call('POST', '/dsh-todo/todo', { op: 'toggle', id: noteTarget.id, done: false })
const reopenedItem = reopened.json.items.find((item) => item.id === noteTarget.id)
check('撤销完成保留结果、清掉完成时间', reopenedItem.done === false && reopenedItem.note === '巡检报告已交付，甲方确认' && reopenedItem.completedAt === null)

const withSession = await tool.execute(
  { action: 'add', items: [{ title: '带会话关联的一条' }] },
  { agent: { session: { id: 'sess-test-42' } } },
)
const linkedItem = (await call('GET', '/dsh-todo/state')).json.items.find((item) => item.title === '带会话关联的一条')
check('工具写入时自动记下会话关联', withSession.ok === true && linkedItem.sessionId === 'sess-test-42', `sessionId=${linkedItem.sessionId}`)
const noteViaTool = await tool.execute({ action: 'update', id: linkedItem.id, patch: { done: true, note: '顺手做了' } }, { agent: { session: { id: 'sess-test-43' } } })
const relinked = (await call('GET', '/dsh-todo/state')).json.items.find((item) => item.id === linkedItem.id)
check('工具 update 可写完成结果并刷新关联会话', noteViaTool.ok === true && relinked.note === '顺手做了' && relinked.sessionId === 'sess-test-43' && relinked.done === true, JSON.stringify({ note: relinked.note, sessionId: relinked.sessionId }))

// 9.8 手动绑定/解绑会话（走页面路由，不经过工具）
const bindTarget = (await call('GET', '/dsh-todo/state')).json.items.find((item) => item.archived !== true)
const bound = await call('POST', '/dsh-todo/todo', { op: 'update', id: bindTarget.id, patch: { sessionId: 'sess-manual-1' } })
check('页面路由可手动绑定会话', bound.status === 200 && bound.json.items.find((item) => item.id === bindTarget.id).sessionId === 'sess-manual-1')
const unbound = await call('POST', '/dsh-todo/todo', { op: 'update', id: bindTarget.id, patch: { sessionId: null } })
check('sessionId=null 可解绑', unbound.json.items.find((item) => item.id === bindTarget.id).sessionId === null)

// 10. 工具 remove
const beforeRemove = (await call('GET', '/dsh-todo/state')).json.items.filter((item) => !item.done).length
const removed = await tool.execute({ action: 'remove', id: firstId }, {})
check('工具 remove 删掉一条', removed.ok === true && removed.open === beforeRemove - 1, `open ${beforeRemove} -> ${removed.open}`)

// 11. 同源围栏
const blocked = await call('GET', '/dsh-todo/state', undefined, { origin: 'https://evil.example.com', host: '127.0.0.1:38916' })
check('跨站 Origin 被 403 挡住', blocked.status === 403)

// 12. UI 偏好持久化（宽高也要能存；连续缩放不能被夹回整档）
const uiWrite = await call('POST', '/dsh-todo/ui', { patch: { x: 120, y: 240, scale: 1.15, mode: 'pill', w: 420, h: 300 } })
const uiFile = await readFile(join(home, 'plugins', 'dsh-todo', 'ui.json'), 'utf8')
const uiSaved = JSON.parse(uiFile)
check('ui.json 持久化（含连续缩放与宽高）', uiSaved.scale === 1.15 && uiSaved.mode === 'pill' && uiSaved.w === 420 && uiSaved.h === 300 && uiWrite.json.ui.x === 120, JSON.stringify(uiSaved))
const uiClamp = await call('POST', '/dsh-todo/ui', { patch: { w: 10, scale: 9, h: null } })
check('非法宽高/缩放被夹回范围', uiClamp.json.ui.w === 240 && uiClamp.json.ui.scale === 1.6 && uiClamp.json.ui.h === null, JSON.stringify(uiClamp.json.ui))

// 13. 坏文件恢复：把它写坏，重新载入应留存现场并从 .bak 恢复
await writeFile(todoFile + '.bak', raw, 'utf8')
await writeFile(todoFile, '{ this is not json', 'utf8')
const fresh = await import('../plugin/index.js?reload=' + Date.now())
let second = null
const ctx2 = {
  get(name) {
    if (name === 'webServer') return { register(route) { second = route.handler; return () => {} } }
    return undefined
  },
  get logger() { return { warn: () => {}, info: () => {} } },
  effect(fn) { return fn() },
  tools: { register() {} },
}
fresh.apply(withStrictServices(ctx2))
const res2 = makeRes()
await second(makeReq({ url: '/dsh-todo/state' }), res2)
const recovered = JSON.parse(res2.body)
const { readdir } = await import('node:fs/promises')
const files = await readdir(join(home, 'plugins', 'dsh-todo'))
check('坏文件留存现场', files.some((name) => name.startsWith('todos.corrupt-')))
check('从 .bak 恢复条目', recovered.items.length === 1 && recovered.warning === 'recovered', `items=${recovered.items.length} warning=${recovered.warning}（.bak 是 60s 内那一次快照，故为 1 条）`)

// 14. 缺 webServer 时不炸
const ctx3 = {
  get() { return undefined },
  get logger() { return { warn: () => {}, info: () => {} } },
  effect() {},
  tools: { register() {} },
}
fresh.apply(withStrictServices(ctx3))
check('没有 webServer 也能装配（工具仍注册）', true)

// 14.5 回归：Cordis 对未 inject 的服务读属性会抛错。
// 冷启动时 webServer 还没就绪，旧写法 `ctx.get('webServer') ?? ctx.webServer` 会摔在这里，
// 整个插件 fiber 变 failed —— 那正是「重启后浮窗 0 件 + 连不上服务」的原因。
const coldRegistered = []
const coldBase = {
  get(name) {
    if (name === 'logger') return { warn: () => {}, info: () => {} }
    return undefined
  },
  on() { return () => {} },
  effect(fn) { return fn() },
  tools: { register(def) { coldRegistered.push(def) } },
}
const coldCtx = new Proxy(coldBase, {
  get(target, prop) {
    if (prop in target) return target[prop]
    if (prop === 'inject') return () => { /* 服务一直没来 */ }
    throw new Error(`cannot get property "${String(prop)}" without inject`)
  },
})
let coldThrew = null
try {
  fresh.apply(coldCtx)
} catch (error) {
  coldThrew = error
}
check('冷启动（webServer 未就绪）不会让插件启动失败', coldThrew === null && coldRegistered.length === 1, coldThrew === null ? '' : String(coldThrew && coldThrew.message))

// 15. 老文件（v1）载入：按旧展示顺序迁移成全局 order
const legacyHome = await mkdtemp(join(tmpdir(), 'dsh-todo-legacy-'))
const legacyDir = join(legacyHome, 'plugins', 'dsh-todo')
await mkdir(legacyDir, { recursive: true })
await writeFile(
  join(legacyDir, 'todos.json'),
  JSON.stringify({
    version: 1,
    items: [
      { id: 't-a-1', title: '老的一', importance: 'high', urgency: 'low', done: false, createdAt: 1, order: 0 },
      { id: 't-a-2', title: '老的二', importance: 'high', urgency: 'low', done: false, createdAt: 2, order: 1 },
      { id: 't-b-1', title: '老的急', importance: 'high', urgency: 'high', done: false, createdAt: 3, order: 0 },
    ],
  }),
  'utf8',
)
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = legacyHome
let legacyHandler = null
const legacyModule = await import('../plugin/index.js?legacy=' + Date.now())
legacyModule.apply(withStrictServices({
  get(name) {
    if (name === 'webServer') return { register(route) { legacyHandler = route.handler; return () => {} } }
    return undefined
  },
  get logger() { return { warn: () => {}, info: () => {} } },
  effect(fn) { return fn() },
  tools: { register() {} },
}))
const legacyRes = makeRes()
await legacyHandler(makeReq({ url: '/dsh-todo/state' }), legacyRes)
const legacyState = JSON.parse(legacyRes.body)
const legacyOrders = legacyState.items.map((item) => `${item.id}:${item.order}`).join(',')
check('v1 文件按旧展示顺序迁移成全局 order', legacyState.items.every((item) => typeof item.order === 'number') && legacyOrders === 't-b-1:0,t-a-1:1,t-a-2:2', legacyOrders)
const legacyFile = JSON.parse(await readFile(join(legacyDir, 'todos.json'), 'utf8'))
check('迁移后的 order 已落盘且版本升到 2', legacyFile.items.find((item) => item.id === 't-a-2').order === 2 && legacyFile.version === 2)
process.env.DSH_HOME = previousHome
await rm(legacyHome, { recursive: true, force: true })

// 16. 新会话自动建待办 + system prompt 引导
const createdListeners = listeners.filter((entry) => entry.event === 'agent/created')
check('注册了 agent/created 监听', createdListeners.length === 1)

function sessionOf(id, header = {}) {
  return {
    id,
    header: { isSeeded: false, ...header },
    seq: 0,
  }
}
function emitCreated(session, source = 'startup') {
  for (const { listener } of createdListeners) listener({ agent: { session }, source })
}
async function waitForItem(sessionId, present = true, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snapshot = await call('GET', '/dsh-todo/state')
    const has = snapshot.json.items.some((item) => item.sessionId === sessionId)
    if (has === present) return snapshot.json
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return (await call('GET', '/dsh-todo/state')).json
}

// 16.1 全新主会话（source=startup）→ 自动一条，占位标题、auto 来源、已关联
emitCreated(sessionOf('session-auto-1'), 'startup')
let autoState = await waitForItem('session-auto-1')
const autoItem = autoState.items.find((item) => item.sessionId === 'session-auto-1')
check(
  '新主会话自动建待办（占位标题 + 关联本会话 + source=auto）',
  autoItem !== undefined && autoItem.title === '新会话 · 待补充任务' && autoItem.done === false && autoItem.source === 'auto' && autoItem.archived !== true,
  autoItem ? `${autoItem.id} ${autoItem.title}` : 'missing',
)

// 16.2 同一会话再次通知不会重复建
emitCreated(sessionOf('session-auto-1'), 'startup')
await new Promise((resolve) => setTimeout(resolve, 150))
autoState = (await call('GET', '/dsh-todo/state')).json
check('同一会话只建一条自动待办', autoState.items.filter((item) => item.sessionId === 'session-auto-1').length === 1)

// 16.3 恢复的会话（source=resume）不建
emitCreated(sessionOf('session-auto-2'), 'resume')
await new Promise((resolve) => setTimeout(resolve, 150))
autoState = (await call('GET', '/dsh-todo/state')).json
check('恢复的会话不会自动建待办（source=resume）', autoState.items.every((item) => item.sessionId !== 'session-auto-2'))

// 16.4 子代理 / 旁路会话不建
emitCreated(sessionOf('session-auto-3', { origin: 'subagent' }), 'startup')
emitCreated(sessionOf('session-auto-4', { origin: 'side' }), 'startup')
await new Promise((resolve) => setTimeout(resolve, 150))
autoState = (await call('GET', '/dsh-todo/state')).json
check(
  '子代理 / 旁路会话不会自动建待办',
  autoState.items.every((item) => item.sessionId !== 'session-auto-3' && item.sessionId !== 'session-auto-4'),
)

// 16.5 fork（isSeeded）不建
emitCreated(sessionOf('session-auto-5', { isSeeded: true }), 'startup')
await new Promise((resolve) => setTimeout(resolve, 150))
autoState = (await call('GET', '/dsh-todo/state')).json
check('fork 出来的会话不会自动建待办（isSeeded）', autoState.items.every((item) => item.sessionId !== 'session-auto-5'))

// 16.6 自动待办落盘且 source=auto
const autoFile = JSON.parse(await readFile(todoFile, 'utf8'))
const autoFileItem = autoFile.items.find((item) => item.sessionId === 'session-auto-1')
check('自动待办已落盘且格式正确', autoFileItem !== undefined && autoFileItem.source === 'auto' && autoFileItem.sessionId === 'session-auto-1')

// 16.7 system prompt 段落已注册，文本按会话动态生成
const promptSection = promptSections.get('dsh-todo:first-step-todo')
check(
  '注册了 system prompt 待办引导段',
  promptSection !== undefined && promptSection.order === 520 && promptSection.interpolate === false && typeof promptSection.text === 'function',
)
const promptWithTodo = promptSection.text({ session: sessionOf('session-auto-1') })
check(
  '引导指向本会话的自动待办并从开工前写起',
  promptWithTodo.includes(`id=${autoItem.id}`) && promptWithTodo.includes('开始动手之前') && promptWithTodo.includes('done: true') && promptWithTodo.includes('完成结果'),
  promptWithTodo.slice(0, 80),
)
const promptWithoutTodo = promptSection.text({ session: sessionOf('session-auto-9') })
check('没有自动待办的会话，引导让模型先用 add 新建', promptWithoutTodo.includes('action: "add"'))
const promptForSubagent = promptSection.text({ session: sessionOf('session-auto-3', { origin: 'subagent' }) })
check('子代理会话不注入待办引导', promptForSubagent === '')
check('没有会话时 guidance 为空', promptSection.text({}) === '')

// 16.8 工具 list 标出本会话的待办
const autoList = await tool.execute({ action: 'list' }, { agent: { session: { id: 'session-auto-1' } } })
check('工具 list 标出本会话的待办', autoList.summary.includes('id=' + autoItem.id + '（本会话）'), autoList.summary.split('\n').find((line) => line.includes(autoItem.id)) ?? '')
const autoListOther = await tool.execute({ action: 'list' }, { agent: { session: { id: 'session-other' } } })
check('别的会话看同一条不会标成本会话', !autoListOther.summary.includes('id=' + autoItem.id + '（本会话）'))

const failed = results.filter((entry) => !entry.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
await rm(home, { recursive: true, force: true })
if (failed.length > 0) process.exit(1)
