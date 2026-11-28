/**
 * 文档仓 / Doc Vault — Host half.
 *
 * Scans a local directory or a GitHub repository for Markdown files and serves
 * them to the panel. Repository access uses a Deploy Key generated here on
 * first use: the private half stays in ~/.dsh-doc-vault/keys and never
 * leaves the machine, and the public half is copied into the repository's
 * Deploy keys by the user. That keeps credentials out of the URL and out of the
 * page.
 *
 * Routes (all under /doc-vault):
 *   GET  /tree            the scanned file list
 *   GET  /file?path=      one document
 *   GET  /config          mode, settings, deploy key presence
 *   POST /config          write the settings
 *   POST /sync            re-read the active source
 *   GET  /browse?path=    directory listing for the picker
 *   GET  /key             the Deploy Key public half + fingerprint
 *   POST /check           gh/git availability and read/write reachability
 */

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const ROUTE_PREFIX = '/doc-vault'
const MARKDOWN_EXT = /\.(md|markdown|mdx)$/i
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out',
  '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__',
  'target', 'vendor', '.idea', '.vscode',
])
const MIN_INTERVAL = 10
const MAX_INTERVAL = 120
const DEFAULT_INTERVAL = 30
const MAX_FILES = 5000
const MAX_DEPTH = 12
const MAX_FILE_BYTES = 2 * 1024 * 1024
const WRITE_HEADER = 'x-mdb-write'
// Everything the plugin keeps on disk lives here: the generated key and the
// repository clones. The directory was named after the plugin's old name.
const DATA_DIR = join(homedir(), '.dsh-doc-vault')
const LEGACY_DATA_DIR = join(homedir(), '.dsh-knowledge-is-power')
const KEY_DIR = join(DATA_DIR, 'keys')
const KEY_PATH = join(KEY_DIR, 'id_ed25519')

const MODES = ['local', 'repo']
// The two repository modes were merged; old profiles still say public/private.
const LEGACY_MODES = new Set(['public', 'private'])
const GIT_TIMEOUT = 240000

/** Accept only GitHub HTTPS or SSH remotes, and derive a stable local slug. */
/** The Deploy Key used for every repository operation. */
let cachedKey = null

/** The public half plus a short fingerprint; the private half never leaves disk. */
async function deployKey() {
  if (cachedKey) return cachedKey
  await fs.mkdir(KEY_DIR, { recursive: true, mode: 0o700 })
  let present = true
  try {
    await fs.stat(KEY_PATH)
  } catch {
    present = false
  }
  if (!present) {
    await execFileAsync(
      'ssh-keygen',
      ['-t', 'ed25519', '-N', '', '-C', 'dsh-doc-vault', '-f', KEY_PATH],
      { timeout: 30000 },
    )
    try {
      await fs.chmod(KEY_PATH, 0o600)
    } catch {
      /* best effort */
    }
  }
  const publicKey = (await fs.readFile(`${KEY_PATH}.pub`, 'utf8')).trim()
  let fingerprint = ''
  try {
    const { stdout } = await execFileAsync('ssh-keygen', ['-l', '-f', `${KEY_PATH}.pub`], { timeout: 15000 })
    const hit = /SHA256:[A-Za-z0-9+/=]+/.exec(stdout)
    if (hit) fingerprint = hit[0]
  } catch {
    /* a missing fingerprint is cosmetic */
  }
  cachedKey = { publicKey, fingerprint, path: KEY_PATH }
  return cachedKey
}

/**
 * ssh's command line, so git uses this key and nothing else. accept-new keeps
 * the first connection working without prompting, which a GUI has no way to do.
 */
async function sshEnv() {
  const key = await deployKey()
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'echo',
    GIT_SSH_COMMAND: `ssh -i ${JSON.stringify(key.path)} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15`,
  }
}

/** Run a command and describe the outcome without throwing. */
async function probe(command, args, options) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: 30000,
      ...options,
    })
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: false, missing: true }
    return {
      ok: false,
      stdout: String((error && error.stdout) || ''),
      stderr: String((error && (error.stderr || error.message)) || ''),
    }
  }
}

function parseGitHubUrl(value) {
  const text = String(value || '').trim()
  if (!text) return null

  let owner = ''
  let repo = ''

  // A pasted browser URL often carries a branch: .../tree/main or /blob/main/x.
  const https = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/[^?#]*)?(?:[?#].*)?$/.exec(text)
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
  return {
    owner,
    repo,
    slug: `${owner}--${repo}`,
    https: `https://github.com/${owner}/${repo}.git`,
    ssh: `git@github.com:${owner}/${repo}.git`,
  }
}

function readSettings(config) {
  const raw = config && typeof config === 'object' ? config : {}
  // A profile written before the merge says public/private and keeps the URL in
  // that key, so it is read back into the single repository slot.
  const legacy = LEGACY_MODES.has(raw.mode)
  const mode = legacy ? 'repo' : MODES.includes(raw.mode) ? raw.mode : 'local'
  const migrated = legacy
    ? (raw.private?.url || raw.public?.url || '')
    : ''
  const url =
    typeof raw.repo?.url === 'string' ? raw.repo.url : typeof migrated === 'string' ? migrated : ''
  // 0 disables the background poll; the UI offers 10..120.
  let interval = Number.isFinite(raw.refresh?.interval) ? Math.round(raw.refresh.interval) : DEFAULT_INTERVAL
  if (interval !== 0) interval = Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, interval))
  return {
    mode,
    local: {
      name: typeof raw.local?.name === 'string' ? raw.local.name : '',
      path: typeof raw.local?.path === 'string' ? raw.local.path : '',
    },
    repo: { url },
    refresh: { interval },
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

  const parsed = parseGitHubUrl(settings.repo.url)
  if (!parsed) return null
  return {
    mode: 'repo',
    name: `${parsed.owner}/${parsed.repo}`,
    path: join(homedir(), '.dsh-doc-vault', 'repos', parsed.slug),
    // SSH, so the Deploy Key is what authenticates; no secret in the URL.
    repo: parsed.ssh,
    owner: parsed.owner,
    repoName: parsed.repo,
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
function sanitizeGitMessage(message) {
  return String(message || '')
    // Never echo a credential-bearing remote back to the page.
    .replace(/https:\/\/[^@\s]+@/g, 'https://')
    .replace(/x-access-token:[^@\s]*/g, 'x-access-token:***')
    .trim()
}

function isInside(rootPath, target) {
  const rel = relative(rootPath, target)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

export const inject = ['webServer']

/**
 * The plugin used to keep its data in `~/.dsh-knowledge-is-power`. Move it once
 * so an existing key and clone keep working instead of being regenerated.
 */
async function migrateDataDir() {
  try {
    await fs.stat(DATA_DIR)
    return
  } catch {
    // no new directory yet
  }
  try {
    await fs.stat(LEGACY_DATA_DIR)
  } catch {
    return
  }
  try {
    await fs.rename(LEGACY_DATA_DIR, DATA_DIR)
    console.log('[doc-vault] moved data from', LEGACY_DATA_DIR, 'to', DATA_DIR)
  } catch (error) {
    console.warn('[doc-vault] could not move', LEGACY_DATA_DIR, error && error.message)
  }
}

export function apply(ctx, initialConfig) {
  let settings = readSettings(initialConfig)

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
    lastPoll: null,
    head: null,
  }



  /** Clone the repository for a repository mode, or update an existing clone. */
  /**
   * Git with gh's credential helper. The Deploy Key is the intended channel, but
   * a machine already signed in to gh can still reach the repository, and
   * refusing to use it would break a setup that worked a minute ago.
   */
  async function ghEnv() {
    return {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: 'echo',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '!gh auth git-credential',
    }
  }

  /**
   * Whether gh exists and is signed in. Cached briefly: a single sync used to
   * ask twice, paying `gh auth status` every time.
   */
  let ghCache = { at: 0, ok: false }
  async function ghReady() {
    if (Date.now() - ghCache.at < 60000) return ghCache.ok
    const version = await probe('gh', ['--version'])
    let ok = false
    if (version.ok) {
      const auth = await probe('gh', ['auth', 'status'])
      ok = auth.ok
    }
    ghCache = { at: Date.now(), ok }
    return ok
  }

  /** The commit the clone is currently sitting on, or null when there is none. */
  async function localHead(dest) {
    const out = await probe('git', ['-C', dest, 'rev-parse', 'HEAD'])
    const sha = out.ok ? out.stdout.trim() : ''
    if (!/^[0-9a-f]{40}$/.test(sha)) return null
    const branch = await probe('git', ['-C', dest, 'rev-parse', '--abbrev-ref', 'HEAD'])
    return { commit: sha, branch: branch.ok ? branch.stdout.trim() : '' }
  }

  /**
   * The remote's head commit through git alone: one ref advertisement, no
   * objects. This is what the background poll runs, so it stays a single
   * `ls-remote` per interval and never touches the REST API.
   */
  async function remoteHead(root, branch) {
    const want = branch || 'HEAD'
    const env = await sshEnv()
    const remote = await probe('git', ['ls-remote', root.repo, want], { env })
    if (remote.ok) {
      const line = remote.stdout.split('\n').find((row) => row.trim())
      const sha = line ? line.trim().split(/\s+/)[0] : ''
      if (/^[0-9a-f]{40}$/.test(sha)) return { commit: sha, via: 'ls-remote' }
    }
    return null
  }

  async function syncRepo(root) {
    const dest = root.path
    let hasClone = false
    try {
      await fs.stat(join(dest, '.git'))
      hasClone = true
    } catch {
      hasClone = false
    }

    // Try the Deploy Key first; fall back to gh only when it is clearly the
    // credential that is missing, not when the repository itself is absent.
    const ghOk = await ghReady()
    const channels = [{ name: 'deploy-key', env: await sshEnv(), url: root.repo }]
    if (ghOk) {
      channels.push({
        name: 'gh',
        env: await ghEnv(),
        url: `https://github.com/${root.name}.git`,
      })
    }

    // A cheap look first: when the clone already sits on the remote's head there
    // is nothing to fetch, and a fetch would still pay the same handshake.
    if (hasClone) {
      const local = await localHead(dest)
      const remote = await remoteHead(root, local && local.branch)
      if (local && remote && local.commit === remote.commit) {
        return { action: 'up-to-date', commit: local.commit, remote: remote.commit, via: remote.via }
      }
    }

    let lastError = null
    for (const channel of channels) {
      try {
        if (hasClone) {
          // The clone remembers its origin, so a channel switch also needs the
          // remote rewritten when it moves between ssh and https.
          const current = await probe('git', ['-C', dest, 'remote', 'get-url', 'origin'], { env: channel.env })
          if (current.ok && current.stdout.trim() && current.stdout.trim() !== channel.url) {
            await probe('git', ['-C', dest, 'remote', 'set-url', 'origin', channel.url], { env: channel.env })
          }
          let branch = 'HEAD'
          const head = await probe('git', ['-C', dest, 'rev-parse', '--abbrev-ref', 'HEAD'], { env: channel.env })
          if (head.ok && head.stdout.trim()) branch = head.stdout.trim()
          await execFileAsync('git', ['-C', dest, 'fetch', '--depth', '1', 'origin', branch], {
            env: channel.env,
            timeout: GIT_TIMEOUT,
          })
          await execFileAsync('git', ['-C', dest, 'reset', '--hard', 'FETCH_HEAD'], {
            env: channel.env,
            timeout: 60000,
          })
          const after = await localHead(dest)
          return { action: 'updated', commit: after ? after.commit : null, via: channel.name }
        }

        await fs.mkdir(join(homedir(), '.dsh-doc-vault', 'repos'), { recursive: true })
        await execFileAsync('git', ['clone', '--depth', '1', channel.url, dest], {
          env: channel.env,
          timeout: GIT_TIMEOUT,
        })
        const after = await localHead(dest)
        return { action: 'cloned', commit: after ? after.commit : null, via: channel.name }
      } catch (error) {
        lastError = error
        const detail = (error && (error.stderr || error.message)) || ''
        const authProblem = /permission denied|could not read from remote|authentication failed|repository not found|403|401/i.test(detail)
        // Only a credential problem is worth another channel; a missing
        // repository fails the same way everywhere.
        if (!authProblem) break
      }
    }

    const detail = (lastError && (lastError.stderr || lastError.message)) || '未知错误'
    throw new Error(sanitizeGitMessage(detail))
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
      // The page shows which commit the clone sits on, so it can tell whether a
      // sync actually changed anything.
      if (root && root.mode !== 'local') {
        const head = await localHead(root.path)
        state.head = head ? { commit: head.commit, branch: head.branch } : null
      } else {
        state.head = null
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
  // Before the first scan: an older install's clone and key live in the old
  // directory, and the scan would otherwise report a missing root.
  void migrateDataDir().then(() => scan())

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
      const result = await syncRepo(root)
      state.lastSync = {
        at: Date.now(),
        action: result.action,
        commit: result.commit || null,
        via: result.via || null,
        name: root.name,
      }
      await scan()
      return {
        ok: true,
        action: result.action,
        commit: result.commit || null,
        via: result.via || null,
        path: root.path,
        name: root.name,
      }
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
      repo: next.repo,
      refresh: next.refresh,
    }
    await editor.edit(entry, () => candidate)
    return candidate
  }

  function applySettings(next) {
    const previous = (settings.refresh && settings.refresh.interval) || 0
    settings = readSettings(next)
    state.lastScanMs = 0
    state.signature = null
    // The interval may have changed; a running timer keeps the old period.
    if (((settings.refresh && settings.refresh.interval) || 0) !== previous) startPolling()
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

  /** What the settings page needs to show and copy: never the private half. */
  async function publicKeyPayload() {
    try {
      const key = await deployKey()
      return {
        generated: true,
        publicKey: key.publicKey,
        fingerprint: key.fingerprint,
        path: key.path,
      }
    } catch (error) {
      return {
        generated: false,
        publicKey: '',
        fingerprint: '',
        error: error && error.message ? error.message : String(error),
      }
    }
  }

  /**
   * Whether this machine can actually reach the repository.
   *
   * The write probe is a dry-run push: it asks the remote to validate the
   * update and sends no objects, so nothing is written while the answer still
   * reflects the real permission.
   */
  async function runCheck() {
    const root = activeRoot(settings)
    const isRepo = Boolean(root && root.mode === 'repo')
    const result = {
      repo: isRepo ? root.name : null,
      checkedAt: Date.now(),
      git: { installed: false, version: '' },
      gh: { installed: false, version: '', authed: false, user: '' },
      key: { generated: false, fingerprint: '' },
      read: { ok: null, via: null, message: '' },
      write: { ok: null, via: null, message: '' },
    }

    const keyPayload = await publicKeyPayload()
    result.key = { generated: keyPayload.generated, fingerprint: keyPayload.fingerprint }

    // ---- tooling ----
    const gitVersion = await probe('git', ['--version'])
    if (gitVersion.ok) {
      result.git = { installed: true, version: gitVersion.stdout.trim() }
    }
    const ghVersion = await probe('gh', ['--version'])
    if (ghVersion.ok) {
      const first = ghVersion.stdout.split('\n')[0].trim()
      result.gh = { installed: true, version: first, authed: false, user: '' }
      const auth = await probe('gh', ['auth', 'status'])
      if (auth.ok) {
        result.gh.authed = true
        const who = await probe('gh', ['api', 'user', '--jq', '.login'])
        if (who.ok) result.gh.user = who.stdout.trim()
      }
    }

    if (!isRepo) {
      result.read = { ok: null, via: null, message: '还没有填写 GitHub 仓库地址' }
      result.write = { ok: null, via: null, message: '' }
      return result
    }
    if (!result.git.installed) {
      result.read = { ok: false, via: null, message: '没有找到 git，无法读取仓库' }
      result.write = { ok: false, via: null, message: '没有找到 git' }
      return result
    }

    // ---- read: ask the remote for its refs, nothing is downloaded ----
    const env = await sshEnv()
    const lsRemote = await probe('git', ['ls-remote', '--heads', root.repo], { env })
    const gitRead = lsRemote.ok
    let ghRead = null
    let ghPush = null
    if (result.gh.authed) {
      const seen = await probe('gh', ['api', `repos/${root.name}`, '--jq', '.full_name'])
      ghRead = seen.ok
      if (seen.ok) {
        const perm = await probe('gh', ['api', `repos/${root.name}`, '--jq', '.permissions.push'])
        if (perm.ok) ghPush = perm.stdout.trim() === 'true'
      }
    }
    if (gitRead) {
      result.read = { ok: true, via: 'git', message: '可以用 Deploy Key 读取' }
    } else if (ghRead) {
      // Two different channels: the plugin syncs over git, so a working gh does
      // not make the repository readable — it just means the account can see it.
      result.read = {
        ok: true,
        via: 'gh',
        message: 'gh 已登录且能读，但同步走 git：还要把公钥加到仓库的 Deploy keys',
      }
    } else {
      const detail = String(lsRemote.stderr || lsRemote.stdout || '').trim()
      const denied = /denied|not allowed|Permission denied|repository not found|Could not read from remote/i.test(detail)
      result.read = {
        ok: false,
        via: null,
        message: denied
          ? 'Deploy Key 无法读取该仓库：请把公钥加到仓库的 Deploy keys（私有仓库必须加）'
          : detail.split('\n')[0] || '读取失败',
      }
    }

    // ---- write ----
    // Without a readable remote there is nothing to push from; report what gh
    // says instead of attempting a clone that cannot work.
    if (!gitRead) {
      if (ghPush === null) {
        result.write = { ok: null, via: null, message: '读不通，先解决读取问题' }
      } else {
        result.write = {
          ok: ghPush,
          via: 'gh',
          message: ghPush
            ? 'gh 报告有 push 权限；同步仍需要可用的 Deploy Key'
            : 'gh 报告只有读权限（仓库权限不足或受保护分支）',
        }
      }
      return result
    }

    const dest = root.path
    let hasClone = false
    try {
      await fs.stat(join(dest, '.git'))
      hasClone = true
    } catch {
      hasClone = false
    }
    if (!hasClone) {
      await fs.mkdir(join(homedir(), '.dsh-doc-vault', 'repos'), { recursive: true })
      const clone = await probe('git', ['clone', '--depth', '1', root.repo, dest], { env })
      if (!clone.ok) {
        result.write = {
          ok: result.read.ok === true ? false : null,
          via: null,
          message: '先克隆才能测试写权限，克隆失败',
        }
        return result
      }
    }

    const branchProbe = await probe('git', ['-C', dest, 'rev-parse', '--abbrev-ref', 'HEAD'], { env })
    const branch = branchProbe.ok && branchProbe.stdout.trim() ? branchProbe.stdout.trim() : 'HEAD'
    const dryRun = await probe(
      'git',
      ['-C', dest, 'push', '--dry-run', 'origin', `HEAD:refs/heads/${branch}`],
      { env },
    )
    if (dryRun.ok) {
      result.write = { ok: true, via: 'git', message: '可以写入（已用 dry-run 验证，未真正推送）' }
    } else if (ghPush === true) {
      result.write = {
        ok: true,
        via: 'gh',
        message: 'gh 报告有 push 权限；Deploy Key 本身没有写权限（需勾选 Allow write access）',
      }
    } else {
      const detail = String(dryRun.stderr || dryRun.stdout || '').trim()
      const readOnly = /read-only|not authorized to push|hook declined|protected branch/i.test(detail)
      result.write = {
        ok: false,
        via: 'git',
        message: readOnly
          ? '这个 Deploy Key 没有写权限：需要在仓库 Deploy keys 里勾选 Allow write access（受保护分支另说）'
          : detail.split('\n').slice(-2).join(' ').trim() || '写入测试失败',
      }
    }
    return result
  }

  async function handleCheck(res) {
    try {
      json(res, 200, await runCheck())
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  async function configPayload() {
    const root = activeRoot(settings)
    return {
      mode: settings.mode,
      local: settings.local,
      repo: settings.repo,
      refresh: settings.refresh,
      key: await publicKeyPayload(),
      active: root
        ? { mode: root.mode, name: root.name, path: root.path, repo: root.repo || null }
        : null,
      reposDir: join(homedir(), '.dsh-doc-vault', 'repos'),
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
      lastPoll: state.lastPoll || null,
      head: state.head,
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

  /** Why the active source cannot produce documents yet, if it cannot. */
  async function describeIncomplete(next) {
    if (next.mode === 'local') {
      const path = next.local.path.trim()
      if (!path) return '请选择本地目录'
      try {
        const stat = await fs.stat(resolve(path))
        if (!stat.isDirectory()) return '该路径不是目录'
      } catch {
        return '目录不存在：' + path
      }
      return null
    }
    const url = (next.repo.url || '').trim()
    if (!url) return '请填写仓库地址'
    if (!parseGitHubUrl(url)) return '只支持 GitHub 仓库地址，例如 https://github.com/owner/repo'
    return null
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
      repo: body.repo !== undefined ? body.repo : settings.repo,
      refresh: body.refresh !== undefined ? body.refresh : settings.refresh,
    })

    // Settings are saved whatever they currently say: a half-filled source is a
    // normal state while the user is editing, and refusing the write would make
    // the page fight its own controls. The source is validated when it is read.
    const notice = await describeIncomplete(next)

    try {
      await persist(next)
    } catch (error) {
      return json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
    applySettings(next)

    let sync = null
    if (next.mode !== 'local' && !notice) {
      try {
        sync = await syncActive({ force: true })
      } catch (error) {
        sync = { error: error && error.message ? error.message : String(error) }
      }
    }

    json(res, 200, { ok: true, sync, notice, ...(await configPayload()) })
  }

  async function handleSync(res) {
    try {
      const result = await syncActive({ force: true })
      json(res, 200, { ok: true, sync: result, ...(await configPayload()) })
    } catch (error) {
      json(res, 500, { error: error && error.message ? error.message : String(error) })
    }
  }

  /**
   * Background poll: ask the remote for its head on an interval, and only fetch
   * when it moved. One `ls-remote` per tick, so the remote sees a single SSH
   * connection — the same cost as opening the page, not a clone.
   */
  let pollTimer = null
  let polling = false

  async function pollOnce() {
    if (polling) return
    const root = activeRoot(settings)
    if (!root || root.mode === 'local') return
    // A manual sync or a scan already in flight wins; skip this tick.
    if (state.syncing || state.scanning) {
      state.lastPoll = { at: Date.now(), action: 'skipped' }
      return
    }

    polling = true
    try {
      const before = state.head && state.head.commit
      const result = await syncActive({ force: true })
      if (!result || !result.ok) return
      state.lastPoll = {
        at: Date.now(),
        action: result.action,
        commit: result.commit || null,
        via: result.via || null,
      }
      // Only tell the page when something actually changed.
      if (result.action !== 'up-to-date' && result.commit !== before) {
        state.generation += 1
      }
    } catch (error) {
      state.lastPoll = { at: Date.now(), action: 'error', error: String((error && error.message) || error) }
    } finally {
      polling = false
    }
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  function startPolling() {
    stopPolling()
    const seconds = settings.refresh && settings.refresh.interval
    if (!seconds) return
    pollTimer = setInterval(() => void pollOnce(), seconds * 1000)
    // Never hold the process open on its own account.
    if (pollTimer.unref) pollTimer.unref()
  }

  startPolling()
  // The startup scan is already walking the disk; polling now would bail out on
  // `state.scanning` and skip the first tick entirely.
  const firstPoll = setTimeout(() => void pollOnce(), 5000)
  if (firstPoll.unref) firstPoll.unref()

  ctx.effect(() => () => stopPolling())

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
            if (sub === '/key' || sub === '/key/') {
              // The page may copy the public half; the private half stays on disk.
              if (req.headers[WRITE_HEADER] !== '1') {
                return json(res, 403, { error: '缺少访问标记' })
              }
              return json(res, 200, await publicKeyPayload())
            }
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
            if (method === 'POST') {
              if (sub === '/config' || sub === '/config/') return await handleSaveConfig(req, res)
              if (sub === '/check' || sub === '/check/') return await handleCheck(res)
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
