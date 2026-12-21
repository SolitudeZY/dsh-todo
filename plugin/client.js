/**
 * dsh-todo 浏览器半侧：挂在根级 `shell.overlay` 上的待办浮窗。
 *
 * 形态：可整体拖动的卡片（右下角拖拽缩放、锁定、收起成药丸）。
 * 数据：挂载时从 `/dsh-todo/state` 拉一次；写操作用响应体（服务端权威快照）覆盖本地清单。
 * 忙闲：读框架给的 `useSessionStatus` + `useSessions`，把"正在跑"和"跑完未确认"的会话标题列出来。
 *
 * 两条硬约束：
 *  1. 不用打包器，模块表只 require('react')；样式全部走 `--dsw-alias-*` token。
 *  2. 缩放用 CSS `zoom`（布局级缩放，文字始终按最终尺寸栅格化，不会糊）；
 *     位置用 `translate3d` 只做平移，两者分开，互不干扰。
 *
 * @module dsh-todo/client
 */

window.__ModuleLoader__.load({
  id: '@solitude_zy/dsh-todo',
  factory(require) {
    /* 只从宿主的模块表取 React，避免第二份 React。 */
    const React = require('react')
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const SEG = '/dsh-todo'
    const MIN_SCALE = 0.8
    const MAX_SCALE = 1.6
    const SCALE_STEP = 0.05
    const UI_DEFAULT = { x: null, y: null, w: 300, h: null, scale: 1, mode: 'card', locked: false, lastQuadrant: 'q2' }
    const LEVELS = ['q1', 'q2', 'q3', 'q4']
    /** 象限 → 重要/紧急 的映射，和宿主侧保持同一份语义。 */
    const LEVEL_AXIS = {
      q1: { importance: 'high', urgency: 'high' },
      q2: { importance: 'high', urgency: 'low' },
      q3: { importance: 'low', urgency: 'high' },
      q4: { importance: 'low', urgency: 'low' },
    }
    /** 请求超时：超时就当失败，不能让浮窗隐形挂着。 */
    const REQUEST_TIMEOUT_MS = 8000
    /** 忙闲列表最多显示几行。 */
    const WATCH_MAX = 4

    /** 词典兜底：宿主 locale 服务没就绪时也不至于显示 key。 */
    const FALLBACK = {
      zh: {
        title: '待办',
        empty: '还没有待办，在下面加一条',
        quadrantHint: '四个色点 = 重要 / 紧急',
        add: '添加待办',
        addPlaceholder: '添加待办',
        submit: '添加',
        running: '正在跑',
        unreadLabel: '已完成，待确认',
        items: '件',
        collapse: '收成小药丸',
        expand: '展开',
        lock: '锁定位置',
        unlock: '解锁位置',
        resize: '拖动缩放（宽 / 高）',
        lockHint: '锁定后不能拖动/缩放',
        moreSessions: '个会话',
        collapseList: '收起',
        delete: '删除',
        confirmDelete: '删除？',
        changeColor: '改颜色（重要 / 紧急）',
        cancelColor: '取消改颜色',
        archiveView: '查看归档',
        backToActive: '回到待办',
        archiveTitle: '归档',
        restore: '恢复',
        archiveItem: '归档',
        archiveEmpty: '归档是空的',
        archiveEmptyHint: '归档只是藏起来，随时可以恢复',
        createdLabel: '创建于',
        doneDefault: '任务完成',
        rename: '改名（双击标题）',
        notePlaceholder: '完成结果，回车保存',
        noteLabel: '完成结果',
        confirmNote: '确认完成',
        cancelNote: '取消',
        completedAt: '完成',
        openSession: '打开这个会话',
        sessionUnknown: '未知会话',
        linkSession: '关联会话',
        relinkSession: '换一个会话',
        clearLink: '取消关联',
        noSessions: '还没有可关联的会话',
        current: '当前',
        cancelNote: '取消',
        done: '完成',
        undoDone: '标记为未完成',
        q1: '紧急且重要',
        q2: '重要不紧急',
        q3: '紧急不重要',
        q4: '都不',
        loading: '加载中',
        loadFailed: '连不上待办服务，稍后会自动重试',
        offline: '离线',
        retry: '重试',
        saveFailed: '这次没保存成功，内容还在，请再试一次',
        warning: '待办文件损坏过，已从备份重建',
      },
      en: {
        title: 'TODO',
        empty: 'No todos yet. Add one below.',
        quadrantHint: 'Four dots = importance / urgency',
        add: 'Add a todo',
        addPlaceholder: 'Add a todo',
        submit: 'Add',
        running: 'running',
        unreadLabel: 'Finished, unconfirmed',
        items: 'items',
        collapse: 'Collapse to pill',
        expand: 'Expand',
        lock: 'Lock position',
        unlock: 'Unlock position',
        resize: 'Drag to resize',
        lockHint: 'Unlock to drag or resize',
        moreSessions: 'sessions',
        collapseList: 'Collapse',
        delete: 'Delete',
        confirmDelete: 'Sure?',
        changeColor: 'Change colour (importance / urgency)',
        cancelColor: 'Cancel colour change',
        archiveView: 'Show archive',
        backToActive: 'Back to todos',
        archiveTitle: 'Archive',
        restore: 'Restore',
        archiveItem: 'Archive',
        archiveEmpty: 'The archive is empty',
        archiveEmptyHint: 'Archived items are only hidden, never deleted',
        createdLabel: 'created',
        doneDefault: 'Done',
        rename: 'Rename (double-click the title)',
        notePlaceholder: 'Result, Enter to save',
        noteLabel: 'Result',
        confirmNote: 'Complete',
        cancelNote: 'Cancel',
        completedAt: 'done',
        openSession: 'Open this session',
        sessionUnknown: 'unknown session',
        linkSession: 'Link a session',
        relinkSession: 'Change session',
        clearLink: 'Unlink',
        noSessions: 'No sessions to link yet',
        done: 'Done',
        undoDone: 'Mark as not done',
        q1: 'Urgent and important',
        q2: 'Important, not urgent',
        q3: 'Urgent, not important',
        q4: 'Neither',
        loading: 'Loading',
        loadFailed: 'Could not reach the to-do service. It retries on next focus.',
        saveFailed: 'Not saved. Your text is still here — try again.',
        warning: 'The to-do file was damaged and has been rebuilt from the backup.',
      },
    }

    /**
     * 取文案：优先宿主 locale 的 t，拿不到再退回内置词典。
     * @param props - 插槽属性。
     * @returns 单参取值函数。
     */
    function makeTranslator(props) {
      const language = typeof navigator === 'undefined' ? 'en' : String(navigator.language || 'en')
      const fallback = language.toLowerCase().indexOf('zh') === 0 ? FALLBACK.zh : FALLBACK.en
      const t = typeof props.t === 'function' ? props.t : null
      return function tr(key) {
        if (t !== null) {
          try {
            const value = t(key)
            if (typeof value === 'string' && value !== '' && value !== key) return value
          } catch {
            /* 词典缺失：走兜底 */
          }
        }
        return fallback[key] || FALLBACK.en[key] || key
      }
    }

    /** 页面挂载前缀：宿主把 UI 挂在子路径时，相对请求要带上它。 */
    function mountPrefix() {
      if (typeof document === 'undefined') return ''
      try {
        const url = new URL(document.baseURI)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
        return url.pathname.replace(/\/+$/, '')
      } catch {
        return ''
      }
    }

    /** 请求地址：挂载前缀 + 路由段。 */
    function apiPath(suffix) {
      return mountPrefix() + SEG + suffix
    }

    /** 带超时的请求：服务端挂住时不能让浮窗一直隐形等待。 */
    async function request(path, init) {
      const canAbort = typeof AbortController === 'function'
      const controller = canAbort ? new AbortController() : null
      const timer = canAbort ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null
      try {
        const response = await fetch(apiPath(path), {
          credentials: 'same-origin',
          cache: 'no-store',
          ...init,
          signal: canAbort ? controller.signal : undefined,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json()
      } finally {
        if (timer !== null) clearTimeout(timer)
      }
    }

    /** 读一次权威状态。 */
    function fetchState() {
      return request('/state', { method: 'GET', headers: { accept: 'application/json' } })
    }

    /** 写待办：返回完整新状态。 */
    function postTodo(body) {
      return request('/todo', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
    }

    /** 写界面偏好。 */
    function postUi(patch) {
      return request('/ui', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ patch }),
      })
    }

    /**
     * 已完成的沉底；同一组内按手动顺序，其次创建时间。
     * 颜色只决定长什么样，不参与排序——否则拖到别的色组里会被"弹回去"，看上去就是拖不动。
     */
    function sortItems(items) {
      return items.slice().sort((left, right) => {
        const doneDiff = (left.done === true ? 1 : 0) - (right.done === true ? 1 : 0)
        if (doneDiff !== 0) return doneDiff
        const leftOrder = typeof left.order === 'number' ? left.order : Number.MAX_SAFE_INTEGER
        const rightOrder = typeof right.order === 'number' ? right.order : Number.MAX_SAFE_INTEGER
        if (leftOrder !== rightOrder) return leftOrder - rightOrder
        return left.createdAt - right.createdAt
      })
    }

    /** 条目所属象限。 */
    function levelOf(item) {
      const important = item.importance === 'high'
      const urgent = item.urgency === 'high'
      if (important && urgent) return 'q1'
      if (important) return 'q2'
      if (urgent) return 'q3'
      return 'q4'
    }

    /** 完成时间：今天只显示时分，跨天补月-日。 */
    function formatClock(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      const date = new Date(value)
      const now = new Date()
      const pad = (n) => String(n).padStart(2, '0')
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
      return date.toDateString() === now.toDateString() ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
    }

    /** 创建时间：今天只显示时分，更早再补月-日（精确到分钟）。 */
    function formatCreated(value, lang) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      const date = new Date(value)
      const now = new Date()
      const startOfDay = (item) => new Date(item.getFullYear(), item.getMonth(), item.getDate()).getTime()
      const days = Math.round((startOfDay(date) - startOfDay(now)) / 86400000)
      const pad = (n) => String(n).padStart(2, '0')
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
      const prefix = lang === 'zh' ? '创建' : 'new'
      if (days === 0) return `${prefix} ${time}`
      return `${prefix} ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
    }

    /** 截止时间显示：今天/明天用相对词，其余用月-日。 */
    function formatDue(value, lang) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      const due = new Date(value)
      const now = new Date()
      const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
      const days = Math.round((startOfDay(due) - startOfDay(now)) / 86400000)
      const pad = (n) => String(n).padStart(2, '0')
      const time = `${pad(due.getHours())}:${pad(due.getMinutes())}`
      const zh = lang === 'zh'
      if (days === 0) return time
      if (days === 1) return `${zh ? '明天' : 'tomorrow'} ${time}`
      if (days === -1) return `${zh ? '昨天' : 'yesterday'} ${time}`
      return `${pad(due.getMonth() + 1)}-${pad(due.getDate())} ${time}`
    }

    /** 窗口顶部的原生标题栏高度（Windows 端标题栏也是拖拽区，浮窗别落进去）。 */
    function topInset() {
      if (typeof document === 'undefined') return 8
      const probe = document.querySelector('[data-windows-titlebar]')
      if (probe) {
        const value = parseFloat(getComputedStyle(probe).getPropertyValue('--dsh-windows-titlebar-height'))
        if (Number.isFinite(value) && value > 0) return value + 8
      }
      return 8
    }

    /** 浮窗所在的层：overlay 层铺满 frame，用它当坐标系。 */
    function frameBox(element) {
      const parent = element.offsetParent
      if (parent) return { w: parent.clientWidth, h: parent.clientHeight }
      return { w: window.innerWidth, h: window.innerHeight }
    }

    /** 视觉尺寸：`zoom` 是布局级缩放，用 rect 量才准。 */
    function measure(element) {
      const rect = element.getBoundingClientRect()
      return { w: rect.width, h: rect.height }
    }

    /** 夹回可视区域，避免拖出窗口、长高后出界、放大后越界。 */
    function clampToFrame(position, size, frame) {
      const minX = 6
      const minY = topInset()
      const maxX = Math.max(minX, frame.w - size.w - 6)
      const maxY = Math.max(minY, frame.h - size.h - 6)
      return {
        x: Math.round(Math.min(Math.max(position.x, minX), maxX)),
        y: Math.round(Math.min(Math.max(position.y, minY), maxY)),
      }
    }

    /** 位置只写 transform（纯平移，不参与缩放，所以不会让文字变糊）。 */
    function applyTransform(element, position) {
      element.style.transform = `translate3d(${position.x}px, ${position.y}px, 0)`
    }

    /** 量化到 0.05 一档并夹在 0.8~1.6。 */
    function quantizeScale(value) {
      const stepped = Math.round(value / SCALE_STEP) * SCALE_STEP
      return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(stepped * 100) / 100))
    }

    /** 卡片最大高度：按缩放补偿，放大后视觉高度不跟着涨（否则 1.6 倍会顶出屏幕）。 */
    function cardMaxHeight(scale) {
      return `${Math.round(62 / Math.max(scale, 0.5))}vh`
    }

    /**
     * 卡片内联样式：宽度/高度用户可拖（不固定长宽），`zoom` 只负责文字缩放。
     * @param ui - 界面偏好。
     * @param mode - 'card' | 'pill'。
     * @returns React style 对象。
     */
    function cardStyle(ui, mode) {
      if (mode === 'pill') return { zoom: ui.scale }
      const style = { zoom: ui.scale, width: `${ui.w}px` }
      if (typeof ui.h === 'number' && Number.isFinite(ui.h)) {
        style.height = `${ui.h}px`
        style.maxHeight = 'none'
      } else {
        style.maxHeight = cardMaxHeight(ui.scale)
      }
      return style
    }

    const CSS = `
.dst-root {
  position: absolute; left: 0; top: 0;
  pointer-events: auto;
  will-change: transform;
}
.dst-root[data-placed="false"] { visibility: hidden; }
.dst-card {
  position: relative;
  width: 300px; box-sizing: border-box;
  display: flex; flex-direction: column;
  max-height: 62vh; overflow: hidden;
  font: inherit; font-size: 12px; line-height: 1.45;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-overlay, #ffffff);
  border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.10));
  border-radius: 12px;
  box-shadow: 0 12px 32px -12px rgba(0,0,0,.35), 0 2px 6px rgba(0,0,0,.06);
  animation: dst-fade .16s ease-out;
}
.dst-root[data-mode="pill"] .dst-card {
  width: auto; max-width: 240px; height: 30px;
  flex-direction: row; align-items: center; gap: 7px;
  padding: 0 9px; border-radius: 999px; cursor: grab;
}
.dst-head {
  display: flex; align-items: center; gap: 5px; height: 30px;
  padding: 0 6px 0 8px; flex: 0 0 auto;
  cursor: grab; user-select: none; touch-action: none;
}
.dst-root[data-locked="true"] .dst-head,
.dst-root[data-locked="true"][data-mode="pill"] .dst-card { cursor: default; }
.dst-grip { color: var(--dsw-alias-label-secondary, #6b7480); opacity: .55; display: block; }
.dst-title {
  font-size: 10.5px; font-weight: 600; letter-spacing: .1em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary, #6b7480); flex: 0 0 auto;
}
.dst-stat {
  margin-left: auto; display: flex; align-items: center; gap: 5px;
  min-width: 0; flex: 0 1 auto; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-size: 11px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, #6b7480);
}
.dst-stat[data-busy="true"] { color: var(--dsw-alias-brand-primary, #2f7fd1); }
.dst-dot {
  width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: 0 0 auto;
  animation: dst-pulse 1.8s ease-in-out infinite;
}
.dst-btn {
  width: 20px; height: 20px; display: grid; place-items: center;
  padding: 0; border: 0; border-radius: 6px; background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7480); cursor: pointer;
  font: inherit; font-size: 12px; line-height: 1;
  position: relative;
  transition: transform .12s ease, background-color .12s ease, color .12s ease;
}
.dst-btn::after { content: ''; position: absolute; inset: -2px; }
.dst-btn:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06)); color: var(--dsw-alias-label-primary, #1f2328); }
.dst-btn:active { transform: scale(.9); }
.dst-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 1px; }
.dst-density { display: flex; gap: 2px; height: 3px; margin: 0 8px 6px; flex: 0 0 auto; }
.dst-density > i { display: block; border-radius: 2px; min-width: 2px; transition: flex-grow .2s ease; }
.dst-density > i[data-q="q1"] { background: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-density > i[data-q="q2"] { background: var(--dsw-alias-state-success-primary, #2f9e63); }
.dst-density > i[data-q="q3"] { background: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-density > i[data-q="q4"] { background: var(--dsw-alias-state-idle-primary, #a6aeb8); }
.dst-list {
  list-style: none; margin: 0; padding: 0 4px 2px;
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  overscroll-behavior: contain; scrollbar-width: thin;
}
.dst-item {
  position: relative; display: flex; flex-direction: column;
  padding: 6px 6px 6px 9px; border-radius: 7px;
  animation: dst-item-in .16s ease-out;
  transition: background-color .12s ease, opacity .15s ease;
  touch-action: pan-y;
  user-select: none;
}
.dst-item + .dst-item { margin-top: 2px; }
.dst-row { display: flex; align-items: center; gap: 7px; min-height: 22px; }
.dst-item::before {
  content: ''; position: absolute; left: 1px; top: 6px; bottom: 6px;
  width: 3px; border-radius: 2px; background: var(--dst-c);
}
.dst-item[data-q="q1"] { --dst-c: var(--dsw-alias-state-error-primary, #d1453b); margin-left: 0; }
.dst-item[data-q="q2"] { --dst-c: var(--dsw-alias-state-success-primary, #2f9e63); margin-left: 5px; }
.dst-item[data-q="q3"] { --dst-c: var(--dsw-alias-state-warn-primary, #e0a400); margin-left: 10px; }
.dst-item[data-q="q4"] { --dst-c: var(--dsw-alias-state-idle-primary, #a6aeb8); margin-left: 14px; opacity: .72; }
.dst-item:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05)); }
.dst-item[data-ghost="true"] {
  opacity: .55;
  outline: 1.5px dashed var(--dsw-alias-brand-primary, #2f7fd1);
  outline-offset: -1px;
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.04));
}
.dst-item[data-ghost="true"] .dst-text { color: var(--dsw-alias-label-secondary, #6b7480); }
.dst-item[data-ghost="true"] .dst-check,
.dst-item[data-ghost="true"] .dst-color-btn,
.dst-item[data-ghost="true"] .dst-del,
.dst-item[data-ghost="true"] .dst-link-one,
.dst-item[data-ghost="true"] .dst-archive-one,
.dst-item[data-ghost="true"] .dst-created,
.dst-item[data-ghost="true"] .dst-due { visibility: hidden; }
.dst-check {
  width: 14px; height: 14px; flex: 0 0 auto; padding: 0;
  position: relative; display: grid; place-items: center;
  border: 1.5px solid var(--dsw-alias-border-l2, #c4ccd4); border-radius: 50%;
  background: transparent; color: var(--dsw-alias-bg-overlay, #ffffff); cursor: pointer;
  transition: transform .12s ease, background-color .15s ease, border-color .15s ease;
}
.dst-check::after { content: ''; position: absolute; inset: -5px; }
.dst-check:hover { border-color: var(--dsw-alias-label-secondary, #6b7480); }
.dst-check:active { transform: scale(.82); }
.dst-check[data-done="true"] {
  background: var(--dsw-alias-label-primary, #1f2328);
  border-color: transparent;
  animation: dst-pop .18s ease-out;
}
.dst-check:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 2px; }
.dst-text {
  flex: 1 1 auto; min-width: 0; font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dst-edit {
  flex: 1 1 auto; min-width: 0; height: 20px; padding: 0 5px;
  border-radius: 5px; border: 1px solid var(--dsw-alias-brand-primary, #2f7fd1);
  background: var(--dsw-alias-bg-overlay, #fff);
  color: inherit; font: inherit; font-size: 12px; outline: none;
  user-select: text;
}
.dst-item[data-q="q1"] .dst-text { font-weight: 600; }
.dst-item[data-done="true"] .dst-text { text-decoration: line-through; opacity: .55; }
.dst-due {
  flex: 0 0 auto; font-size: 10.5px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, #6b7480);
}
.dst-due[data-overdue="true"] { color: var(--dsw-alias-state-error-primary, #d1453b); font-weight: 600; }
.dst-color-btn {
  width: 12px; height: 12px; flex: 0 0 auto; padding: 0;
  border: 0; border-radius: 50%; background: var(--dst-c);
  cursor: pointer; position: relative; opacity: .8;
  transition: transform .12s ease, opacity .12s ease;
}
.dst-color-btn::after { content: ''; position: absolute; inset: -4px; }
.dst-color-btn:hover { opacity: 1; transform: scale(1.2); }
.dst-color-btn:active { transform: scale(.9); }
.dst-color-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 2px; }
.dst-color-btn[data-q="q1"] { --dst-c: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-color-btn[data-q="q2"] { --dst-c: var(--dsw-alias-state-success-primary, #2f9e63); }
.dst-color-btn[data-q="q3"] { --dst-c: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-color-btn[data-q="q4"] { --dst-c: var(--dsw-alias-state-idle-primary, #a6aeb8); }
.dst-colors {
  display: flex; align-items: center; gap: 12px;
  max-height: 0; opacity: 0; overflow: hidden;
  padding-left: 21px;
  transition: max-height .18s ease, opacity .18s ease, margin-top .18s ease;
}
.dst-colors[data-open="true"] {
  max-height: 34px; opacity: 1;
  margin-top: 6px; padding-bottom: 3px;
}
.dst-color-opt {
  width: 14px; height: 14px; padding: 0; border: 0; border-radius: 50%;
  background: var(--dst-c); cursor: pointer; position: relative;
  opacity: .5; transition: transform .12s ease, opacity .12s ease, box-shadow .12s ease;
}
.dst-color-opt::after { content: ''; position: absolute; inset: -6px; }
.dst-color-opt:hover { opacity: 1; transform: scale(1.12); }
.dst-color-opt[data-active="true"] {
  opacity: 1;
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-overlay, #fff), 0 0 0 3.5px var(--dst-c);
}
.dst-color-opt:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 3px; }
.dst-color-opt[data-q="q1"] { --dst-c: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-color-opt[data-q="q2"] { --dst-c: var(--dsw-alias-state-success-primary, #2f9e63); }
.dst-color-opt[data-q="q3"] { --dst-c: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-color-opt[data-q="q4"] { --dst-c: var(--dsw-alias-state-idle-primary, #a6aeb8); }
.dst-color-cancel { color: var(--dsw-alias-brand-primary, #2f7fd1); font-size: 13px; }
.dst-active { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.08)); color: var(--dsw-alias-label-primary, #1f2328); }
.dst-created {
  flex: 0 0 auto; font-size: 10px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, #6b7480); opacity: .62;
}
.dst-restore {
  width: auto; height: 20px; padding: 0 6px; flex: 0 0 auto;
  border-radius: 5px; border: 0; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06));
  color: var(--dsw-alias-label-secondary, #6b7480); font: inherit; font-size: 10.5px;
  cursor: pointer; transition: color .12s ease, background-color .12s ease;
}
.dst-restore:hover { color: var(--dsw-alias-brand-primary, #2f7fd1); }
.dst-item[data-archived="true"] .dst-text { opacity: .8; }
.dst-sub {
  display: flex; align-items: center; gap: 8px; min-width: 0;
  margin-top: 2px; padding-left: 21px;
  font-size: 10.5px; color: var(--dsw-alias-label-secondary, #6b7480);
}
.dst-note-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dst-done-time { flex: 0 0 auto; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dst-session {
  flex: 0 1 auto; max-width: 46%; min-width: 0; display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 7px 1px 5px; border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.10));
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
  color: var(--dsw-alias-label-secondary, #6b7480); font: inherit; font-size: 10px;
  cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  transition: color .12s ease, background-color .12s ease, border-color .12s ease;
}
.dst-session:hover {
  color: var(--dsw-alias-brand-primary, #2f7fd1);
  border-color: var(--dsw-alias-brand-primary, #2f7fd1);
  background: var(--dsw-alias-bg-overlay, #ffffff);
}
.dst-session > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dst-session > svg { flex: 0 0 auto; opacity: .7; }
.dst-session[data-busy="true"] { opacity: .55; pointer-events: none; }
.dst-session[data-busy="true"] > svg { animation: dst-pulse 1.2s ease-in-out infinite; }
.dst-session:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 1px; }
.dst-complete {
  display: flex; align-items: center; gap: 5px;
  max-height: 0; opacity: 0; overflow: hidden;
  padding-left: 21px;
  transition: max-height .18s ease, opacity .18s ease, margin-top .18s ease;
}
.dst-complete[data-open="true"] { max-height: 36px; opacity: 1; margin-top: 6px; padding-bottom: 2px; }
.dst-complete-input {
  flex: 1 1 auto; min-width: 0; height: 22px; padding: 0 6px;
  border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.10));
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
  color: inherit; font: inherit; font-size: 11.5px; outline: none;
  transition: border-color .14s ease, background-color .14s ease;
}
.dst-complete-input:focus { border-color: var(--dsw-alias-brand-primary, #2f7fd1); background: var(--dsw-alias-bg-overlay, #fff); }
.dst-picker {
  position: absolute; inset: 0; z-index: 3;
  display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-overlay, #ffffff);
  border-radius: 12px;
  animation: dst-fade .14s ease-out;
}
.dst-picker-head {
  display: flex; align-items: center; gap: 6px; flex: 0 0 auto;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
}
.dst-picker-title { font-size: 11px; font-weight: 600; flex: 0 0 auto; color: var(--dsw-alias-label-primary, #1f2328); }
.dst-picker-sub {
  flex: 1 1 auto; min-width: 0; font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #6b7480);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dst-picker-list {
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  padding: 4px 6px; display: flex; flex-direction: column; gap: 2px;
  scrollbar-width: thin;
}
.dst-pick {
  display: flex; align-items: center; gap: 6px; flex: 0 0 auto;
  width: 100%; text-align: left;
  border: 0; background: transparent; border-radius: 6px;
  padding: 5px 6px; font: inherit; font-size: 11.5px;
  color: var(--dsw-alias-label-primary, #1f2328); cursor: pointer;
  transition: background-color .12s ease, color .12s ease;
}
.dst-pick:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06)); }
.dst-pick[data-active="true"] { color: var(--dsw-alias-brand-primary, #2f7fd1); font-weight: 600; }
.dst-pick > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dst-pick-meta { flex: 0 0 auto; font-size: 10px; color: var(--dsw-alias-label-secondary, #6b7480); }
.dst-picker-foot {
  display: flex; align-items: center; gap: 6px; flex: 0 0 auto;
  padding: 6px 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
}
.dst-picker-btn {
  height: 22px; padding: 0 8px; border-radius: 6px; border: 0;
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06));
  color: var(--dsw-alias-label-secondary, #6b7480);
  font: inherit; font-size: 11px; cursor: pointer;
  transition: color .12s ease, background-color .12s ease;
}
.dst-picker-btn:hover { color: var(--dsw-alias-label-primary, #1f2328); }
.dst-picker-btn[data-kind="clear"] { color: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-picker-btn[data-kind="clear"]:hover { color: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-link-one { opacity: 0; pointer-events: none; transition: opacity .12s ease-out; }
@media (hover: hover) {
  .dst-item:hover .dst-link-one, .dst-item:focus-within .dst-link-one { opacity: .75; pointer-events: auto; }
}
@media (hover: none) {
  .dst-link-one { opacity: .55; pointer-events: auto; }
}
.dst-archive-one { opacity: 0; pointer-events: none; transition: opacity .12s ease-out; font-size: 11px; }
@media (hover: hover) {
  .dst-item:hover .dst-archive-one, .dst-item:focus-within .dst-archive-one { opacity: .75; pointer-events: auto; }
}
@media (hover: none) {
  .dst-archive-one { opacity: .55; pointer-events: auto; }
}
.dst-del { opacity: 0; pointer-events: none; transition: opacity .12s ease-out; }
.dst-del[data-confirm="true"] {
  opacity: 1; pointer-events: auto; width: auto; padding: 0 5px;
  background: var(--dsw-alias-state-error-primary, #d1453b); color: #ffffff;
  font-size: 10.5px; border-radius: 5px;
}
.dst-del[data-confirm="true"]:hover { background: var(--dsw-alias-state-error-primary, #d1453b); color: #ffffff; }
@media (hover: hover) {
  .dst-item:hover .dst-del, .dst-item:focus-within .dst-del { opacity: 1; pointer-events: auto; }
}
@media (hover: none) {
  .dst-del { opacity: .55; pointer-events: auto; }
}
.dst-empty {
  padding: 14px 10px 16px; text-align: center;
  color: var(--dsw-alias-label-secondary, #6b7480); font-size: 11.5px;
}
.dst-empty small { display: block; margin-top: 3px; font-size: 10.5px; opacity: .8; }
.dst-offline { color: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-offline .dst-picker-btn { display: block; margin: 6px auto 0; }
.dst-watch {
  display: flex; flex-direction: column; gap: 2px; flex: 0 0 auto;
  padding: 4px 9px 5px;
  max-height: 112px; overflow-y: auto; scrollbar-width: thin;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
  animation: dst-fade .18s ease-out;
}
.dst-watch-row {
  display: flex; align-items: center; gap: 6px; min-width: 0;
  font-size: 10.5px; color: var(--dsw-alias-label-secondary, #6b7480);
}
.dst-watch-more {
  border: 0; background: transparent; padding: 1px 0; margin: 0;
  font: inherit; font-size: 10.5px; text-align: left; cursor: pointer;
  color: var(--dsw-alias-label-secondary, #6b7480); opacity: .85;
}
.dst-watch-more:hover { color: var(--dsw-alias-brand-primary, #2f7fd1); opacity: 1; }
.dst-watch-more:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 1px; }
.dst-watch-row[data-kind="running"] { color: var(--dsw-alias-brand-primary, #2f7fd1); }
.dst-watch-row > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dst-watch-row > b { font-weight: 600; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.dst-mark {
  width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto;
  background: var(--dsw-alias-state-success-primary, #2f9e63);
}
.dst-add {
  display: flex; align-items: center; gap: 6px; flex: 0 0 auto;
  padding: 7px 20px 8px 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
}
.dst-field {
  flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 5px;
  padding: 4px 8px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
  border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.10));
  transition: border-color .14s ease, box-shadow .14s ease, background-color .14s ease;
}
.dst-field:focus-within {
  border-color: var(--dsw-alias-brand-primary, #2f7fd1);
  background: var(--dsw-alias-bg-overlay, #ffffff);
}
.dst-plus { color: var(--dsw-alias-label-secondary, #6b7480); font-size: 12px; line-height: 1; flex: 0 0 auto; }
.dst-input {
  flex: 1 1 auto; min-width: 0; padding: 1px 0;
  border: 0; background: transparent; color: inherit;
  font: inherit; font-size: 12px; outline: none;
}
.dst-input::placeholder { color: var(--dsw-alias-label-secondary, #6b7480); }
.dst-qpick { display: flex; gap: 7px; flex: 0 0 auto; }
.dst-qdot {
  width: 9px; height: 9px; padding: 0; border: 0; border-radius: 50%;
  background: var(--dst-c); opacity: .4; cursor: pointer; position: relative;
  transition: transform .12s ease, opacity .12s ease, box-shadow .12s ease;
}
.dst-qdot::after { content: ''; position: absolute; inset: -5px; }
.dst-qdot[data-q="q1"] { --dst-c: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-qdot[data-q="q2"] { --dst-c: var(--dsw-alias-state-success-primary, #2f9e63); }
.dst-qdot[data-q="q3"] { --dst-c: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-qdot[data-q="q4"] { --dst-c: var(--dsw-alias-state-idle-primary, #a6aeb8); }
.dst-qdot:hover { opacity: .8; }
.dst-qdot:active { transform: scale(.85); }
.dst-qdot[data-on="true"] {
  opacity: 1;
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-overlay, #fff), 0 0 0 3.5px var(--dst-c);
}
.dst-qdot:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f7fd1); outline-offset: 3px; }
.dst-submit {
  width: auto; padding: 0 7px; height: 22px;
  border-radius: 6px;
  font-size: 11px; color: var(--dsw-alias-brand-primary, #2f7fd1);
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06));
  opacity: .4; pointer-events: none;
}
.dst-submit[data-ready="true"] { opacity: 1; pointer-events: auto; }
.dst-submit[data-ready="true"]:hover { color: var(--dsw-alias-bg-overlay, #fff); background: var(--dsw-alias-brand-primary, #2f7fd1); }
.dst-add[data-saving="true"] .dst-field { opacity: .55; }
.dst-note {
  flex: 0 0 auto; padding: 4px 10px; font-size: 10.5px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
  animation: dst-fade .18s ease-out;
}
.dst-note[data-kind="warning"] { color: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-note[data-kind="error"] { color: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-resize {
  position: absolute; right: 3px; bottom: 3px;
  width: 10px; height: 10px;
  cursor: nwse-resize; touch-action: none;
  color: var(--dsw-alias-label-secondary, #6b7480); opacity: .5;
}
.dst-resize:hover, .dst-resize:active { opacity: .95; color: var(--dsw-alias-brand-primary, #2f7fd1); }
.dst-resize::after { content: ''; position: absolute; inset: -6px; }
.dst-root[data-locked="true"] .dst-resize { display: none; }
.dst-resize-bar { position: absolute; right: 1px; bottom: 1px; }
.dst-pill-bars { display: flex; gap: 2px; width: 34px; height: 10px; align-items: stretch; flex: 0 0 auto; }
.dst-pill-bars > i { flex: 1 1 0; border-radius: 2px; min-width: 2px; }
.dst-pill-bars > i[data-q="q1"] { background: var(--dsw-alias-state-error-primary, #d1453b); }
.dst-pill-bars > i[data-q="q2"] { background: var(--dsw-alias-state-success-primary, #2f9e63); }
.dst-pill-bars > i[data-q="q3"] { background: var(--dsw-alias-state-warn-primary, #e0a400); }
.dst-pill-bars > i[data-q="q4"] { background: var(--dsw-alias-state-idle-primary, #a6aeb8); }
.dst-pill-num { font-size: 11.5px; font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }
.dst-pill-run { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--dsw-alias-brand-primary, #2f7fd1); font-variant-numeric: tabular-nums; }
.dst-pill-chev { color: var(--dsw-alias-label-secondary, #6b7480); opacity: .6; display: block; }
@keyframes dst-fade { from { opacity: 0; } }
@keyframes dst-item-in { from { opacity: 0; transform: translateY(3px); } }
@keyframes dst-pulse { 0%, 100% { opacity: .35; transform: scale(.85); } 50% { opacity: 1; transform: scale(1); } }
@keyframes dst-pop { 0% { transform: scale(.75); } 60% { transform: scale(1.12); } 100% { transform: scale(1); } }
@media (prefers-reduced-motion: reduce) {
  .dst-card, .dst-item, .dst-dot, .dst-watch, .dst-note, .dst-check { animation: none !important; }
  .dst-btn, .dst-check, .dst-qdot, .dst-item, .dst-field, .dst-del, .dst-density > i, .dst-colors, .dst-color-btn, .dst-color-opt { transition: none; }
}
`

    /** 竖向握把图标。 */
    function GripIcon() {
      return h(
        'svg',
        { className: 'dst-grip', width: 10, height: 14, viewBox: '0 0 10 14', 'aria-hidden': true },
        [3, 7, 11].flatMap((cy) =>
          [3, 7].map((cx) => h('circle', { key: `${cx}-${cy}`, cx, cy, r: 1.1, fill: 'currentColor' })),
        ),
      )
    }

    /** 对勾图标。 */
    function CheckIcon() {
      return h(
        'svg',
        { width: 9, height: 9, viewBox: '0 0 10 10', 'aria-hidden': true },
        h('path', { d: 'M1.6 5.2 3.9 7.4 8.4 2.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    /** 展开箭头（药丸右侧，提示"点得开"）。 */
    function ChevronIcon() {
      return h(
        'svg',
        { className: 'dst-pill-chev', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': true },
        h('path', { d: 'M3.4 1.8 6.6 5 3.4 8.2', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    /** 右下角的缩放握把（两条斜线）。 */
    function ResizeIcon() {
      return h(
        'svg',
        { className: 'dst-resize-bar', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': true },
        [
          h('path', { key: 'a', d: 'M9 3 3 9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
          h('path', { key: 'b', d: 'M9 6.4 6.4 9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        ],
      )
    }

    /** 归档盒图标：一条横盖 + 下面的盒子。 */
    function ArchiveIcon() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 14 14', 'aria-hidden': true },
        h('path', {
          d: 'M1.8 4.6h10.4M3 4.6v6.2a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.6M5.6 7.4h2.8',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    /** 关联会话图标：两个扣在一起的环。 */
    function LinkIcon() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 14 14', 'aria-hidden': true },
        h('path', {
          d: 'M5.7 8.3a2.4 2.4 0 0 0 3.4 0l1.5-1.5a2.4 2.4 0 0 0-3.4-3.4l-.7.7',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M8.3 5.7a2.4 2.4 0 0 0-3.4 0L3.4 7.2a2.4 2.4 0 0 0 3.4 3.4l.7-.7',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
      )
    }

    /** 锁 / 解锁图标（比 emoji 更贴主题色，也不受系统字体影响）。 */
    function LockIcon({ locked }) {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 14 14', 'aria-hidden': true },
        h('rect', { x: 3.2, y: 6.4, width: 7.6, height: 5.6, rx: 1.4, fill: 'currentColor' }),
        locked
          ? h('path', { d: 'M5 6.4V4.9a2 2 0 0 1 4 0v1.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 })
          : h('path', { d: 'M5 6.4V4.9a2 2 0 0 1 3.9-.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      )
    }

    /**
     * 浮窗本体。
     * @param props - 插槽属性（含框架提供的 useSessionStatus / useSessions 与 locale 的 t）。
     */
    function TodoFloat(props) {
      const tr = useMemo(() => makeTranslator(props), [props])
      const lang = useMemo(() => {
        const language = typeof navigator === 'undefined' ? 'en' : String(navigator.language || 'en')
        return language.toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en'
      }, [])

      const [state, setState] = useState({ items: [], ui: { ...UI_DEFAULT }, warning: null })
      const [, setTick] = useState(0)
      const [ready, setReady] = useState(false)
      const [placed, setPlaced] = useState(false)
      const [failure, setFailure] = useState(null)
      const [draft, setDraft] = useState('')
      const [draftQ, setDraftQ] = useState('q2')
      const [busy, setBusy] = useState(false)
      const [dragId, setDragId] = useState(null)
      const [dropBefore, setDropBefore] = useState(null)
      const [confirmId, setConfirmId] = useState(null)
      const [watchExpanded, setWatchExpanded] = useState(false)
      const [colorFor, setColorFor] = useState(null)
      const [archivedView, setArchivedView] = useState(false)
      const [completeFor, setCompleteFor] = useState(null)
      const [completeDraft, setCompleteDraft] = useState('')
      const [linkFor, setLinkFor] = useState(null)
      /** 松手后到服务端回包之前，先用这份顺序顶着，免得列表闪回旧顺序再跳回来。 */
      const [pendingOrder, setPendingOrder] = useState(null)
      const [editingId, setEditingId] = useState(null)
      const [editDraft, setEditDraft] = useState('')
      /** 正在预载/切换的会话（对应的条目 id），用来给会话标签一个"打开中"的反馈。 */
      const [openingId, setOpeningId] = useState(null)

      const rootRef = useRef(null)
      const cardRef = useRef(null)
      const listRef = useRef(null)
      const posRef = useRef({ x: 0, y: 0 })
      const scaleRef = useRef(1)
      const placedRef = useRef(false)
      const uiTimer = useRef(null)
      const uiPending = useRef({})
      const lastRefresh = useRef(0)
      const alive = useRef(true)
      const writeSeq = useRef(0)
      const confirmTimer = useRef(null)
      const inputRef = useRef(null)
      const completeInputRef = useRef(null)
      const editInputRef = useRef(null)

      const ui = state.ui
      const mode = ui.mode === 'pill' ? 'pill' : 'card'
      const locked = ui.locked === true
      const openSession = typeof props.openSession === 'function' ? props.openSession : null

      /** 合并界面偏好到本地状态。 */
      const mergeUi = useCallback((patch) => {
        setState((previous) => ({ ...previous, ui: { ...previous.ui, ...patch } }))
      }, [])

      /** 把界面偏好排队写盘（拖动结束/缩放这类高频操作合流）。 */
      const queueUiSave = useCallback((patch) => {
        uiPending.current = { ...uiPending.current, ...patch }
        if (uiTimer.current !== null) clearTimeout(uiTimer.current)
        uiTimer.current = setTimeout(() => {
          uiTimer.current = null
          const body = uiPending.current
          uiPending.current = {}
          postUi(body).catch(() => {})
        }, 300)
      }, [])

      /** 写操作：成功后用服务端返回的权威清单覆盖本地；界面偏好以本地为准。 */
      const mutate = useCallback(async (body) => {
        const seq = writeSeq.current + 1
        writeSeq.current = seq
        setBusy(true)
        try {
          const result = await postTodo(body)
          if (!alive.current || seq !== writeSeq.current) return false
          if (!result || result.ok === false) {
            setFailure('save')
            return false
          }
          /* 只取清单与告警；ui 由本窗口独占写入，接受服务端旧值会把位置拉回去。 */
          setState((previous) => ({
            items: sortItems(Array.isArray(result.items) ? result.items : previous.items),
            ui: previous.ui,
            warning: result.warning || null,
          }))
          setFailure(null)
          return true
        } catch {
          if (alive.current && seq === writeSeq.current) setFailure('save')
          return false
        } finally {
          if (alive.current && seq === writeSeq.current) setBusy(false)
        }
      }, [])

      /** 拉一次权威状态（首次 / 窗口激活 / 有会话跑完）。 */
      const refresh = useCallback((force) => {
        const now = Date.now()
        if (!force && now - lastRefresh.current < 1000) return
        lastRefresh.current = now
        fetchState()
          .then((result) => {
            if (!alive.current) return
            if (!result || result.ok === false) {
              setFailure('load')
              setReady(true)
              return
            }
            setState((previous) => ({
              items: sortItems(Array.isArray(result.items) ? result.items : []),
              /* 首次挂载采用服务端偏好；之后本地是 ui 的唯一作者。 */
              ui: previous.items.length === 0 && !placedRef.current
                ? { ...UI_DEFAULT, ...(result.ui || {}) }
                : previous.ui,
              warning: result.warning || null,
            }))
            setReady(true)
            setFailure(null)
          })
          .catch(() => {
            if (!alive.current) return
            setFailure('load')
            setReady(true)
          })
      }, [])

      // 挂载：拉一次数据；卸载时清掉所有挂起的写入与定时器。
      useEffect(() => {
        alive.current = true
        refresh(true)
        return () => {
          alive.current = false
          if (uiTimer.current !== null) clearTimeout(uiTimer.current)
          if (confirmTimer.current !== null) clearTimeout(confirmTimer.current)
        }
      }, [refresh])

      // 窗口重新可见 / 聚焦时对一次账（节流 1s，不轮询）。
      useEffect(() => {
        const onFocus = () => {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') refresh(false)
        }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onFocus)
        return () => {
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onFocus)
        }
      }, [refresh])

      // 忙闲：框架直推，不轮询。会话数下降 = 有活干完了 → 顺手对一次账（AI 可能刚加了待办）。
      const statusHook = props.useSessionStatus
      const statusSnapshot = typeof statusHook === 'function' ? statusHook((snapshot) => snapshot) : null
      const sessionsHook = props.useSessions
      const sessionById = typeof sessionsHook === 'function' ? sessionsHook((snapshot) => snapshot.byId) : null

      /** 正在跑 + 跑完未确认的**主会话**（在跑优先、越新越前；子代理会话一律不列）。 */
      const watchRows = useMemo(() => {
        if (statusSnapshot === null && sessionById === null) return []
        const rows = []
        const seen = new Set()
        const titleOf = (sessionId, summary) => {
          if (summary === undefined || summary === null) return String(sessionId)
          return summary.displayTitle || summary.title || String(sessionId)
        }
        /** 子代理会话不算"我干过的活"：它的父会话已经代表了那件事。 */
        const isChild = (summary) => summary !== undefined && summary !== null && summary.origin === 'subagent'
        if (statusSnapshot !== null) {
          statusSnapshot.forEach((entry, sessionId) => {
            if (!entry) return
            const running = entry.running === true
            const unread = entry.completionUnread === true
            if (!running && !unread) return
            const summary = sessionById === null ? undefined : sessionById[sessionId]
            if (isChild(summary)) return
            seen.add(String(sessionId))
            rows.push({
              id: String(sessionId),
              title: titleOf(sessionId, summary),
              running,
              updatedAt: summary ? summary.updatedAt : 0,
            })
          })
        }
        if (sessionById !== null) {
          for (const key of Object.keys(sessionById)) {
            if (seen.has(key)) continue
            const summary = sessionById[key]
            if (!summary || summary.running !== true || isChild(summary)) continue
            rows.push({
              id: key,
              title: titleOf(key, summary),
              running: true,
              updatedAt: summary.updatedAt || 0,
            })
          }
        }
        rows.sort((left, right) => {
          if (left.running !== right.running) return left.running ? -1 : 1
          return right.updatedAt - left.updatedAt
        })
        return rows
      }, [statusSnapshot, sessionById])

      /** 头部计数与列表同源，避免"1 正在跑"和列表里三行对不上。 */
      const runningCount = useMemo(() => watchRows.reduce((sum, row) => (row.running ? sum + 1 : sum), 0), [watchRows])

      /** 可绑定会话的选择项：主会话，最近更新在前（子代理不参与）。 */
      const linkOptions = useMemo(() => {
        if (sessionById === null) return []
        const rows = []
        for (const key of Object.keys(sessionById)) {
          const summary = sessionById[key]
          if (!summary || summary.origin === 'subagent') continue
          rows.push({ id: key, title: summary.displayTitle || summary.title || key, updatedAt: summary.updatedAt || 0 })
        }
        rows.sort((left, right) => right.updatedAt - left.updatedAt)
        return rows.slice(0, 12)
      }, [sessionById])

      const previousRunning = useRef(0)
      useEffect(() => {
        if (runningCount < previousRunning.current) refresh(false)
        previousRunning.current = runningCount
      }, [runningCount, refresh])

      // 新会话出现（宿主会在新会话时自动建一条待办）→ 对一次账，让新待办尽快出现。
      const sessionCount = sessionById === null ? 0 : Object.keys(sessionById).length
      const previousSessionCount = useRef(0)
      useEffect(() => {
        if (sessionCount > previousSessionCount.current) refresh(false)
        previousSessionCount.current = sessionCount
      }, [sessionCount, refresh])

      // 展开状态下每分钟走一格，保证"已逾期"不会一直是旧结论。
      useEffect(() => {
        if (mode !== 'card') return undefined
        const timer = setInterval(() => setTick((value) => value + 1), 60000)
        return () => clearInterval(timer)
      }, [mode])

      // 首次定位 + 缩放/形态变化后重新夹回可视区。
      useEffect(() => {
        const element = rootRef.current
        if (!ready || !element) return
        scaleRef.current = ui.scale
        const size = measure(element)
        const frame = frameBox(element)
        const fallbackPosition = { x: frame.w - size.w - 20, y: frame.h - size.h - 20 }
        const unsaved = ui.x === null || ui.y === null
        const stored = unsaved ? fallbackPosition : { x: ui.x, y: ui.y }
        posRef.current = clampToFrame(stored, size, frame)
        applyTransform(element, posRef.current)
        placedRef.current = true
        setPlaced(true)
        // 第一次落位也要记住：否则「收起 → 再展开」会跳回默认角落。
        if (unsaved) {
          mergeUi(posRef.current)
          queueUiSave(posRef.current)
        }
      }, [ready, ui.scale, ui.mode, ui.x, ui.y, mergeUi, queueUiSave])

      // 卡片长高/变矮时重新夹回可视区：否则多加几条，添加行会掉到窗口外。
      // 这里只夹取、不写盘——用户没拖过，就不该产生一次"位置变更"。
      useEffect(() => {
        const element = rootRef.current
        if (!element || typeof ResizeObserver !== 'function') return undefined
        const observer = new ResizeObserver(() => {
          if (!placedRef.current) return
          const next = clampToFrame(posRef.current, measure(element), frameBox(element))
          if (next.x === posRef.current.x && next.y === posRef.current.y) return
          posRef.current = next
          applyTransform(element, next)
        })
        observer.observe(element)
        return () => observer.disconnect()
      }, [])

      // 窗口尺寸变化：把浮窗夹回可视区。
      useEffect(() => {
        const onResize = () => {
          const element = rootRef.current
          if (!element) return
          posRef.current = clampToFrame(posRef.current, measure(element), frameBox(element))
          applyTransform(element, posRef.current)
        }
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [])

      // Ctrl + 滚轮缩放（键盘/触控板用户的备用入口；主入口是右下角握把）。
      useEffect(() => {
        const element = rootRef.current
        if (!element) return undefined
        const onWheel = (event) => {
          if (!event.ctrlKey && !event.metaKey) return
          event.preventDefault()
          const next = quantizeScale(scaleRef.current + (event.deltaY < 0 ? SCALE_STEP : -SCALE_STEP))
          if (next === scaleRef.current) return
          mergeUi({ scale: next })
          queueUiSave({ scale: next })
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
      }, [mergeUi, queueUiSave])

      // 颜色面板 / 完成结果框 / 会话选择：点别处或按 Esc 就收起（默认取消）。
      useEffect(() => {
        if (colorFor === null && completeFor === null && linkFor === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target !== null && target !== undefined && typeof target.closest === 'function') {
            if (target.closest('[data-color-ui]') !== null) return
            if (target.closest('[data-complete-ui]') !== null) return
            if (target.closest('[data-link-ui]') !== null) return
          }
          setColorFor(null)
          setCompleteFor(null)
          setLinkFor(null)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            setColorFor(null)
            setCompleteFor(null)
            setLinkFor(null)
          }
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [colorFor, completeFor, linkFor])

      // 完成结果框一出现就把光标放进去，默认文字全选，直接打字就能覆盖。
      useEffect(() => {
        if (completeFor === null) return
        const element = completeInputRef.current
        if (element === null || typeof element.focus !== 'function') return
        element.focus()
        if (typeof element.select === 'function') element.select()
      }, [completeFor])

      /** 整体拖动：直接写 transform，不走 state。 */
      const startDrag = useCallback(
        (event) => {
          if (event.button !== 0) return
          if (event.target && event.target.closest && event.target.closest('button, input, a, [data-resize]')) return
          const element = rootRef.current
          if (!element) return
          /* 锁定时不移动，但仍然允许「点药丸展开」这条动作走完。 */
          const canMove = !locked
          const base = { x: posRef.current.x, y: posRef.current.y }
          const origin = { x: event.clientX, y: event.clientY }
          let moved = false
          event.preventDefault()
          const onMove = (moveEvent) => {
            const dx = moveEvent.clientX - origin.x
            const dy = moveEvent.clientY - origin.y
            if (!moved) {
              if (Math.abs(dx) + Math.abs(dy) < 3) return
              moved = true
            }
            if (!canMove) return
            posRef.current = clampToFrame({ x: base.x + dx, y: base.y + dy }, measure(element), frameBox(element))
            applyTransform(element, posRef.current)
          }
          const onEnd = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onEnd)
            window.removeEventListener('pointercancel', onEnd)
            if (!moved) {
              if (mode === 'pill') {
                mergeUi({ mode: 'card' })
                queueUiSave({ mode: 'card' })
              }
              return
            }
            if (!canMove) return
            mergeUi(posRef.current)
            queueUiSave(posRef.current)
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onEnd)
          window.addEventListener('pointercancel', onEnd)
        },
        [locked, mode, mergeUi, queueUiSave],
      )

      /** 收起 / 展开。 */
      const toggleMode = useCallback(() => {
        const next = mode === 'card' ? 'pill' : 'card'
        mergeUi({ mode: next })
        queueUiSave({ mode: next })
      }, [mode, mergeUi, queueUiSave])

      /** 锁定 / 解锁位置。 */
      const toggleLock = useCallback(() => {
        const next = !locked
        mergeUi({ locked: next })
        queueUiSave({ locked: next })
      }, [locked, mergeUi, queueUiSave])

      /** 新建一条：成功才清空草稿，失败保留用户输入。 */
      const submitDraft = useCallback(
        async (event) => {
          event.preventDefault()
          const title = draft.trim()
          if (title === '' || busy) return
          const axis = LEVEL_AXIS[draftQ] || LEVEL_AXIS.q2
          const ok = await mutate({ op: 'add', title, importance: axis.importance, urgency: axis.urgency })
          if (!ok) return
          setDraft('')
          const element = inputRef.current
          if (element && typeof element.focus === 'function') element.focus()
        },
        [draft, busy, draftQ, mutate],
      )

      /** 删除：点第一下进确认态，点第二下才真删。 */
      const askDelete = useCallback(
        (item) => {
          if (confirmId === item.id) {
            if (confirmTimer.current !== null) clearTimeout(confirmTimer.current)
            confirmTimer.current = null
            setConfirmId(null)
            mutate({ op: 'remove', id: item.id })
            return
          }
          setConfirmId(item.id)
          if (confirmTimer.current !== null) clearTimeout(confirmTimer.current)
          confirmTimer.current = setTimeout(() => {
            confirmTimer.current = null
            setConfirmId(null)
          }, 2600)
        },
        [confirmId, mutate],
      )

      /** 选颜色 = 改这个条目的重要/紧急，跟拖动完全分开。 */
      const pickColor = useCallback(
        (item, level) => {
          setColorFor(null)
          if (level === levelOf(item)) return
          const axis = LEVEL_AXIS[level]
          if (axis === undefined) return
          mutate({ op: 'update', id: item.id, patch: { importance: axis.importance, urgency: axis.urgency } })
        },
        [mutate],
      )

      /** 双击标题进入改名。 */
      const startEdit = useCallback((item) => {
        setColorFor(null)
        setCompleteFor(null)
        setLinkFor(null)
        setEditDraft(item.title)
        setEditingId(item.id)
      }, [])

      /** 提交改名：空标题 / 没改就当作取消。 */
      const commitEdit = useCallback(
        (item) => {
          const title = editDraft.trim()
          setEditingId(null)
          if (title === '' || title === item.title) return
          mutate({ op: 'update', id: item.id, patch: { title } })
        },
        [editDraft, mutate],
      )

      /** 取消改名。 */
      const cancelEdit = useCallback(() => {
        setEditingId(null)
      }, [])

      // 进入改名就把光标放进输入框并全选。
      useEffect(() => {
        if (editingId === null) return
        const element = editInputRef.current
        if (element === null || typeof element.focus !== 'function') return
        element.focus()
        if (typeof element.select === 'function') element.select()
      }, [editingId])

      /** 手动绑定/解绑会话（sessionId = null 表示解绑）。 */
      const pickSession = useCallback(
        (item, sessionId) => {
          setLinkFor(null)
          mutate({ op: 'update', id: item.id, patch: { sessionId } })
        },
        [mutate],
      )

      /** 点复选框：未完成 → 弹出"完成结果"小框；已完成 → 直接撤销完成。 */
      const startComplete = useCallback(
        (item) => {
          if (item.done === true) {
            setCompleteFor(null)
            mutate({ op: 'toggle', id: item.id, done: false })
            return
          }
          if (completeFor === item.id) {
            setCompleteFor(null)
            return
          }
          setColorFor(null)
          setCompleteDraft(item.note || tr('doneDefault'))
          setCompleteFor(item.id)
        },
        [completeFor, mutate, tr],
      )

      /** 确认完成：把结果一起写进去。 */
      const confirmComplete = useCallback(
        (item) => {
          const note = completeDraft.trim()
          setCompleteFor(null)
          mutate({ op: 'complete', id: item.id, note })
        },
        [completeDraft, mutate],
      )

      /**
       * 条目拖动：**只改顺序，不改重要/紧急**（颜色走颜色按钮）。
       * 整张列表都可以拖（不再限定同一色组）；拖动时被拖的条目本身显示成虚影并跟着走，
       * 其它条目做 FLIP 位移动画。
       */
      const startItemDrag = useCallback(
        (event, item) => {
          if (locked || archivedView || event.button !== 0) return
          /* 点在标题上时不要 preventDefault：否则双击事件会被吞掉，改名就打不开。选中用 CSS user-select 挡。 */
          const target = event.target
          const onTitle = target !== null && target !== undefined && typeof target.closest === 'function' && target.closest('.dst-text') !== null
          if (!onTitle) event.preventDefault()
          const origin = { x: event.clientX, y: event.clientY }
          let active = false
          let pending = null
          /** 拖动开始时拍一次：每一行的中线位置。用快照判定落点，避免虚影移动时行高变化造成来回抖。 */
          let marks = null
          const snapshot = () => {
            const container = listRef.current
            if (!container) return []
            return Array.from(container.querySelectorAll('[data-item-id]')).map((element) => {
              const rect = element.getBoundingClientRect()
              return {
                id: element.getAttribute('data-item-id'),
                mid: rect.top + rect.height / 2,
                done: element.getAttribute('data-done') === 'true',
              }
            })
          }
          const insertionBefore = (clientY) => {
            /* 已完成和未完成是两个区：拖动只在同一区内生效（已完成沉底，不能混着排）。 */
            for (const mark of marks) {
              if (mark.id === item.id) continue
              if (mark.done !== (item.done === true)) continue
              if (clientY < mark.mid) return mark.id
            }
            return null
          }
          const onMove = (moveEvent) => {
            if (!active) {
              if (Math.abs(moveEvent.clientX - origin.x) + Math.abs(moveEvent.clientY - origin.y) < 6) return
              active = true
              marks = snapshot()
              setDragId(item.id)
            }
            const before = insertionBefore(moveEvent.clientY)
            if (before !== pending) {
              pending = before
              setDropBefore(before)
            }
          }
          const onEnd = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onEnd)
            window.removeEventListener('pointercancel', onEnd)
            const wasActive = active
            pending = null
            setDragId(null)
            setDropBefore(null)
            if (!wasActive) return
            /* 落点以预览为准：插到预览里紧跟在它后面的那条之前（没有则落末尾）。 */
            const order = previewIdsRef.current
            const at = order.indexOf(item.id)
            if (at < 0) return
            const before = at + 1 < order.length ? order[at + 1] : null
            /* 先用这份顺序顶住，服务端回包前列表不会闪回旧顺序（= 其它条目乱跳的根源）。 */
            setPendingOrder(order)
            mutate({ op: 'reorder', id: item.id, before }).then(() => {
              if (alive.current) setPendingOrder(null)
            })
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onEnd)
          window.addEventListener('pointercancel', onEnd)
        },
        [locked, archivedView, mutate],
      )

      /** 右下角握把：拖动改**宽高**（不固定长宽，长标题才看得全）。 */
      const startResize = useCallback(
        (event) => {
          if (locked || event.button !== 0) return
          event.preventDefault()
          event.stopPropagation()
          const element = rootRef.current
          const zoomElement = cardRef.current
          if (!element || !zoomElement) return
          const zoom = scaleRef.current > 0 ? scaleRef.current : 1
          const frame = frameBox(element)
          const startSize = measure(element)
          const startW = ui.w
          const startH = typeof ui.h === 'number' ? ui.h : Math.round(startSize.h / zoom)
          const origin = { x: event.clientX, y: event.clientY }
          let nextW = startW
          let nextH = startH
          const onMove = (moveEvent) => {
            /* 指针位移是视觉像素，除以 zoom 才是卡片自身的 CSS 像素 */
            const dx = (moveEvent.clientX - origin.x) / zoom
            const dy = (moveEvent.clientY - origin.y) / zoom
            nextW = Math.round(Math.min(640, Math.max(240, startW + dx)))
            nextH = Math.round(Math.min(Math.max(140, (frame.h - 40) / zoom), Math.max(140, startH + dy)))
            zoomElement.style.width = `${nextW}px`
            zoomElement.style.height = `${nextH}px`
            zoomElement.style.maxHeight = 'none'
            posRef.current = clampToFrame(posRef.current, measure(element), frame)
            applyTransform(element, posRef.current)
          }
          const onEnd = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onEnd)
            window.removeEventListener('pointercancel', onEnd)
            if (nextW === startW && Math.abs(nextH - startH) < 1) return
            mergeUi({ w: nextW, h: nextH })
            queueUiSave({ w: nextW, h: nextH })
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onEnd)
          window.addEventListener('pointercancel', onEnd)
        },
        [locked, ui.w, ui.h, mergeUi, queueUiSave],
      )

      const activeItems = useMemo(() => state.items.filter((item) => item.archived !== true), [state.items])
      const archivedItems = useMemo(() => state.items.filter((item) => item.archived === true), [state.items])
      const listSource = archivedView ? archivedItems : activeItems

      /** 密度条：只统计当前看到的这一份。 */
      const counts = useMemo(() => {
        const summary = { q1: 0, q2: 0, q3: 0, q4: 0, open: 0, done: 0 }
        for (const item of listSource) {
          const level = levelOf(item)
          if (item.done) summary.done += 1
          else {
            summary[level] += 1
            summary.open += 1
          }
        }
        return summary
      }, [listSource])

      /** 药丸/头部永远展示"还在动的活"，不受归档视图影响。 */
      const openCount = useMemo(() => activeItems.reduce((sum, item) => (item.done ? sum : sum + 1), 0), [activeItems])

      /** 列表顺序 = 已完成沉底 + 手动 order；松手后到服务端回包前用 pendingOrder 顶住。 */
      const visible = useMemo(() => {
        if (pendingOrder === null) return listSource
        const rank = new Map()
        pendingOrder.forEach((id, index) => rank.set(id, index))
        return listSource.slice().sort((left, right) => {
          const leftRank = rank.has(left.id) ? rank.get(left.id) : Number.MAX_SAFE_INTEGER
          const rightRank = rank.has(right.id) ? rank.get(right.id) : Number.MAX_SAFE_INTEGER
          return leftRank - rightRank
        })
      }, [listSource, pendingOrder])
      /** 拖动预览：把被拖的条目挪到"松手会落"的位置（只在同 done 组内），松手才真写盘。 */
      const previewItems = useMemo(() => {
        if (dragId === null) return visible
        const dragged = visible.find((item) => item.id === dragId)
        if (dragged === undefined) return visible
        const rest = visible.filter((item) => item.id !== dragId)
        let at = rest.length
        if (dropBefore !== null) {
          const found = rest.findIndex((item) => item.id === dropBefore)
          if (found >= 0) at = found
        } else if (dragged.done !== true) {
          /* 未完成的条目只能落在未完成区：落到本组末尾 = 第一条已完成之前 */
          const firstDone = rest.findIndex((item) => item.done === true)
          if (firstDone >= 0) at = firstDone
        }
        return [...rest.slice(0, at), dragged, ...rest.slice(at)]
      }, [visible, dragId, dropBefore])
      const now = Date.now()
      /** 正在给哪条选会话（弹窗模式用）。 */
      const pickerItem = linkFor === null ? null : state.items.find((item) => item.id === linkFor) || null

      /* FLIP：拖动预览和落盘后行位置变了就补一段位移，别瞬间跳过去。
         量的是 offsetTop（布局位置，不受自身 transform 影响），动画用 Web Animations，不经 React。 */
      const prevTops = useRef(new Map())
      /** 当前预览顺序的 id 列表：松手时用它算"插到谁前面"，并顶住服务端回包前的渲染。 */
      const previewIdsRef = useRef([])
      useLayoutEffect(() => {
        const container = listRef.current
        previewIdsRef.current = previewItems.map((item) => item.id)
        if (!container) return
        let reduce = false
        try {
          reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
        } catch {
          reduce = false
        }
        const next = new Map()
        for (const element of container.querySelectorAll('[data-item-id]')) {
          const id = element.getAttribute('data-item-id')
          const top = element.offsetTop
          next.set(id, top)
          const previous = prevTops.current.get(id)
          if (reduce || typeof previous !== 'number' || typeof element.animate !== 'function') continue
          const delta = previous - top
          if (Math.abs(delta) < 1) continue
          element.animate(
            [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
            { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' },
          )
        }
        prevTops.current = next
      }, [previewItems, dragId, dropBefore, archivedView])

      /** 密度条 / 药丸色段：只渲染有内容的象限。 */
      const segments = LEVELS.map((level) => ({ level, count: counts[level] })).filter((entry) => entry.count > 0)

      const styleElement = h('style', { key: 'style' }, CSS)

      if (!ready) {
        return h(
          'div',
          { className: 'dst-root', ref: rootRef, 'data-mode': 'pill', 'data-placed': 'false', 'aria-busy': true },
          styleElement,
          h('div', { className: 'dst-card', ref: cardRef, style: cardStyle(ui, 'pill') }, h('span', { className: 'dst-pill-num' }, tr('loading'))),
        )
      }

      if (mode === 'pill') {
        return h(
          'div',
          {
            className: 'dst-root',
            ref: rootRef,
            'data-mode': 'pill',
            'data-placed': String(placed),
            'data-locked': String(locked),
            role: 'button',
            tabIndex: 0,
            title: tr('expand'),
            'aria-label': `${tr('title')}: ${counts.open} ${tr('items')}`,
            onPointerDown: startDrag,
            onClick: (event) => {
              /* 键盘/辅助技术合成的 click 没有真指针（detail === 0），单独放行 */
              if (event.detail === 0) toggleMode()
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                toggleMode()
              }
            },
          },
          styleElement,
          h(
            'div',
            { className: 'dst-card', ref: cardRef, style: cardStyle(ui, 'pill') },
            h(
              'span',
              { className: 'dst-pill-bars' },
              segments.map((entry) => h('i', { key: entry.level, 'data-q': entry.level, style: { flexGrow: entry.count } })),
            ),
            h('span', { className: 'dst-pill-num' }, `${counts.open} ${tr('items')}`),
            runningCount > 0
              ? h('span', { className: 'dst-pill-run' }, h('i', { className: 'dst-dot' }), String(runningCount))
              : null,
            ChevronIcon(),
          ),
        )
      }

      return h(
        'div',
        {
          className: 'dst-root',
          ref: rootRef,
          'data-mode': 'card',
          'data-placed': String(placed),
          'data-locked': String(locked),
          role: 'region',
          'aria-label': tr('title'),
        },
        styleElement,
        h(
          'div',
          {
            className: 'dst-card',
            ref: cardRef,
            style: {
              ...cardStyle(ui, 'card'),
              /* 会话弹窗需要点地方：自动高度时给个下限，避免只剩两行能看 */
              ...(pickerItem !== null && (ui.h === null || ui.h === undefined) ? { minHeight: 'min(280px, 60vh)' } : null),
            },
          },
          h(
            'div',
            { className: 'dst-head', onPointerDown: startDrag },
            GripIcon(),
            h('span', { className: 'dst-title' }, archivedView ? tr('archiveTitle') : tr('title')),
            h(
              'span',
              { className: 'dst-stat', 'data-busy': String(runningCount > 0) },
              runningCount > 0 ? h('i', { className: 'dst-dot' }) : null,
              archivedView
                ? `${archivedItems.length} ${tr('items')}`
                : failure === 'load' && state.items.length === 0
                  ? tr('offline')
                  : `${openCount} ${tr('items')}${runningCount > 0 ? ` · ${runningCount} ${tr('running')}` : ''}`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: archivedView ? 'dst-btn dst-active' : 'dst-btn',
                'data-archive-toggle': 'true',
                onClick: () => {
                  setArchivedView((value) => !value)
                  setColorFor(null)
                },
                title: archivedView ? tr('backToActive') : tr('archiveView'),
                'aria-label': archivedView ? tr('backToActive') : tr('archiveView'),
                'aria-pressed': archivedView === true,
              },
              h(ArchiveIcon),
            ),
            h(
              'button',
              { type: 'button', className: 'dst-btn', onClick: toggleLock, title: locked ? tr('unlock') : tr('lock'), 'aria-label': locked ? tr('unlock') : tr('lock') },
              h(LockIcon, { locked }),
            ),
            h(
              'button',
              { type: 'button', className: 'dst-btn', onClick: toggleMode, title: tr('collapse'), 'aria-label': tr('collapse') },
              '▾',
            ),
          ),
          segments.length > 0
            ? h(
                'div',
                { className: 'dst-density', 'aria-hidden': true },
                segments.map((entry) => h('i', { key: entry.level, 'data-q': entry.level, style: { flexGrow: entry.count } })),
              )
            : null,
          h(
            'div',
            { className: 'dst-list', ref: listRef },
            visible.length === 0
              ? failure === 'load' && state.items.length === 0
                ? h(
                    'div',
                    { className: 'dst-empty dst-offline' },
                    tr('loadFailed'),
                    h(
                      'button',
                      { type: 'button', className: 'dst-picker-btn', onClick: () => refresh(true) },
                      tr('retry'),
                    ),
                  )
                : h(
                    'div',
                    { className: 'dst-empty' },
                    archivedView ? tr('archiveEmpty') : tr('empty'),
                    h('small', null, archivedView ? tr('archiveEmptyHint') : tr('quadrantHint')),
                  )
              : previewItems.map((item) => {
                  const level = levelOf(item)
                  const due = formatDue(item.dueAt, lang)
                  const created = formatCreated(item.createdAt, lang)
                  const overdue = !item.done && typeof item.dueAt === 'number' && item.dueAt < now
                  const confirming = confirmId === item.id
                  const colorsOpen = colorFor === item.id
                  const completeOpen = completeFor === item.id
                  const sessionSummary = typeof item.sessionId === 'string' && sessionById !== null ? sessionById[item.sessionId] : undefined
                  const sessionLabel = typeof item.sessionId === 'string'
                    ? (sessionSummary ? (sessionSummary.displayTitle || sessionSummary.title || tr('sessionUnknown')) : tr('sessionUnknown'))
                    : null
                  const shortLabel = sessionLabel !== null && sessionLabel.length > 18 ? `${sessionLabel.slice(0, 18)}…` : sessionLabel
                  return h(
                    'div',
                    {
                      key: item.id,
                      className: 'dst-item',
                      'data-q': level,
                      'data-item-id': item.id,
                      'data-done': String(item.done === true),
                      'data-archived': String(item.archived === true),
                      'data-ghost': String(dragId === item.id),
                      onPointerDown: (event) => {
                        if (event.target && event.target.closest && event.target.closest('button, input, textarea, a')) return
                        startItemDrag(event, item)
                      },
                    },
                    h(
                      'div',
                      { className: 'dst-row' },
                      archivedView
                        ? null
                        : h(
                            'button',
                            {
                              type: 'button',
                              className: 'dst-check',
                              'data-done': String(item.done === true),
                              'data-complete-ui': 'true',
                              title: item.done ? tr('undoDone') : tr('done'),
                              'aria-label': `${item.done ? tr('undoDone') : tr('done')}: ${item.title}`,
                              'aria-pressed': item.done === true,
                              onClick: () => startComplete(item),
                            },
                            item.done ? CheckIcon() : null,
                          ),
                      archivedView
                        ? null
                        : h(
                            'button',
                            {
                              type: 'button',
                              className: 'dst-btn dst-link-one',
                              'data-link-ui': 'true',
                              title: `${tr('linkSession')}${shortLabel === null ? '' : ` — ${tr('relinkSession')}`}`,
                              'aria-label': `${tr('linkSession')}: ${item.title}`,
                              'aria-expanded': linkFor === item.id,
                              onClick: () => {
                                setColorFor(null)
                                setCompleteFor(null)
                                setLinkFor(linkFor === item.id ? null : item.id)
                              },
                            },
                            h(LinkIcon),
                          ),
                      editingId === item.id
                        ? h('input', {
                            className: 'dst-edit',
                            ref: editInputRef,
                            value: editDraft,
                            'aria-label': tr('rename'),
                            placeholder: tr('rename'),
                            onChange: (event) => setEditDraft(event.target.value),
                            onKeyDown: (event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                commitEdit(item)
                              } else if (event.key === 'Escape') {
                                event.preventDefault()
                                cancelEdit()
                              }
                            },
                            onBlur: () => commitEdit(item),
                          })
                        : h(
                            'span',
                            {
                              className: 'dst-text',
                              title: item.title,
                              onDoubleClick: (event) => {
                                event.preventDefault()
                                startEdit(item)
                              },
                            },
                            item.title,
                          ),
                      due !== null && !archivedView
                        ? h('span', { className: 'dst-due', 'data-overdue': String(overdue), title: item.dueAt ? new Date(item.dueAt).toLocaleString() : undefined }, due)
                        : null,
                      created !== null
                        ? h(
                            'span',
                            {
                              className: 'dst-created',
                              title: `${tr('createdLabel')} ${new Date(item.createdAt).toLocaleString()}`,
                            },
                            created,
                          )
                        : null,
                      archivedView
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'dst-restore',
                              title: `${tr('restore')}: ${item.title}`,
                              'aria-label': `${tr('restore')}: ${item.title}`,
                              onClick: () => mutate({ op: 'archive', id: item.id, archived: false }),
                            },
                            tr('restore'),
                          )
                        : null,
                      archivedView
                        ? null
                        : h('button', {
                            type: 'button',
                            className: colorsOpen ? 'dst-btn dst-color-cancel' : 'dst-color-btn',
                            'data-color-ui': 'true',
                            'data-q': level,
                            title: colorsOpen ? tr('cancelColor') : `${tr('changeColor')} — ${tr(level)}`,
                            'aria-label': colorsOpen ? tr('cancelColor') : `${tr('changeColor')}: ${item.title}`,
                            'aria-expanded': colorsOpen === true,
                            onClick: () => setColorFor(colorsOpen ? null : item.id),
                          }, colorsOpen ? '×' : null),
                      archivedView
                        ? null
                        : h('button', {
                            type: 'button',
                            className: 'dst-btn dst-archive-one',
                            title: `${tr('archiveItem')}: ${item.title}`,
                            'aria-label': `${tr('archiveItem')}: ${item.title}`,
                            onClick: () => mutate({ op: 'archive', id: item.id, archived: true }),
                          }, '⇩'),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dst-btn dst-del',
                          'data-confirm': String(confirming),
                          title: confirming ? tr('confirmDelete') : tr('delete'),
                          'aria-label': `${tr('delete')}: ${item.title}`,
                          onClick: () => askDelete(item),
                        },
                        confirming ? tr('confirmDelete') : '×',
                      ),
                    ),
                    typeof item.note === 'string' || item.done === true || typeof item.sessionId === 'string'
                      ? h(
                          'div',
                          { className: 'dst-sub' },
                    shortLabel !== null
                      ? (openSession === null
                          ? h('span', { className: 'dst-session', title: sessionLabel }, h(LinkIcon), h('span', null, shortLabel))
                          : h(
                              'button',
                              {
                                type: 'button',
                                className: 'dst-session',
                                'data-session-jump': 'true',
                                'data-busy': String(openingId === item.id),
                                title: `${tr('openSession')}: ${sessionLabel}`,
                                'aria-label': `${tr('openSession')}: ${sessionLabel}`,
                                onClick: (event) => {
                                  event.stopPropagation()
                                  const pending = openSession(item.sessionId)
                                  if (pending === null || pending === undefined || typeof pending.then !== 'function') return
                                  setOpeningId(item.id)
                                  const settle = () => {
                                    if (alive.current) setOpeningId((current) => (current === item.id ? null : current))
                                  }
                                  pending.then(settle, settle)
                                },
                              },
                              h(LinkIcon),
                              h('span', null, shortLabel),
                            ))
                      : null,
                    typeof item.note === 'string'
                      ? h('span', { className: 'dst-note-text', title: item.note }, item.note)
                      : h('span', { className: 'dst-note-text' }),
                    item.done === true && item.completedAt !== null
                      ? h('span', { className: 'dst-done-time' }, `${tr('completedAt')} ${formatClock(item.completedAt)}`)
                      : null,
                  )
                      : null,
                    archivedView
                      ? null
                      : h(
                          'div',
                          { className: 'dst-complete', 'data-open': String(completeOpen), 'data-complete-ui': 'true' },
                          h('input', {
                            className: 'dst-complete-input',
                            ref: completeOpen ? completeInputRef : null,
                            value: completeDraft,
                            placeholder: tr('notePlaceholder'),
                            'aria-label': tr('noteLabel'),
                            onChange: (event) => setCompleteDraft(event.target.value),
                            onKeyDown: (event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                confirmComplete(item)
                              } else if (event.key === 'Escape') {
                                event.preventDefault()
                                setCompleteFor(null)
                              }
                            },
                          }),
                          h(
                            'button',
                            { type: 'button', className: 'dst-btn', title: tr('confirmNote'), 'aria-label': tr('confirmNote'), onClick: () => confirmComplete(item) },
                            '✓',
                          ),
                          h(
                            'button',
                            { type: 'button', className: 'dst-btn', title: tr('cancelNote'), 'aria-label': tr('cancelNote'), onClick: () => setCompleteFor(null) },
                            '×',
                          ),
                        ),
                    archivedView
                      ? null
                      : h(
                          'div',
                          { className: 'dst-colors', 'data-open': String(colorsOpen), 'data-color-ui': 'true' },
                          LEVELS.map((option) =>
                            h('button', {
                              key: option,
                              type: 'button',
                              className: 'dst-color-opt',
                              'data-q': option,
                              'data-active': String(option === level),
                              title: tr(option),
                              'aria-label': tr(option),
                          'aria-pressed': option === level,
                          tabIndex: colorsOpen ? 0 : -1,
                          onClick: () => pickColor(item, option),
                        }),
                      ),
                    ),
                  )
                }),
          ),
          watchRows.length > 0
            ? h(
                'div',
                { className: 'dst-watch' },
                (watchExpanded ? watchRows : watchRows.slice(0, WATCH_MAX)).map((row) =>
                  h(
                    'div',
                    {
                      key: row.id,
                      className: 'dst-watch-row',
                      'data-kind': row.running ? 'running' : 'unread',
                      title: `${row.title} — ${row.running ? tr('running') : tr('unreadLabel')}`,
                    },
                    row.running ? h('i', { className: 'dst-dot' }) : h('i', { className: 'dst-mark' }),
                    h('span', null, row.title),
                  ),
                ),
                watchRows.length > WATCH_MAX
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dst-watch-row dst-watch-more',
                        onClick: () => setWatchExpanded((value) => !value),
                        'aria-expanded': watchExpanded === true,
                        title: watchExpanded ? tr('collapseList') : `${watchRows.length - WATCH_MAX} ${tr('moreSessions')}`,
                      },
                      h('span', null, watchExpanded ? tr('collapseList') : `+${watchRows.length - WATCH_MAX} ${tr('moreSessions')}`),
                    )
                  : null,
              )
            : null,
          failure !== null && (failure === 'save' || visible.length > 0 || archivedView)
            ? h('div', { className: 'dst-note', 'data-kind': 'error' }, tr(failure === 'save' ? 'saveFailed' : 'loadFailed'))
            : null,
          state.warning ? h('div', { className: 'dst-note', 'data-kind': 'warning' }, tr('warning')) : null,
          archivedView
            ? null
            : h(
            'form',
            { className: 'dst-add', 'data-saving': String(busy), onSubmit: submitDraft },
            h(
              'span',
              { className: 'dst-field' },
              h('span', { className: 'dst-plus', 'aria-hidden': true }, '＋'),
              h('input', {
                className: 'dst-input',
                ref: inputRef,
                value: draft,
                placeholder: tr('addPlaceholder'),
                'aria-label': tr('add'),
                onChange: (event) => setDraft(event.target.value),
              }),
            ),
            h(
              'span',
              { className: 'dst-qpick' },
              LEVELS.map((level) =>
                h('button', {
                  key: level,
                  type: 'button',
                  className: 'dst-qdot',
                  'data-q': level,
                  'data-on': String(draftQ === level),
                  title: tr(level),
                  'aria-label': tr(level),
                  'aria-pressed': draftQ === level,
                  onClick: () => setDraftQ(level),
                }),
              ),
            ),
            h(
              'button',
              {
                type: 'submit',
                className: 'dst-btn dst-submit',
                'data-ready': String(draft.trim() !== '' && !busy),
                'aria-label': tr('submit'),
                title: tr('submit'),
              },
              '↵',
            ),
          ),
          h(
            'div',
            {
              className: 'dst-resize',
              'data-resize': 'true',
              role: 'separator',
              'aria-label': `${tr('resize')} ${ui.w}×${ui.h === null ? 'auto' : ui.h}`,
              title: `${tr('resize')} ${ui.w}×${ui.h === null ? 'auto' : ui.h}`,
              onPointerDown: startResize,
            },
            h(ResizeIcon),
          ),
          pickerItem === null
            ? null
            : h(
                'div',
                { className: 'dst-picker', 'data-link-ui': 'true', role: 'dialog', 'aria-label': tr('linkSession') },
                h(
                  'div',
                  { className: 'dst-picker-head' },
                  h('span', { className: 'dst-picker-title' }, tr('linkSession')),
                  h('span', { className: 'dst-picker-sub', title: pickerItem.title }, pickerItem.title),
                  h(
                    'button',
                    { type: 'button', className: 'dst-btn', title: tr('cancelNote'), 'aria-label': tr('cancelNote'), onClick: () => setLinkFor(null) },
                    '×',
                  ),
                ),
                h(
                  'div',
                  { className: 'dst-picker-list' },
                  linkOptions.length === 0
                    ? h('span', { className: 'dst-picker-btn' }, tr('noSessions'))
                    : linkOptions.map((option) =>
                        h(
                          'button',
                          {
                            key: option.id,
                            type: 'button',
                            className: 'dst-pick',
                            'data-active': String(option.id === pickerItem.sessionId),
                            title: option.title,
                            onClick: () => pickSession(pickerItem, option.id),
                          },
                          h('span', null, option.title),
                          option.id === pickerItem.sessionId ? h('i', { className: 'dst-pick-meta' }, tr('current')) : null,
                        ),
                      ),
                ),
                h(
                  'div',
                  { className: 'dst-picker-foot' },
                  typeof pickerItem.sessionId === 'string'
                    ? h(
                        'button',
                        { type: 'button', className: 'dst-picker-btn', 'data-kind': 'clear', onClick: () => pickSession(pickerItem, null) },
                        tr('clearLink'),
                      )
                    : null,
                  h('span', { style: { flex: '1 1 auto' } }),
                  h(
                    'button',
                    { type: 'button', className: 'dst-picker-btn', onClick: () => setLinkFor(null) },
                    tr('cancelNote'),
                  ),
                ),
              ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        /** 每次点击的序号：只让最后一次点击生效，避免连点时旧请求把用户拽回去。 */
        let openSeq = 0

        /**
         * 跳会话：用 DSH 自己的 Workspace 导航服务，而不是自己拼路由。
         *
         * 直接调 openSession 会先把主面板切过去、再等历史加载，中间那一下 Conversation 是空壳，
         * 看起来就是"先跳到新会话、卡一下才到目标会话"。
         * 所以先用 sessions.retain 预载目标会话（等 reference.ready），载好再切，一步到位。
         * @returns 完成切换后 resolve 的 Promise<boolean>。
         */
        const openSession = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve(false)
          const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined
          if (workspace === undefined || workspace === null || typeof workspace.openSession !== 'function') return Promise.resolve(false)
          openSeq += 1
          const seq = openSeq
          const switchNow = () => {
            if (seq !== openSeq) return false
            try {
              workspace.openSession(sessionId)
              return true
            } catch {
              return false
            }
          }
          const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
          let reference = null
          if (sessions !== undefined && sessions !== null && typeof sessions.retain === 'function') {
            try {
              reference = sessions.retain(sessionId, { source: 'todoJump' })
            } catch {
              reference = null
            }
          }
          if (reference !== null && reference.ready !== undefined && reference.ready !== null && typeof reference.ready.then === 'function') {
            const finish = () => {
              try {
                reference.release()
              } catch {
                /* 已经释放过就忽略 */
              }
            }
            return reference.ready.then(
              () => {
                const ok = switchNow()
                finish()
                return ok
              },
              () => {
                /* 预载失败也照常试一次直接切换，失败由界面自己消化 */
                const ok = switchNow()
                finish()
                return ok
              },
            )
          }
          if (reference !== null && reference !== undefined && typeof reference.release === 'function') {
            try {
              reference.release()
            } catch {
              /* ignore */
            }
          }
          return Promise.resolve(switchNow())
        }
        ctx.effect(
          () => ctx.locale.register('dsh-todo', { zh: FALLBACK.zh, en: FALLBACK.en }),
          'dsh-todo: dictionaries',
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'dsh-todo.float',
              order: 30,
              locale: 'dsh-todo',
              inject: () => ({ openSession }),
            },
            TodoFloat,
          ),
        )
      },
    }
  },
})
