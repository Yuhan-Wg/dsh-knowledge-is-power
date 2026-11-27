/**
 * Knowledge power — Host half.
 *
 * One active source, chosen from three modes: a local directory, a public GitHub
 * repository, or a private GitHub repository. The active source is scanned for
 * Markdown files on a fixed interval and served to the Client over read-only
 * JSON routes. Switching modes keeps the other modes' settings, so switching
 * back restores them.
 *
 * A private repository needs a GitHub personal access token. The token is stored
 * through the credential service as a record, never in configuration, and it is
 * passed to git through `-c http.extraheader` so it is not written into the
 * clone's `.git/config`.
 *
 * Routes (all under /knowledge-is-power):
 *   GET  /tree            active source files and scan generation
 *   GET  /file?path=…     one file's text, size, mtime
 *   GET  /config          mode, per-mode settings, interval, token presence
 *   POST /config          save mode and per-mode settings
 *   POST /token           store the GitHub token
 *   DELETE /token         forget the GitHub token
 *   POST /sync            clone or update the repository for the active mode
 */

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const ROUTE_PREFIX = '/knowledge-is-power'
const MARKDOWN_EXT = /\.(md|markdown|mdx)$/i
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out',
  '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__',
  'target', 'vendor', '.idea', '.vscode',
])
const MAX_FILES = 5000
const MAX_DEPTH = 12
const MAX_FILE_BYTES = 2 * 1024 * 1024
const WRITE_HEADER = 'x-mdb-write'
const TOKEN_KEY = 'knowledge-is-power/github-token'

const MODES = ['local', 'public', 'private']
const GIT_TIMEOUT = 240000

/** Accept only GitHub HTTPS or SSH remotes, and derive a stable local slug. */
function parseGitHubUrl(value) {
  const text = String(value || '').trim()
  if (!text) return null

  let owner = ''
  let repo = ''

  const https = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(text)
  const ssh = /^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(text)

  if (https) {
    owner = https[1]
    repo = https[2]
  } else if (ssh) {
    owner = ssh[1]
    repo = ssh[2]
  } else {
    return null
  }

  repo = repo.replace(/\.git$/, '')
  if (!owner || !repo) return null
  return { owner, repo, slug: `${owner}--${repo}`, https: `https://github.com/${owner}/${repo}.git` }
}

function readSettings(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const mode = MODES.includes(raw.mode) ? raw.mode : 'local'
  return {
    mode,
    local: {
      name: typeof raw.local?.name === 'string' ? raw.local.name : '',
      path: typeof raw.local?.path === 'string' ? raw.local.path : '',
    },
    public: { url: typeof raw.public?.url === 'string' ? raw.public.url : '' },
    private: { url: typeof raw.private?.url === 'string' ? raw.private.url : '' },
  }
}

/** The directory the active mode reads from, or null when it is not set up. */
function activeRoot(settings) {
  if (settings.mode === 'local') {
    const path = settings.local.path.trim()
    if (!path) return null
    return {
      mode: 'local',
      name: settings.local.name.trim() || basename(path) || path,
      path: resolve(path),
    }
  }

  const parsed = parseGitHubUrl(settings[settings.mode].url)
  if (!parsed) return null
  return {
    mode: settings.mode,
    name: `${parsed.owner}/${parsed.repo}`,
    path: join(homedir(), '.dsh-knowledge-is-power', 'repos', parsed.slug),
    repo: parsed.https,
    slug: parsed.slug,
  }
}

async function scanRoot(root) {
  const files = []
  let truncated = false

  async function walk(dir, depth) {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) {
      if (files.length >= MAX_FILES) truncated = true
      return
    }

    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }

    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true
        return
      }
      if (entry.name.startsWith('.')) continue

      const full = join(dir, entry.name)

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile() || !MARKDOWN_EXT.test(entry.name)) continue

      try {
        const stat = await fs.stat(full)
        files.push({
          path: full,
          rel: relative(root.path, full).split(sep).join('/'),
          name: entry.name,
          size: stat.size,
          mtime: Math.round(stat.mtimeMs),
        })
      } catch {
        /* unreadable entry: skip */
      }
    }
  }

  await walk(root.path, 0)
  files.sort((a, b) => a.rel.localeCompare(b.rel, 'zh-Hans-CN'))
  return { ...root, files, truncated }
}

/** Cheap fingerprint of a file list, used to skip unchanged rescans. */
function signatureOf(files, truncated) {
  let hash = 2166136261
  for (const file of files) {
    const token = `${file.path}|${file.mtime}|${file.size}`
    for (let i = 0; i < token.length; i++) {
      hash ^= token.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
  }
  return `${files.length}:${truncated ? 1 : 0}:${hash >>> 0}`
}

/** Strip anything credential-shaped out of a git error before it leaves the Host. */
function sanitizeGitMessage(message, token) {
  let text = String(message || '')
  text = text.replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, 'AUTHORIZATION: basic ***')
  text = text.replace(/https:\/\/[^@\s]+@/g, 'https://***@')
  if (token && token.length >= 8) {
    text = text.split(token).join('***')
    const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
    text = text.split(basic).join('***')
  }
  return text
}

function isInside(rootPath, target) {
  const rel = relative(rootPath, target)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

export const inject = ['webServer']

export function apply(ctx, initialConfig) {
  let settings = readSettings(initialConfig)
  const credentials = ctx.get('credentials')

  const state = {
    generation: 0,
    scannedAt: 0,
    scanning: false,
    syncing: false,
    root: null,
    files: [],
    truncated: false,
    signature: null,
    lastScanMs: 0,
    error: null,
    lastSync: null,
  }

  async function readToken() {
    if (!credentials) return null
    try {
      const record = await credentials.readRecord(TOKEN_KEY)
      return record && typeof record.key === 'string' && record.key ? record.key : null
    } catch {
      return null
    }
  }

  async function tokenInfo() {
    if (!credentials) return { configured: false, writable: false, available: false }
    try {
      const info = await credentials.describeRecord(TOKEN_KEY)
      return { configured: Boolean(info.configured), writable: Boolean(info.writable), available: true }
    } catch {
      return { configured: false, writable: false, available: true }
    }
  }

  function gitAuthArgs(token) {
    if (!token) return []
    const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
    return ['-c', `http.extraheader=AUTHORIZATION: basic ${basic}`]
  }

  const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' }

  /** Clone the repository for a repository mode, or update an existing clone. */
  async function syncRepo(root, token) {
    const auth = gitAuthArgs(token)
    const dest = root.path

    let hasClone = false
    try {
      await fs.stat(join(dest, '.git'))
      hasClone = true
    } catch {
      hasClone = false
    }

    try {
      if (hasClone) {
        let branch = 'HEAD'
        try {
          const { stdout } = await execFileAsync('git', ['-C', dest, 'rev-parse', '--abbrev-ref', 'HEAD'], {
            env: gitEnv,
            timeout: 30000,
          })
          if (stdout.trim()) branch = stdout.trim()
        } catch {
          /* fall back to HEAD */
        }
        await execFileAsync('git', [...auth, '-C', dest, 'fetch', '--depth', '1', 'origin', branch], {
          env: gitEnv,
          timeout: GIT_TIMEOUT,
        })
        await execFileAsync('git', ['-C', dest, 'reset', '--hard', 'FETCH_HEAD'], {
          env: gitEnv,
          timeout: 60000,
        })
        return 'updated'
      }

      await fs.mkdir(join(homedir(), '.dsh-knowledge-is-power', 'repos'), { recursive: true })
      await execFileAsync('git', [...auth, 'clone', '--depth', '1', root.repo, dest], {
        env: gitEnv,
        timeout: GIT_TIMEOUT,
      })
      return 'cloned'
    } catch (error) {
      const detail = (error && (error.stderr || error.message)) || '未知错误'
      throw new Error(sanitizeGitMessage(detail, token))
    }
  }

  async function scan() {
    if (state.scanning) return
    state.scanning = true
    const startedAt = Date.now()
    try {
      const root = activeRoot(settings)
      state.root = root
      if (!root) {
        state.files = []
        state.truncated = false
        state.signature = null
        state.error = null
      } else {
        const scanned = await scanRoot(root)
        const signature = signatureOf(scanned.files, scanned.truncated)
        // Bump the generation only when the file set actually changed, so the
        // Client's poll can answer "unchanged" and skip the full payload.
        if (signature !== state.signature) {
          state.files = scanned.files
          state.truncated = scanned.truncated
          state.signature = signature
          state.generation += 1
        }
      }
      state.scannedAt = Date.now()
    } catch (error) {
      state.error = error && error.message ? error.message : String(error)
    } finally {
      state.scanning = false
      state.lastScanMs = Date.now() - startedAt
    }
  }

  // Nothing is rescanned on a timer. The list changes only on an explicit
  // request: the page's 刷新 button, saving the configuration, or a sync.
  void scan()

  /** Clone or update the active repository; a local directory needs no sync. */
  async function syncActive(options) {
    const opts = options || {}
    const root = activeRoot(settings)
    if (!root || root.mode === 'local') {
      return { skipped: true, reason: root ? 'local' : 'no-source' }
    }

    if (state.syncing && !opts.force) return { skipped: true, reason: 'busy' }
    state.syncing = true
    try {
      const token = root.mode === 'private' ? await readToken() : null
      if (root.mode === 'private' && !token) {
        throw new Error('私有仓库需要先填写 GitHub Token')
      }
      const action = await syncRepo(root, token)
      state.lastSync = { at: Date.now(), action, name: root.name }
      await scan()
      return { ok: true, action, path: root.path, name: root.name }
    } finally {
      state.syncing = false
    }
  }

  async function persist(next) {
    const entry = ctx.fiber && ctx.fiber.entry
    const editor = ctx.get('configEditor')
    if (entry === undefined || editor === undefined) {
      throw new Error('这个 profile 里无法保存配置（缺少 configEditor）')
    }
    const candidate = {
      ...(entry.config || {}),
      mode: next.mode,
      local: next.local,
      public: next.public,
      private: next.private,
    }
    await editor.edit(entry, () => candidate)
    return candidate
  }

  function applySettings(next) {
    settings = readSettings(next)
    state.lastScanMs = 0
    state.signature = null
    void scan()
  }

  /* ---------------------------------------------------------------- HTTP */

  function json(res, status, payload) {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  }

  async function readBody(req) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 256 * 1024) throw new Error('请求体过大')
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  async function configPayload() {
    const root = activeRoot(settings)
    return {
      mode: settings.mode,
      local: settings.local,
      public: settings.public,
      private: settings.private,
      token: await tokenInfo(),
      active: root
        ? { mode: root.mode, name: root.name, path: root.path, repo: root.repo || null }
        : null,
      reposDir: join(homedir(), '.dsh-knowledge-is-power', 'repos'),
    }
  }

  async function handleTree(res, url) {
    if (url.searchParams.get('refresh') === '1') await scan()

    const root = state.root
    json(res, 200, {
      generation: state.generation,
      scannedAt: state.scannedAt,
      lastScanMs: Math.round(state.lastScanMs || 0),
      scanning: state.scanning,
      syncing: state.syncing,
      error: state.error,
      lastSync: state.lastSync,
      roots: root
        ? [
            {
              name: root.name,
              path: root.path,
              mode: root.mode,
              repo: root.repo || null,
              truncated: state.truncated,
              files: state.files,
            },
          ]
        : [],
    })
  }

  async function handleFile(res, url) {
    const requested = url.searchParams.get('path')
    if (!requested) return json(res, 400, { error: '缺少 path' })

    let target
    try {
      target = await fs.realpath(resolve(requested))
    } catch {
      return json(res, 404, { error: '文件不存在' })
    }

    const root = activeRoot(settings)
    let allowed = false
    if (root) {
      try {
        const rootReal = await fs.realpath(root.path)
        allowed = isInside(rootReal, target)
      } catch {
        allowed = false
      }
    }
    if (!allowed) return json(res, 403, { error: '路径不在当前来源内' })
    if (!MARKDOWN_EXT.test(target)) return json(res, 415, { error: '只提供 Markdown 文件' })

    try {
      const stat = await fs.stat(target)
      if (stat.size > MAX_FILE_BYTES) {
        return json(res, 413, { error: `文件超过 ${MAX_FILE_BYTES} 字节`, size: stat.size })
      }
      json(res, 200, {
        path: target,
        name: basename(target),
        size: stat.size,
        mtime: Math.round(stat.mtimeMs),
        content: await fs.readFile(target, 'utf8'),
      })
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  /** List one directory for the picker: sub-directories plus Markdown files. */
  async function handleBrowse(res, url) {
    const requested = url.searchParams.get('path')
    const target = requested ? resolve(requested) : homedir()

    let real
    try {
      real = await fs.realpath(target)
    } catch {
      return json(res, 404, { error: '目录不存在' })
    }

    let stat
    try {
      stat = await fs.stat(real)
    } catch {
      return json(res, 404, { error: '目录不可读' })
    }
    if (!stat.isDirectory()) return json(res, 400, { error: '这不是一个目录' })

    const entries = []
    try {
      for (const entry of await fs.readdir(real, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const full = join(real, entry.name)
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
          entries.push({ name: entry.name, path: full, kind: 'dir' })
        } else if (entry.isFile() && MARKDOWN_EXT.test(entry.name)) {
          let size = 0
          try {
            size = (await fs.stat(full)).size
          } catch {
            size = 0
          }
          entries.push({ name: entry.name, path: full, kind: 'file', size })
        }
      }
    } catch (error) {
      return json(res, 500, { error: error && error.message ? error.message : String(error) })
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-Hans-CN')
    })

    const parent = dirname(real)
    json(res, 200, {
      path: real,
      parent: parent === real ? null : parent,
      entries,
    })
  }

  async function handleSaveConfig(req, res) {
    let body
    try {
      body = await readBody(req)
    } catch (error) {
      return json(res, 400, { error: error.message })
    }

    const mode = MODES.includes(body.mode) ? body.mode : settings.mode
    const next = readSettings({
      mode,
      local: body.local !== undefined ? body.local : settings.local,
      public: body.public !== undefined ? body.public : settings.public,
      private: body.private !== undefined ? body.private : settings.private,
    })

    // Validate the newly active mode before saving it.
    if (next.mode === 'local') {
      if (!next.local.path.trim()) return json(res, 400, { error: '请填写本地目录路径' })
      try {
        const stat = await fs.stat(resolve(next.local.path))
        if (!stat.isDirectory()) return json(res, 400, { error: '该路径不是目录' })
      } catch {
        return json(res, 400, { error: '目录不存在：' + next.local.path })
      }
    } else {
      const url = next[next.mode].url
      if (!url.trim()) return json(res, 400, { error: '请填写仓库地址' })
      if (!parseGitHubUrl(url)) {
        return json(res, 400, { error: '只支持 GitHub 仓库地址，例如 https://github.com/owner/repo' })
      }
    }

    // A private repository cannot sync without a token, so refuse the switch
    // instead of saving a mode that would never produce documents.
    if (next.mode === 'private' && !(await readToken())) {
      return json(res, 400, { error: '私有仓库需要先填写 GitHub Token' })
    }

    try {
      await persist(next)
    } catch (error) {
      return json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
    applySettings(next)

    let sync = null
    if (next.mode !== 'local') {
      try {
        sync = await syncActive({ force: true })
      } catch (error) {
        sync = { error: error && error.message ? error.message : String(error) }
      }
    }

    json(res, 200, { ok: true, sync, ...(await configPayload()) })
  }

  async function handleToken(req, res) {
    if (!credentials) return json(res, 500, { error: '这个 profile 没有凭据服务' })

    let body
    try {
      body = await readBody(req)
    } catch (error) {
      return json(res, 400, { error: error.message })
    }

    const token = String(body.token || '').trim()
    if (!token) return json(res, 400, { error: 'Token 不能为空' })
    if (/\s/.test(token)) return json(res, 400, { error: 'Token 里不能有空白字符' })

    try {
      await credentials.modifyRecord(TOKEN_KEY, async () => ({ kind: 'api-key', key: token }))
      json(res, 200, { ok: true, token: await tokenInfo() })
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  async function handleDeleteToken(res) {
    if (!credentials) return json(res, 500, { error: '这个 profile 没有凭据服务' })
    try {
      await credentials.deleteRecord(TOKEN_KEY)
      json(res, 200, { ok: true, token: await tokenInfo() })
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  async function handleSync(res) {
    try {
      const result = await syncActive({ force: true })
      json(res, 200, { ok: true, sync: result, ...(await configPayload()) })
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      // Read routes stay anonymous; writes are gated by a custom header below.
      auth: 'anonymous',
      async handler(req, res) {
        const url = new URL(req.url || '/', 'http://localhost')
        const sub = url.pathname.slice(ROUTE_PREFIX.length) || '/'
        const method = req.method || 'GET'

        try {
          if (method === 'GET' || method === 'HEAD') {
            if (sub === '/tree' || sub === '/tree/') return await handleTree(res, url)
            if (sub === '/file' || sub === '/file/') return await handleFile(res, url)
            if (sub === '/config' || sub === '/config/') return json(res, 200, await configPayload())
            if (sub === '/browse' || sub === '/browse/') {
              // Enumerating the filesystem is only for the same-origin page, which
              // can set this header; a cross-origin page would need a preflight.
              if (req.headers[WRITE_HEADER] !== '1') {
                return json(res, 403, { error: '缺少访问标记' })
              }
              return await handleBrowse(res, url)
            }
            return json(res, 404, { error: '未知路由', sub })
          }

          if (method === 'POST' || method === 'DELETE') {
            // A cross-origin page cannot set this header without a preflight,
            // which this route never answers.
            if (req.headers[WRITE_HEADER] !== '1') {
              return json(res, 403, { error: '缺少写入标记' })
            }
            if (method === 'DELETE' && (sub === '/token' || sub === '/token/')) {
              return await handleDeleteToken(res)
            }
            if (method === 'POST') {
              if (sub === '/config' || sub === '/config/') return await handleSaveConfig(req, res)
              if (sub === '/token' || sub === '/token/') return await handleToken(req, res)
              if (sub === '/sync' || sub === '/sync/') return await handleSync(res)
            }
            return json(res, 404, { error: '未知路由', sub })
          }

          json(res, 405, { error: '不支持的方法' })
        } catch (error) {
          json(res, 500, { error: error && error.message ? error.message : String(error) })
        }
      },
    }),
  )
}
