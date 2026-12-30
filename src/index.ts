// @rootweave/action-dependency-audit: the npm dependencies bundled into the GitHub Actions a workflow uses, and their
// known vulnerabilities. Not released yet; see README.md.
import { bunProductionDependencies } from './bun.js'
import { type BytesFetcher, inBundle, literals, untar } from './confirm.js'
import { pnpmProductionDependencies } from './pnpm.js'
import { yarnProductionDependencies } from './yarn.js'

export { bunProductionDependencies } from './bun.js'
export { pnpmProductionDependencies } from './pnpm.js'
export { parseYarnLock, yarnProductionDependencies } from './yarn.js'

/** A step's `uses:` value split into its parts, or null for local actions (./path) and Docker images (docker://). */
export interface ActionRef { owner: string, repo: string, path: string, ref: string }

export function parseUses (uses: string): ActionRef | null {
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)((?:\/[^@\s]+)?)@([^\s@]+)$/.exec(uses.trim())
  if (m === null) return null
  const path = (m[3] as string).replace(/^\//, '')
  // No traversal, also not percent-encoded or with backslashes (URLs normalize them).
  if (/[%\\]/.test(path) || path.split('/').some((x) => x === '..' || x === '.')) return null
  return { owner: m[1] as string, repo: m[2] as string, path, ref: m[4] as string }
}

/**
 * The `uses:` values in a workflow or action.yml file (steps' actions and jobs' reusable workflows). Workflow files
 * write `uses` as a plain or quoted scalar on its own key; a regular expression over the lines is enough, and it keeps
 * the package free of a YAML dependency. Comments (`# v4.1.1` after a SHA) are dropped.
 */
export function usesIn (text: string): string[] {
  return usesWithLines(text).map((u) => u.uses)
}

/** usesIn() with each value's line number (1-based). */
export function usesWithLines (text: string): Array<{ uses: string, line: number }> {
  const out: Array<{ uses: string, line: number }> = []
  text.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*(?:-\s+)?["']?uses["']?:\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))/.exec(line)
    if (m !== null) { out.push({ uses: (m[1] ?? m[2] ?? m[3] ?? '').trim(), line: i + 1 }); return }
    // Flow style: "- { name: x, uses: owner/repo@v1, with: {...} }".
    for (const f of line.matchAll(/[{,]\s*["']?uses["']?:\s*(?:"([^"]*)"|'([^']*)'|([^\s,}#]+))/g)) out.push({ uses: (f[1] ?? f[2] ?? f[3] ?? '').trim(), line: i + 1 })
  })
  return out
}

/** Where a top-level `uses:` is written (a workflow file and line), for SARIF. */
export interface Origin { file: string, line: number }

/** How an action runs (action.yml `runs.using`): node (node16/20/24), composite, docker, or unknown. */
export function actionKind (actionYml: string): 'node' | 'composite' | 'docker' | 'unknown' {
  const m = /^\s*using:\s*["']?([\w.-]+)["']?/m.exec(actionYml)
  const using = m?.[1]?.toLowerCase() ?? ''
  if (using.startsWith('node')) return 'node'
  if (using === 'composite') return 'composite'
  if (using === 'docker') return 'docker'
  return 'unknown'
}

/**
 * The production dependencies (name, version) in a package-lock.json or npm-shrinkwrap.json: lockfileVersion 2 and 3
 * ("packages"; aliases by their `name`; `devOptional` kept, since a production install keeps optional packages), and
 * lockfileVersion 1 (the nested "dependencies" tree, without `dev: true` entries). Null if not a lockfile, or if
 * `workspace` is given and the lockfile has no such package. Dependencies that the lockfile does not resolve (other
 * than optional and peer dependencies) are added to `unresolved`, if given.
 */
export function lockedProductionDependencies (lockText: string, workspace = '', unresolved?: string[]): Array<{ name: string, version: string }> | null {
  let lock: unknown
  try { lock = JSON.parse(lockText) } catch { return null }
  if (typeof lock !== 'object' || lock === null) return null
  const out = new Map<string, { name: string, version: string }>()
  const add = (name: string, version: string): void => { if (/^\d/.test(version)) out.set(`${name}@${version}`, { name, version }) }
  const packages = (lock as { packages?: unknown }).packages
  const pkgs = typeof packages === 'object' && packages !== null ? packages as Record<string, unknown> : undefined
  if (pkgs !== undefined && workspace !== '' && pkgs[workspace] === undefined) return null
  const listsDeps = (e: unknown): boolean => typeof e === 'object' && e !== null && ['dependencies', 'optionalDependencies'].some((k) => typeof (e as Record<string, unknown>)[k] === 'object')
  // The action's workspace, if the lockfile has it (even without dependencies), else the root if it lists some.
  if (pkgs !== undefined && ((workspace !== '' && pkgs[workspace] !== undefined) || listsDeps(pkgs['']))) {
    // The production closure from the package (the action's workspace, or the root): its dependencies and
    // optionalDependencies, resolved as Node resolves them (nested node_modules first, then up to the root).
    const pk = packages as Record<string, { version?: unknown, name?: unknown, link?: unknown, resolved?: unknown, dev?: unknown, dependencies?: unknown, optionalDependencies?: unknown, peerDependencies?: unknown }>
    const startPath = pk[workspace] !== undefined ? workspace : ''
    const resolve = (name: string, from: string): string | null => {
      let base = from
      for (let guard = 0; guard < 100; guard++) {
        const candidate = base === '' ? `node_modules/${name}` : `${base}/node_modules/${name}`
        if (pk[candidate] !== undefined) return candidate
        if (base === '') return null
        const i = base.lastIndexOf('/node_modules/')
        base = i >= 0 ? base.slice(0, i) : ''
      }
      return null
    }
    const seen = new Set<string>()
    const stack: Array<[string, string, boolean]> = []
    const push = (from: string): void => {
      const e = pk[from]
      // Peers too: npm installs them, and a bundler includes what is required.
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
        const deps = e?.[field]
        if (typeof deps === 'object' && deps !== null) for (const n of Object.keys(deps)) stack.push([n, from, field !== 'dependencies'])
      }
    }
    push(startPath)
    while (stack.length > 0) {
      const [name, from, optional] = stack.pop() as [string, string, boolean]
      let path = resolve(name, from)
      if (path === null) { if (!optional) unresolved?.push(from === '' ? name : `${from} > ${name}`); continue }
      const link = pk[path]
      if (link?.link === true && typeof link.resolved === 'string') path = link.resolved
      if (seen.has(path)) continue
      seen.add(path)
      const e = pk[path]
      if (e === undefined || e.dev === true) continue
      // Workspace packages (link targets outside node_modules) are the repository's own code, not npm packages.
      if (typeof e.version === 'string' && path.includes('node_modules/')) add(typeof e.name === 'string' ? e.name : name, e.version)
      push(path)
    }
    return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
  }
  if (typeof packages === 'object' && packages !== null) {
    for (const [key, value] of Object.entries(packages as Record<string, unknown>)) {
      if (!key.includes('node_modules/') || typeof value !== 'object' || value === null) continue
      const v = value as { version?: unknown, name?: unknown, dev?: unknown, link?: unknown }
      if (v.dev === true || v.link === true || typeof v.version !== 'string') continue
      const name = typeof v.name === 'string' ? v.name : key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
      add(name, v.version)
    }
  } else {
    const deps = (lock as { dependencies?: unknown }).dependencies
    if (typeof deps !== 'object' || deps === null) return null
    const walk = (tree: Record<string, unknown>, depth: number): void => {
      if (depth > 50) return
      for (const [name, value] of Object.entries(tree)) {
        if (typeof value !== 'object' || value === null) continue
        const v = value as { version?: unknown, dev?: unknown, dependencies?: unknown }
        if (v.dev === true) continue
        // Aliases: "version": "npm:lodash@4.17.21".
        if (typeof v.version === 'string') {
          const alias = /^npm:((?:@[^@/]+\/)?[^@]+)@(.+)$/.exec(v.version)
          if (alias !== null) add(alias[1] as string, alias[2] as string)
          else add(name, v.version)
        }
        if (typeof v.dependencies === 'object' && v.dependencies !== null) walk(v.dependencies as Record<string, unknown>, depth + 1)
      }
    }
    walk(deps as Record<string, unknown>, 0)
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

export type Fetcher = (url: string, init?: { method?: string, body?: string, headers?: Record<string, string> }) => Promise<{ status: number, text: () => Promise<string> }>

export interface Finding {
  /** The workflow lines whose `uses:` bring the dependency in (directly, or through `via`). */
  origins: Origin[]
  /** The chain of actions that brings the dependency in (a composite action's steps add to it). */
  via: string[]
  action: string
  commit: string
  package: string
  version: string
  advisories: string[]
  /** With `confirm`: whether the action's committed bundle contains the package (null: no way to tell). */
  inBundle?: boolean | null
  /** The highest GitHub severity of the advisories (LOW, MODERATE, HIGH, CRITICAL), if OSV gives one. */
  severity?: string
}

const SEVERITY_ORDER = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL']

export interface ActionResult { action: string, commit: string | null, kind: string, lockfile: string | null, dependencies: number, note?: string }

export interface AuditResult {
  actions: ActionResult[]
  findings: Finding[]
  warnings: string[]
  /**
   * What the tool cannot check by design (not an error): Docker actions, JavaScript actions without a lockfile,
   * `uses:` with expressions, local actions of other repositories. Their dependencies are unknown.
   */
  unchecked: Array<{ action: string, reason: string }>
  /** Something could not be checked (a ref, a lockfile, OSV): the result is incomplete. */
  incomplete: boolean
}

/** Audits the actions that the given workflow texts use. `token`: a GitHub token for the API (rate limits). */
export async function auditWorkflows (workflows: Array<string | { path: string, text: string }>, options: { fetch?: Fetcher, token?: string, maxDepth?: number, confirm?: BytesFetcher } = {}): Promise<AuditResult> {
  const fetcher: Fetcher = options.fetch ?? (globalThis.fetch as unknown as Fetcher)
  const headers: Record<string, string> = { 'user-agent': 'action-dependency-audit', accept: 'application/vnd.github+json', ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) }
  const result: AuditResult = { actions: [], findings: [], warnings: [], unchecked: [], incomplete: false }
  const fail = (message: string): void => { result.warnings.push(message); result.incomplete = true }
  const skip = (action: string, reason: string): void => { result.unchecked.push({ action, reason }) }
  // Each action once; every workflow line that uses it is an origin of its findings.
  const seen = new Map<string, Origin[]>()
  const maxActions = 1000
  // Each pending item carries the origins of the chain that reaches it (an array shared with the parent, so origins
  // added to a parent later reach its children's findings too).
  // `self`: the repository and commit whose file the uses: is in (null for the workflows given), for `$/path`.
  type Self = { owner: string, repo: string, commit: string } | null
  const pending: Array<{ uses: string, via: string[], origins: Origin[], self: Self }> = workflows.flatMap((w) => {
    const { path, text } = typeof w === 'string' ? { path: null, text: w } : w
    return usesWithLines(text).map(({ uses, line }) => ({ uses, via: [], origins: path === null ? [] : [{ file: path, line }], self: null }))
  })
  const deps: Array<{ via: string[], origins: Origin[], action: string, commit: string, name: string, version: string }> = []
  // The bundle files of each node action (for confirm): action -> [raw URL of each main/pre/post file].
  const bundles = new Map<string, string[]>()
  for (let next = 0; next < pending.length; next++) {
    const item = pending[next] as (typeof pending)[number]
    const { via, origins: from } = item
    let uses = item.uses
    // "$/path": the repository of the file it is in, at the commit that runs (GitHub, since July 2026). In the
    // workflows given, that is the repository itself (read by the CLI from the checkout, like ./path).
    // A reusable workflow called as ./.github/workflows/x.yml is in the repository of the calling file, at the same
    // commit (unlike a ./path step action, which is in the checkout).
    if (uses.startsWith('$/') || (item.self !== null && /^\.\/\.github\/workflows\/[^/]+\.ya?ml$/.test(uses))) {
      if (item.self === null) continue
      uses = `${item.self.owner}/${item.self.repo}/${uses.replace(/^\$?\.?\//, '').replace(/\/+$/, '')}@${item.self.commit}`
    }
    if (/\$\{\{/.test(uses)) { skip(uses, 'an expression: the action is known only when the workflow runs'); continue }
    if (uses.startsWith('docker://')) { skip(uses, 'a Docker image: not checked'); continue }
    if (uses.startsWith('./') || uses === '.') {
      // The repository's own actions are read by the CLI (from the checkout); in another repository's composite
      // action or reusable workflow, ./path is the calling repository's checkout, unknown here.
      if (via.length > 0) skip(`${uses} (in ${via[via.length - 1] as string})`, 'a local action of the calling repository: not checked')
      continue
    }
    const ref = parseUses(uses)
    if (ref === null) { fail(`uses: ${JSON.stringify(uses.slice(0, 200))} not understood (YAML anchors and multi-line values are not supported): not checked`); continue }
    const known = seen.get(uses)
    if (known !== undefined) {
      for (const o of from) if (!known.some((k) => k.file === o.file && k.line === o.line)) known.push(o)
      continue
    }
    if (seen.size >= maxActions) { fail(`more than ${maxActions} actions: the rest not checked`); break }
    const origins: Origin[] = [...from]
    seen.set(uses, origins)
    const label = `${ref.owner}/${ref.repo}${ref.path ? `/${ref.path}` : ''}@${ref.ref}`
    // Reusable workflows (path under .github/workflows/): their own `uses:` are followed.
    const commitRes = await fetcher(`https://api.github.com/repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(ref.ref)}`, { headers })
    if (commitRes.status !== 200) {
      // 422 for a SHA: no such commit in the repository (one from a fork's network, an "impostor commit", or a typo).
      fail(commitRes.status === 422 && /^[0-9a-f]{40}$/.test(ref.ref)
        ? `${label}: no commit ${ref.ref} in ${ref.owner}/${ref.repo} (a commit from a fork, or a typo: the workflow should not reference it)`
        : `${label}: ref not resolved (HTTP ${commitRes.status})`)
      continue
    }
    let commit = ''
    try { commit = String((JSON.parse(await commitRes.text()) as { sha?: unknown }).sha ?? '') } catch {}
    if (!/^[0-9a-f]{40}$/.test(commit)) { fail(`${label}: no commit in GitHub's answer`); continue }
    const raw = (p: string): string => `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${commit}/${p}`
    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(ref.path)) {
      const wf = await fetcher(raw(ref.path))
      if (wf.status !== 200) fail(`${label}: workflow not read (HTTP ${wf.status})`)
      else if (via.length >= (options.maxDepth ?? 5)) fail(`${label}: nested deeper than ${options.maxDepth ?? 5} levels, not followed`)
      else pending.push(...usesIn(await wf.text()).map((u) => ({ uses: u, via: [...via, label], origins, self: { owner: ref.owner, repo: ref.repo, commit } })))
      result.actions.push({ action: label, commit, kind: 'reusable workflow', lockfile: null, dependencies: 0 })
      continue
    }
    const dir = ref.path ? `${ref.path}/` : ''
    let yml = await fetcher(raw(`${dir}action.yml`))
    if (yml.status === 404) yml = await fetcher(raw(`${dir}action.yaml`))
    if (yml.status !== 200) {
      // A resolved commit without action.yml: a private repository (raw files are read without the token) or a wrong
      // path. Either way, not checked.
      fail(`${label}: action.yml not read (HTTP ${yml.status}${yml.status === 404 ? ': a private repository, or no action at this path' : ''})`)
      result.actions.push({ action: label, commit, kind: 'unknown', lockfile: null, dependencies: 0, note: yml.status === 404 ? 'no action.yml' : `action.yml not read (HTTP ${yml.status})` })
      continue
    }
    const ymlText = await yml.text()
    const kind = actionKind(ymlText)
    if (kind === 'composite') {
      if (via.length >= (options.maxDepth ?? 5)) fail(`${label}: nested deeper than ${options.maxDepth ?? 5} levels, not followed`)
      else pending.push(...usesIn(ymlText).map((u) => ({ uses: u, via: [...via, label], origins, self: { owner: ref.owner, repo: ref.repo, commit } })))
      result.actions.push({ action: label, commit, kind, lockfile: null, dependencies: 0 })
      continue
    }
    if (kind !== 'node') {
      const note = kind === 'docker' ? 'Docker action: its image is not checked' : 'runs.using not recognized: not checked'
      skip(label, note)
      result.actions.push({ action: label, commit, kind, lockfile: null, dependencies: 0, note })
      continue
    }
    // The lockfile next to action.yml, else at the repository root.
    let lockfile: string | null = null
    let locked: Array<{ name: string, version: string }> | null = null
    let transient = false
    const tryGet = async (p: string): Promise<string | null> => {
      const res = await fetcher(raw(p))
      if (res.status === 200) return await res.text()
      if (res.status !== 404) { transient = true; fail(`${label}: ${p} not read (HTTP ${res.status})`) }
      return null
    }
    const unresolved: string[] = []
    let note: string | null = null
    // A lockfile at the root for an action in a subdirectory: the action's workspace in it; if it has none, the
    // root's dependencies (one package that builds several actions), unless the action has a package.json of its own.
    const scoped = async (file: string, ws: string, root: string, read: (w: string) => Array<{ name: string, version: string }> | null): Promise<Array<{ name: string, version: string }> | null> => {
      const r = read(ws)
      if (r !== null || ws === root) return r
      if (await tryGet(`${dir}package.json`) !== null) { note = `${dir}package.json is not a workspace in ${file}: dependency versions unknown`; return null }
      return read(root)
    }
    for (const base of [...new Set([dir, ''])]) {
      const ws = base === '' && dir !== '' ? dir.replace(/\/$/, '') : ''
      for (const name of ['npm-shrinkwrap.json', 'package-lock.json']) {
        const text = await tryGet(`${base}${name}`)
        if (text !== null) { lockfile = `${base}${name}`; locked = await scoped(lockfile, ws, '', (w) => lockedProductionDependencies(text, w, unresolved)); break }
      }
      if (lockfile !== null || transient) break
      const pnpmText = await tryGet(`${base}pnpm-lock.yaml`)
      if (pnpmText !== null) { lockfile = `${base}pnpm-lock.yaml`; locked = await scoped(lockfile, ws === '' ? '.' : ws, '.', (w) => pnpmProductionDependencies(pnpmText, w, unresolved)); break }
      const bunText = await tryGet(`${base}bun.lock`)
      if (bunText !== null) { lockfile = `${base}bun.lock`; locked = await scoped(lockfile, ws, '', (w) => bunProductionDependencies(bunText, w, unresolved)); break }
      if (await tryGet(`${base}bun.lockb`) !== null) { lockfile = `${base}bun.lockb`; note = 'bun.lockb (binary lockfile) is not read: dependency versions unknown'; break }
      const yarnText = await tryGet(`${base}yarn.lock`)
      if (yarnText !== null) {
        lockfile = `${base}yarn.lock`
        // The action's own package.json (a workspace), else the lockfile's directory's.
        const own = dir !== '' && base === '' ? await tryGet(`${dir}package.json`) : null
        const rootPj = await tryGet(`${base}package.json`)
        const pj = own ?? rootPj
        if (pj === null) { note = `${lockfile} without a package.json: dependency versions unknown`; break }
        // Workspace packages are followed through their package.json, read as the closure reaches them.
        const workspaces = new Map<string, string | null>()
        const yarnUnresolved: string[] = []
        for (let round = 0; round < 20; round++) {
          const need: string[] = []
          yarnUnresolved.length = 0
          locked = yarnProductionDependencies(yarnText, pj, yarnUnresolved, { rootPackageJson: rootPj, workspaces, needWorkspaces: need })
          if (locked === null || need.length === 0) break
          for (const w of need) workspaces.set(w, await tryGet(`${base}${w === '.' ? '' : `${w}/`}package.json`))
        }
        // yarn v1 does not write workspace packages into yarn.lock: with workspaces, what it does not resolve is
        // (most likely) one of them, whose dependencies are then not checked.
        if (yarnUnresolved.length > 0 && !yarnText.includes('__metadata:') && /"workspaces"\s*:/.test(rootPj ?? '')) {
          skip(label, `yarn v1 workspace packages are not in yarn.lock; their dependencies are not checked (${yarnUnresolved.slice(0, 3).join(', ')}${yarnUnresolved.length > 3 ? ', ...' : ''})`)
        } else unresolved.push(...yarnUnresolved)
        break
      }
      if (transient) break
    }
    if (locked === null) {
      if (transient) note = 'lockfile not read'
      else if (lockfile !== null && note === null) { fail(`${label}: ${lockfile} not readable`); note = `${lockfile} not readable` }
      else {
        if (note === null) {
          // Without a lockfile the versions bundled into the action are unknown: say whether it has a package.json at
          // all (a release branch or tag that holds only the built dist/, common) or only the lockfile is missing.
          const pj = (await tryGet(`${dir}package.json`)) ?? (dir !== '' ? await tryGet('package.json') : null)
          note = pj !== null
            ? 'package.json without a lockfile (npm-shrinkwrap.json, package-lock.json, pnpm-lock.yaml, bun.lock, yarn.lock): dependency versions unknown'
            : 'no package.json or lockfile at this commit (a release build with only the bundled code): dependency versions unknown'
        }
        skip(label, note)
      }
      result.actions.push({ action: label, commit, kind, lockfile, dependencies: 0, note })
      continue
    }
    if (unresolved.length > 0) fail(`${label}: ${unresolved.length} ${unresolved.length === 1 ? 'dependency is' : 'dependencies are'} not resolved by ${lockfile ?? 'the lockfile'} (${unresolved.slice(0, 3).join(', ')}${unresolved.length > 3 ? ', ...' : ''}): not checked`)
    result.actions.push({ action: label, commit, kind, lockfile, dependencies: locked.length })
    bundles.set(label, [...ymlText.matchAll(/^\s*(?:main|pre|post):\s*['"]?([^'"\s#]+)/gm)].map((m) => raw(`${dir}${(m[1] as string).replace(/^\.\//, '')}`)))
    for (const d of locked) deps.push({ via, origins, action: label, commit, name: d.name, version: d.version })
  }
  // OSV, 500 queries per request; a query whose vulnerabilities are paginated (next_page_token) is asked again.
  const osv = async (queries: unknown[]): Promise<Array<{ vulns?: Array<{ id: string }>, next_page_token?: string }> | null> => {
    const res = await fetcher('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries }) })
    if (res.status !== 200) { fail(`OSV: HTTP ${res.status}`); return null }
    let results: unknown
    try { results = (JSON.parse(await res.text()) as { results?: unknown }).results } catch { fail('OSV: not JSON'); return null }
    // One result per query, or the answer is not usable (a short answer would read as "no advisories").
    if (!Array.isArray(results) || results.length !== queries.length) { fail(`OSV: ${Array.isArray(results) ? results.length : 'no'} results for ${queries.length} queries`); return null }
    return results as Array<{ vulns?: Array<{ id: string }>, next_page_token?: string }>
  }
  for (let i = 0; i < deps.length; i += 500) {
    const chunk = deps.slice(i, i + 500)
    const queries = chunk.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version }))
    const results = await osv(queries)
    if (results === null) continue
    for (let j = 0; j < chunk.length; j++) {
      const d = chunk[j] as (typeof chunk)[number]
      const ids = new Set((results[j]?.vulns ?? []).map((v) => v.id))
      let token = results[j]?.next_page_token
      for (let page = 0; token && page < 20; page++) {
        const more = await osv([{ ...queries[j], page_token: token }])
        if (more === null) break
        for (const v of more[0]?.vulns ?? []) ids.add(v.id)
        token = more[0]?.next_page_token
      }
      if (token) fail(`OSV: more than 20 pages of advisories for ${d.name}@${d.version}; the rest not read`)
      if (ids.size > 0) result.findings.push({ origins: d.origins, via: d.via, action: d.action, commit: d.commit, package: d.name, version: d.version, advisories: [...ids].sort() })
    }
  }
  await addSeverities(result, fetcher)
  if (options.confirm !== undefined) await confirmFindings(result, bundles, fetcher, options.confirm)
  return result
}

/** Each finding's highest GitHub severity, from OSV's records of its advisories (database_specific.severity). */
async function addSeverities (result: AuditResult, fetcher: Fetcher): Promise<void> {
  const ids = [...new Set(result.findings.flatMap((f) => f.advisories))]
  const severity = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      try {
        const res = await fetcher(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`)
        if (res.status !== 200) return
        const sev = (JSON.parse(await res.text()) as { database_specific?: { severity?: unknown } }).database_specific?.severity
        if (typeof sev === 'string' && SEVERITY_ORDER.includes(sev.toUpperCase())) severity.set(id, sev.toUpperCase())
      } catch {}
    }))
  }
  for (const f of result.findings) {
    const levels = f.advisories.map((a) => severity.get(a)).filter((x): x is string => x !== undefined)
    if (levels.length > 0) f.severity = levels.sort((a, b) => SEVERITY_ORDER.indexOf(b) - SEVERITY_ORDER.indexOf(a))[0]
  }
}

async function confirmFindings (result: AuditResult, bundles: Map<string, string[]>, fetcher: Fetcher, bytes: BytesFetcher): Promise<void> {
  const bundleText = new Map<string, string>()
  const lits = new Map<string, Set<string> | null>()
  for (const f of result.findings) {
    if (!bundleText.has(f.action)) {
      let text = ''
      for (const url of bundles.get(f.action) ?? []) {
        try {
          const res = await fetcher(url)
          if (res.status !== 200) { result.warnings.push(`${f.action}: bundle file not read (HTTP ${res.status}): presence not checked`); text = ''; break }
          text += await res.text()
        } catch (e) { result.warnings.push(`${f.action}: bundle file not read (${e instanceof Error ? e.message : String(e)})`); text = ''; break }
      }
      bundleText.set(f.action, text)
    }
    const key = `${f.package}@${f.version}`
    if (!lits.has(key)) {
      let found: Set<string> | null = null
      try {
        const meta = await fetcher(`https://registry.npmjs.org/${encodeURIComponent(f.package)}/${encodeURIComponent(f.version)}`)
        if (meta.status !== 200) result.warnings.push(`${key}: npm metadata not read (HTTP ${meta.status}): presence not checked`)
        const tarball = meta.status === 200 ? (JSON.parse(await meta.text()) as { dist?: { tarball?: unknown } }).dist?.tarball : undefined
        const tgz = typeof tarball === 'string' && tarball.startsWith('https://registry.npmjs.org/') ? await bytes(tarball) : null
        if (tgz !== null) found = literals(untar(tgz))
      } catch (e) {
        result.warnings.push(`${key}: package not read (${e instanceof Error ? e.message : String(e)})`)
      }
      lits.set(key, found)
    }
    const l = lits.get(key)
    const bundle = bundleText.get(f.action) ?? ''
    f.inBundle = l === null || l === undefined || bundle === '' ? null : inBundle(bundle, l)
  }
}
