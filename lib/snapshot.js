/**
 * Filesystem snapshot and diff.
 *
 * A snapshot is a map from absolute path to what identifies one version of a
 * file: its modification time and size. Comparing the snapshot taken when a
 * turn started with the one taken when it ended produces the files that turn
 * changed, whatever changed them — file tools, shell commands, screenshot
 * scripts, builds. No git repository is required.
 */

import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/** Directories holding dependencies, build output, or version-control data. */
const SKIP_DIRS = new Set([
  '.git', '.hg', '.svn',
  'node_modules', 'bower_components', 'vendor',
  'dist', 'build', 'out', 'coverage', 'target',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache',
  '.pnpm-store', '.yarn', '.cache',
  '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  '.venv', 'venv', 'env',
  '.idea', '.vscode',
])

const MAX_FILES = 20000

const toPosix = (value) => value.split(sep).join('/')

/**
 * Walk `root` and record every regular file's version marker.
 * Unreadable directories and files are skipped rather than failing the walk.
 * @param {string} root
 * @returns {Promise<Map<string, { mtimeMs: number, size: number }>>}
 */
export async function snapshot(root) {
  const out = new Map()
  if (!root) return out
  const stack = [root]
  let count = 0
  while (stack.length > 0 && count < MAX_FILES) {
    const dir = stack.pop()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
        stack.push(path)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const info = await stat(path)
        count += 1
        out.set(path, { mtimeMs: info.mtimeMs, size: info.size })
      } catch {
        // A file removed between readdir and stat is simply not part of this snapshot.
      }
    }
  }
  return out
}

/**
 * Files that differ between two snapshots.
 * @param {Map<string, { mtimeMs: number, size: number }>} before
 * @param {Map<string, { mtimeMs: number, size: number }>} after
 * @param {string} root working directory, for the display path
 * @param {number} [maxFiles]
 * @returns {Array<{ path: string, rel: string, kind: 'created'|'edited'|'deleted', size: number }>}
 */
function relativeTo(path, root) {
  try {
    const value = toPosix(relative(root, path))
    return value.startsWith('../') ? toPosix(path) : value
  } catch {
    return toPosix(path)
  }
}

export function diffSnapshots(before, after, root, maxFiles = 500) {
  const files = []
  const relOf = (path) => relativeTo(path, root)

  for (const [path, next] of after) {
    const prev = before.get(path)
    if (!prev) {
      files.push({ path, rel: relOf(path), kind: 'created', size: next.size })
    } else if (prev.mtimeMs !== next.mtimeMs || prev.size !== next.size) {
      files.push({ path, rel: relOf(path), kind: 'edited', size: next.size })
    }
    if (files.length >= maxFiles) return files
  }

  for (const [path, prev] of before) {
    if (after.has(path)) continue
    files.push({ path, rel: relOf(path), kind: 'deleted', size: 0 })
    if (files.length >= maxFiles) return files
  }
  return files
}
