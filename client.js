/**
 * dsh-artifact-changes — client half.
 *
 * Adds two tabs to the right Sidebar, both drawn with DSH's own
 * `sidebar.files.tree` component so their rows, icons, indentation and hover
 * behaviour match the built-in "Files" tab exactly:
 *
 *   - "File changes"  — only the latest turn that changed files.
 *   - "Session artifacts" — everything this session has produced so far.
 *
 * Each row opens the file in DSH's native preview, so a PNG shows as an image.
 */

window.__ModuleLoader__.load({
  id: 'dsh-artifact-changes',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef } = React

    const CHANGES_ID = 'dsh-artifact-changes'
    const CHANGES_KIND = 'artifact-changes'
    const ARTIFACTS_ID = 'dsh-artifact-changes/artifacts'
    const ARTIFACTS_KIND = 'session-artifacts'

    const API = '/artifact-changes/api'
    const TOKEN_HEADER = 'x-artifact-changes-token'
    const POLL_MS = 2500
    /** Virtual root key: every row sits below it, so relative paths nest cleanly. */
    const ROOT = 'workspace'

    let rootCtx = null
    const service = (name) => {
      try { return rootCtx?.get?.(name) } catch { return undefined }
    }
    const tokenOf = () => globalThis.__DSH_ARTIFACT_CHANGES__?.token

    const STATE_LABEL = { created: '新', edited: '改', deleted: '删' }
    const STATE_TITLE = { created: '本轮新增', edited: '本轮修改', deleted: '已删除' }

    const CSS = `
.ac-root{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;font-size:13px;color:inherit}
.ac-head{display:flex;align-items:center;gap:8px;padding:8px 8px 8px 12px;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent);flex:none;min-height:36px}
.ac-head-text{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px;overflow:hidden}
.ac-head-title{font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ac-head-sub{font-size:11px;opacity:.45;white-space:nowrap;font-variant-numeric:tabular-nums}
.ac-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:0;border-radius:6px;background:none;color:inherit;cursor:pointer;opacity:.6;flex:none;padding:0}
.ac-btn:hover{background:color-mix(in srgb,currentColor 10%,transparent);opacity:1}
.ac-tree{flex:1;min-height:0;overflow:auto;padding:4px 0 12px}
.ac-empty{display:flex;align-items:center;justify-content:center;height:100%;padding:24px;text-align:center;opacity:.45;font-size:12px;line-height:1.7}
.ac-tag{display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:15px;padding:0 3px;border-radius:3px;font-size:9px;font-weight:700;line-height:1;letter-spacing:.02em}
.ac-tag-created{background:color-mix(in srgb,#2f9e44 20%,transparent);color:#2f9e44}
.ac-tag-edited{background:color-mix(in srgb,#1c7ed6 20%,transparent);color:#1c7ed6}
.ac-tag-deleted{background:color-mix(in srgb,#e03131 20%,transparent);color:#e03131}
.ac-err{padding:6px 12px;font-size:11px;color:#e5484d;flex:none}
`

    /* ── row badge (the tree's `accessory` slot) ── */

    function StateBadge({ entry }) {
      const state = entry?.meta?.state
      const label = STATE_LABEL[state]
      if (!label) return null
      return h('span', {
        className: 'ac-tag ac-tag-' + state,
        title: STATE_TITLE[state],
        'aria-label': STATE_TITLE[state],
      }, label)
    }

    /** Module level, so the Factory never sees a new options object. */
    const TREE_OPTIONS = { slots: { accessory: StateBadge }, fallback: null }

    /* ── DSH preview ── */

    function sessionFileAddress(sessionId, rel) {
      const seg = (s) => encodeURIComponent(s).replace(/%3A/gi, ':')
      const normalized = String(rel).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      return `dsh-resource://file/session/${seg(sessionId)}/${normalized.split('/').map(seg).join('/')}`
    }

    function openFile(sessionId, rel) {
      const sidebar = service('sidebarRight')
      const address = sessionFileAddress(sessionId, rel)
      try {
        if (typeof sidebar?.openResourceIn === 'function') {
          sidebar.openResourceIn(sessionId, address, { destination: 'sidebar' })
        } else if (typeof sidebar?.openResource === 'function') {
          sidebar.openResource(address)
        }
      } catch {
        // The Sidebar refused the open; the list stays usable.
      }
    }

    /* ── data ── */

    async function request(path, sessionId) {
      const token = tokenOf()
      if (!token) throw new Error('页面尚未注入访问令牌，请刷新页面（Ctrl+R）')
      const response = await fetch(API + path + '?id=' + encodeURIComponent(sessionId), {
        cache: 'no-store',
        headers: { [TOKEN_HEADER]: token },
      })
      if (!response.ok) throw new Error('读取失败：HTTP ' + response.status)
      return response.json()
    }

    function useJson(path, sessionId, tick) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)

      useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        let timer = null
        const load = async () => {
          try {
            const next = await request(path, sessionId)
            if (alive) { setData(next); setError(null) }
          } catch (failure) {
            if (alive) setError(String(failure?.message ?? failure))
          }
        }
        load()
        timer = setInterval(load, POLL_MS)
        return () => { alive = false; if (timer) clearInterval(timer) }
      }, [path, sessionId, tick])

      return { data, error }
    }

    /* ── the shared tree view ── */

    const dirKeysOf = (files) => {
      const keys = []
      const seen = new Set()
      for (const file of files) {
        const parts = String(file.rel).split('/')
        for (let i = 1; i < parts.length; i += 1) {
          const key = ROOT + '/' + parts.slice(0, i).join('/')
          if (!seen.has(key)) { seen.add(key); keys.push(key) }
        }
      }
      return keys
    }

    function FileTreeView({ renderFactorySlot, sessionId, files }) {
      const [expanded, setExpanded] = useState(() => dirKeysOf(files))

      // A directory that appears in a later refresh opens with it.
      useEffect(() => {
        const wanted = dirKeysOf(files)
        setExpanded((previous) => {
          const missing = wanted.filter((key) => !previous.includes(key))
          return missing.length === 0 ? previous : previous.concat(missing)
        })
      }, [files])

      const entries = useMemo(() => files.map((file) => ({
        path: ROOT + '/' + file.rel,
        name: String(file.rel).split('/').pop() || String(file.rel),
        meta: {
          kind: 'file',
          size: file.size,
          state: file.kind,
          rel: file.rel,
        },
      })), [files])

      const input = useMemo(() => ({
        root: ROOT,
        entries,
        expanded,
        onToggle: (entry, nextExpanded) => {
          setExpanded((previous) => (
            nextExpanded
              ? (previous.includes(entry.path) ? previous : previous.concat(entry.path))
              : previous.filter((key) => key !== entry.path)
          ))
        },
        onOpen: (entry) => {
          const rel = entry?.meta?.rel
          if (rel) openFile(sessionId, rel)
        },
        canOpen: (entry) => entry?.meta?.state !== 'deleted',
      }), [entries, expanded, sessionId])

      if (typeof renderFactorySlot !== 'function') return null
      return h('div', { className: 'ac-tree' }, renderFactorySlot('sidebar.files.tree', input, TREE_OPTIONS))
    }

    /* ── the two bodies ── */

    function Shell({ title, subtitle, error, empty, onRefresh, children }) {
      return h('div', { className: 'ac-root' },
        h('div', { className: 'ac-head' },
          h('div', { className: 'ac-head-text' },
            h('span', { className: 'ac-head-title' }, title),
            subtitle ? h('span', { className: 'ac-head-sub' }, subtitle) : null),
          h('button', { type: 'button', className: 'ac-btn', title: '刷新', onClick: onRefresh },
            h('svg', {
              width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
              strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
            },
              h('path', { d: 'M21 12a9 9 0 1 1-3.5-7.1' }),
              h('path', { d: 'M21 3v6h-6' })))),
        error ? h('div', { className: 'ac-err' }, error) : null,
        empty ? h('div', { className: 'ac-empty' }, empty) : children)
    }

    const emptyText = (error, loaded, message) => (
      !loaded && !error ? '加载中…' : (message || '暂无内容')
    )

    /** "File changes": only the latest turn that changed files. */
    function ChangesBody({ sessionId, renderFactorySlot }) {
      const [tick, setTick] = useState(0)
      const { data, error } = useJson('/list', sessionId, tick)

      const latest = useMemo(() => {
        const entries = Array.isArray(data?.entries) ? data.entries : []
        if (entries.length === 0) return null
        return entries.reduce((newest, item) => (item.turn > newest.turn ? item : newest), entries[0])
      }, [data])

      const files = latest?.files ?? []
      const subtitle = latest
        ? '第 ' + latest.turn + ' 轮 · ' + new Date(latest.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : null

      return h(Shell, {
        title: '文件改动',
        subtitle,
        error,
        onRefresh: () => setTick((v) => v + 1),
        empty: files.length > 0 ? null : emptyText(error, data !== null, '本轮没有文件改动'),
      }, files.length > 0
        ? h(FileTreeView, { renderFactorySlot, sessionId, files })
        : null)
    }

    /** "Session artifacts": everything this session produced, deduplicated. */
    function ArtifactsBody({ sessionId, renderFactorySlot }) {
      const [tick, setTick] = useState(0)
      const { data, error } = useJson('/artifacts', sessionId, tick)

      const files = useMemo(
        () => (Array.isArray(data?.files) ? data.files : []),
        [data],
      )

      return h(Shell, {
        title: '本会话产物',
        subtitle: files.length > 0 ? files.length + ' 个' : null,
        error,
        onRefresh: () => setTick((v) => v + 1),
        empty: files.length > 0 ? null : emptyText(error, data !== null, '本会话还没有产出文件'),
      }, files.length > 0
        ? h(FileTreeView, { renderFactorySlot, sessionId, files })
        : null)
    }

    /* ── tab chrome ── */

    /** "File changes": a pencil, for edits. */
    function ChangesIcon({ size, color }) {
      return h('svg', {
        width: size || 20, height: size || 20, viewBox: '0 0 24 24', fill: 'none',
        stroke: color || 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M12 20h9' }),
        h('path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7.5 18.5 3 20l1.5-4.5z' }))
    }

    /** "Session artifacts": a four-point spark, for what this session produced. */
    function ArtifactsIcon({ size, color }) {
      return h('svg', {
        width: size || 20, height: size || 20, viewBox: '0 0 24 24', fill: 'none',
        stroke: color || 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M12 2.6l2.55 6.85L21.4 12l-6.85 2.55L12 21.4l-2.55-6.85L2.6 12l6.85-2.55z' }))
    }

    /** Colored variants for the guide cards, which sit beside DSH's own artwork. */
    const CHANGES_COLOR = '#e8590c'
    const ARTIFACTS_COLOR = '#2f9e44'
    const ChangesArtwork = () => h(ChangesIcon, { size: 20, color: CHANGES_COLOR })
    const ArtifactsArtwork = () => h(ArtifactsIcon, { size: 20, color: ARTIFACTS_COLOR })

    function TitleFor(label, Icon, color) {
      return function Title({ useTabInfo }) {
        let title = label
        try { title = useTabInfo().tab.title || title } catch { /* tab not committed yet */ }
        return h(React.Fragment, null, h(Icon, { size: 16, color }), title)
      }
    }

    const ChangesTitle = TitleFor('文件改动', ChangesIcon, CHANGES_COLOR)
    const ArtifactsTitle = TitleFor('本会话产物', ArtifactsIcon, ARTIFACTS_COLOR)

    function registerTab(ctx, id, kind, label, Body, Title, Artwork, order, description) {
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id,
        kind,
        title: () => label,
        guide: [{
          id: 'artifact-changes-' + order,
          order,
          title: () => label,
          description: () => description,
          icon: Artwork,
        }],
      }), 'artifact-changes: type ' + id)

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: id,
      }, Body)), 'artifact-changes: body ' + id)

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: id,
      }, Title)), 'artifact-changes: title ' + id)
    }

    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        rootCtx = ctx
        ctx.effect(() => () => { if (rootCtx === ctx) rootCtx = null })

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = CHANGES_ID
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => tag.remove()
        }, 'artifact-changes: styles')

        // Ordered before DSH's own entries (workspace 10, terminal 20, browser 30).
        registerTab(
          ctx, ARTIFACTS_ID, ARTIFACTS_KIND, '本会话产物', ArtifactsBody, ArtifactsTitle, ArtifactsArtwork, 1,
          '本会话产出的全部文件，按时间倒序；同一工作区的其他会话不会混进来',
        )
        registerTab(
          ctx, CHANGES_ID, CHANGES_KIND, '文件改动', ChangesBody, ChangesTitle, ChangesArtwork, 2,
          '本轮对话改动过的文件，点击用原生预览打开（图片直接看图）',
        )
      },
    }
  },
})
