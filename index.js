/**
 * dsh-artifact-changes — host half.
 *
 * Records what each turn of a session changed, using a filesystem snapshot
 * taken when the turn starts and another when it ends. Unlike a git baseline
 * or a file-tool listener, this catches artifacts produced by shell commands
 * and scripts too — screenshots, exports, generated images — because it
 * compares the directory itself.
 *
 * Two views are served:
 *   - `entries`: per turn, so the "File changes" tab can show the latest turn.
 *   - `artifacts`: the session's whole output, deduplicated per path, so the
 *     "Session artifacts" tab can show everything this session produced even
 *     when several sessions share one workspace.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

import { diffSnapshots, snapshot } from './lib/snapshot.js'

export const name = 'artifact-changes'

export const inject = ['webServer']

const VERSION = '0.2.0'
const API = '/artifact-changes/api'
const TOKEN_HEADER = 'x-artifact-changes-token'
/** Page global carrying the request token; injected into the served page only. */
const PAGE_GLOBAL = '__DSH_ARTIFACT_CHANGES__'
/** Turns kept per session on disk. */
const MAX_TURNS = 60
/** Files carried by one turn's record. */
const MAX_FILES_PER_TURN = 500
/** Distinct artifacts kept per session. */
const MAX_ARTIFACTS = 2000

/**
 * One token per DSH process, kept across plugin reloads so an open page keeps
 * working after the plugin is disabled and enabled again.
 */
function processToken() {
  const key = Symbol.for('dsh-artifact-changes/token')
  globalThis[key] ??= randomBytes(24).toString('hex')
  return globalThis[key]
}

function tokenMatches(expected, given) {
  if (typeof given !== 'string' || given.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/** File-safe name for one session's record. */
function recordName(sessionId) {
  return String(sessionId).replace(/[^a-zA-Z0-9._-]/g, '_') + '.json'
}

export function apply(ctx) {
  const warn = (message) => ctx.logger?.warn?.('[artifact-changes] ' + message)
  const log = (message) => ctx.logger?.info?.('[artifact-changes] ' + message)

  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dir = join(home, 'artifact-changes')

  /** sessionId -> { sessionId, cwd, entries, artifacts } */
  const records = new Map()
  /** sessionId -> { turn, cwd, snap: Promise<Map> } for the turn in progress. */
  const baselines = new Map()
  /** sessionId -> promise chain, so two turns never interleave their records. */
  const chains = new Map()

  const recordPath = (sessionId) => join(dir, recordName(sessionId))

  const load = async (sessionId) => {
    const cached = records.get(sessionId)
    if (cached) return cached
    let record = { sessionId, cwd: null, entries: [], artifacts: [] }
    try {
      const parsed = JSON.parse(await readFile(recordPath(sessionId), 'utf8'))
      if (parsed && Array.isArray(parsed.entries)) {
        record = {
          sessionId,
          cwd: typeof parsed.cwd === 'string' ? parsed.cwd : null,
          entries: parsed.entries,
          artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
        }
      }
    } catch {
      // No previous record: a first session start is not an error.
    }
    records.set(sessionId, record)
    return record
  }

  const save = async (record) => {
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(recordPath(record.sessionId), JSON.stringify(record), 'utf8')
    } catch (error) {
      warn(`could not save ${record.sessionId}: ${error?.message ?? error}`)
    }
  }

  /**
   * Run recording work for one session in order. A failure is reported and
   * leaves the next job runnable rather than breaking the chain.
   */
  const chain = (sessionId, job) => {
    const previous = chains.get(sessionId) ?? Promise.resolve()
    const next = previous.then(job).catch((error) => {
      warn(`recording failed: ${error?.stack ?? error}`)
    })
    chains.set(sessionId, next)
    return next
  }

  const turnEnded = async (sessionId, turn, cwd) => {
    const baseline = baselines.get(sessionId)
    if (!baseline || baseline.turn !== turn) return
    baselines.delete(sessionId)

    const root = cwd || baseline.cwd
    if (!root) return

    let before
    try {
      before = await baseline.snap
    } catch (error) {
      warn(`baseline failed: ${error?.message ?? error}`)
      return
    }

    const after = await snapshot(root)
    const files = diffSnapshots(before, after, root, MAX_FILES_PER_TURN)
    if (files.length === 0) return

    const record = await load(sessionId)
    record.cwd = root
    const time = new Date().toISOString()
    const entry = { turn, time, files }

    const existing = record.entries.findIndex((item) => item.turn === turn)
    if (existing >= 0) record.entries[existing] = entry
    else record.entries.push(entry)
    record.entries.sort((a, b) => a.turn - b.turn)
    if (record.entries.length > MAX_TURNS) {
      record.entries = record.entries.slice(-MAX_TURNS)
    }

    // Fold this turn into the session's cumulative output, one row per path.
    const artifacts = Array.isArray(record.artifacts) ? record.artifacts.slice() : []
    for (const file of files) {
      const item = {
        rel: file.rel,
        path: file.path,
        size: file.size,
        time,
        turn,
        kind: file.kind,
      }
      const at = artifacts.findIndex((one) => one.rel === file.rel)
      if (at >= 0) artifacts[at] = item
      else artifacts.push(item)
    }
    artifacts.sort((a, b) => String(b.time).localeCompare(String(a.time)))
    record.artifacts = artifacts.slice(0, MAX_ARTIFACTS)

    await save(record)
    log(`${sessionId}: turn ${turn} changed ${files.length} file(s)`)
  }

  /* ── turn lifecycle ── */

  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id
    if (!sessionId || !event) return
    const header = session.header ?? {}
    if (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) return

    if (event.type === 'turn/start') {
      const turn = event.data?.turn
      if (typeof turn !== 'number') return
      const root = header.cwd
      if (!root) return
      // The snapshot starts now, before any tool of this turn can run.
      baselines.set(sessionId, { turn, cwd: root, snap: snapshot(root) })
      return
    }

    if (event.type === 'turn/end') {
      const turn = event.data?.turn
      if (typeof turn !== 'number') return
      const root = header.cwd
      chain(sessionId, () => turnEnded(sessionId, turn, root))
    }
  })

  // No tool may mutate a file before the turn's baseline is complete.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec?.agent?.session?.id
    const baseline = sessionId ? baselines.get(sessionId) : null
    if (baseline) {
      try {
        await baseline.snap
      } catch (error) {
        warn(`baseline await failed: ${error?.message ?? error}`)
      }
    }
    return next()
  })

  /* ── HTTP API ── */

  const token = processToken()

  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: PAGE_GLOBAL, value: { token, version: VERSION } })
  })

  /** Shared guard for the two read routes. */
  const serve = (label, build) => ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: API + '/' + label,
    handler: async (req, res) => {
      try {
        if (!tokenMatches(token, req.headers[TOKEN_HEADER])) {
          return sendJson(res, 403, { error: 'missing or wrong token: reload the DSH page' })
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const sessionId = url.searchParams.get('id')
        if (!sessionId) return sendJson(res, 400, { error: 'id required' })
        const record = await load(sessionId)
        return sendJson(res, 200, build(record))
      } catch (error) {
        warn(`${label} failed: ${error?.stack ?? error}`)
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }), `artifact-changes: ${label} route`)

  // Per-turn records: the "File changes" tab shows the latest one.
  serve('list', (record) => ({
    sessionId: record.sessionId,
    cwd: record.cwd,
    entries: record.entries,
  }))

  // Cumulative output: the "Session artifacts" tab shows this session only,
  // so sessions sharing one workspace do not see each other's files.
  serve('artifacts', (record) => ({
    sessionId: record.sessionId,
    cwd: record.cwd,
    files: record.artifacts,
  }))
}
