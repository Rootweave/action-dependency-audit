#!/usr/bin/env node
// action-dependency-audit [DIR] [--json]: the npm dependencies bundled into the GitHub Actions that DIR's workflows
// (.github/workflows/*.yml) use, and their OSV advisories. GITHUB_TOKEN or GH_TOKEN, if set, is used for GitHub's API.
// Exit status: 2 if something could not be checked because of an error (a ref, a lockfile, OSV: the result is
// incomplete; with --strict also for what the tool cannot check by design, such as Docker actions), else 1 if a
// bundled dependency has advisories, else 0.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { cachedFetcher } from './cache.js'
import { cachedBytes } from './confirm.js'
import { auditWorkflows, type Fetcher, usesIn } from './index.js'
import { toSarif } from './sarif.js'

// Responses are read up to this size (lockfiles and bundles of real actions are a few MB; untrusted repositories could
// serve anything).
const MAX_BODY = 64 * 1024 * 1024

const boundedFetch: Fetcher = async (url, init) => {
  const res = await fetch(url, init)
  return {
    status: res.status,
    text: async () => {
      const reader = res.body?.getReader()
      if (reader === undefined) return ''
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > MAX_BODY) { await reader.cancel(); throw new Error(`${url}: larger than ${MAX_BODY} bytes`) }
        chunks.push(value)
      }
      return Buffer.concat(chunks).toString('utf8')
    }
  }
}

async function main (argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  const sarif = argv.includes('--sarif')
  const confirm = argv.includes('--confirm')
  const strict = argv.includes('--strict')
  const usage = 'usage: action-dependency-audit [DIR] [--json | --sarif] [--confirm] [--strict] [--no-cache]   (DIR: a repository; default: the current directory)'
  const flags = ['--json', '--sarif', '--no-cache', '--confirm', '--strict']
  if (argv.some((a) => a === '-h' || a === '--help')) { console.log(usage); return 0 }
  // "--" ends the options (a DIR that starts with "-").
  const dashes = argv.indexOf('--')
  const opts = dashes >= 0 ? argv.slice(0, dashes) : argv
  const unknown = opts.find((a) => a.startsWith('-') && !flags.includes(a))
  if (unknown !== undefined) { console.error(`action-dependency-audit: unknown option ${unknown}\n${usage}`); return 2 }
  const args = [...opts.filter((a) => !flags.includes(a)), ...(dashes >= 0 ? argv.slice(dashes + 1) : [])]
  if (args.length > 1) { console.error(usage); return 2 }
  const dir = join(args[0] ?? '.', '.github', 'workflows')
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(dir, f)).filter((f) => statSync(f).isFile())
  } catch {
    console.error(`action-dependency-audit: no workflows in ${dir}`)
    return 2
  }
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  // Files at commits are cached for good, ref lookups for an hour (XDG_CACHE_HOME or ~/.cache).
  const cacheDir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'action-dependency-audit')
  const fetcher = argv.includes('--no-cache') ? boundedFetch : cachedFetcher(boundedFetch, cacheDir)
  const root = args[0] ?? '.'
  // The repository's own actions (uses: ./path) are read from DIR: their uses: are checked as if in a workflow.
  const inputs = files.map((f) => ({ path: relative(root, f), text: readFileSync(f, 'utf8') }))
  const localSeen = new Set<string>()
  const missingLocal: string[] = []
  for (let i = 0; i < inputs.length && i < 500; i++) {
    for (const u of usesIn((inputs[i] as { text: string }).text)) {
      // ./path, and $/path (the repository at the running commit: here, the checkout).
      if (!(u.startsWith('./') || u.startsWith('$/')) || u.split('/').includes('..') || localSeen.has(u)) continue
      localSeen.add(u)
      const local = u.startsWith('$/') ? `./${u.slice(2)}` : u
      // A reusable workflow of the repository (its uses: are checked like the workflows'), or an action directory.
      const candidates = /\.ya?ml$/.test(local) ? [join(root, local)] : ['action.yml', 'action.yaml'].map((n) => join(root, local, n))
      const found = candidates.find((p) => { try { return statSync(p).isFile() } catch { return false } })
      if (found === undefined) { missingLocal.push(u); continue }
      if (inputs.some((x) => x.path === relative(root, found))) continue
      inputs.push({ path: relative(root, found), text: readFileSync(found, 'utf8') })
    }
  }
  const result = await auditWorkflows(inputs, {
    token, fetch: fetcher, ...(confirm ? { confirm: cachedBytes(argv.includes('--no-cache') ? null : join(cacheDir, 'tarballs')) } : {})
  })
  for (const u of missingLocal) result.unchecked.push({ action: u, reason: `not found in ${root}: not checked` })
  for (const w of result.warnings) console.error(`warning: ${w}`)
  if (sarif) {
    let version = '0.0.0'
    try { version = String((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version ?? version) } catch {}
    console.log(JSON.stringify(toSarif(result, version), null, 1))
  } else if (json) {
    console.log(JSON.stringify(result, null, 1))
  } else {
    for (const a of result.actions) {
      const found = result.findings.filter((f) => f.action === a.action)
      const status = a.note ?? (a.kind !== 'node' ? a.kind : `${a.dependencies} production dependencies, ${found.length} with advisories`)
      console.log(`${a.action} (${a.commit?.slice(0, 12) ?? '?'}): ${status}`)
      for (const f of found) {
        const where = f.inBundle === true ? ' [in the bundle]' : f.inBundle === false ? ' [not found in the bundle]' : ''
        console.log(`  ${f.package}@${f.version}${where}${f.severity ? ` ${f.severity}` : ''}: ${f.advisories.join(', ')}${f.via.length ? ` (via ${f.via.join(' > ')})` : ''}`)
      }
    }
    for (const u of result.unchecked.filter((x) => !result.actions.some((a) => a.action === x.action))) console.log(`${u.action}: ${u.reason}`)
    console.log(`${result.actions.length} actions; ${new Set(result.findings.map((f) => f.action)).size} of them bundle dependencies with advisories (${result.findings.length} packages); ${result.unchecked.length} not checked.`)
  }
  if (result.unchecked.length > 0) console.error(`action-dependency-audit: ${result.unchecked.length} not checked (Docker actions, actions without a lockfile, expressions: see the output)${strict ? '' : '; --strict makes this exit status 2'}`)
  if (strict && result.unchecked.length > 0 && !result.incomplete) return 2
  if (result.incomplete) {
    console.error('action-dependency-audit: incomplete: some actions, lockfiles or OSV answers could not be read (see the warnings)')
    return 2
  }
  return result.findings.length > 0 ? 1 : 0
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (e) => { console.error(`action-dependency-audit: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2 })
