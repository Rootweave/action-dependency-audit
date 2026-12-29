#!/usr/bin/env node
// action-dependency-audit [DIR] [--json]: the npm dependencies bundled into the GitHub Actions that DIR's workflows
// (.github/workflows/*.yml) use, and their OSV advisories. GITHUB_TOKEN or GH_TOKEN, if set, is used for GitHub's API.
// Exit status: 2 if something could not be checked (a ref, a lockfile, OSV: the result is incomplete), else 1 if a
// bundled dependency has advisories, else 0.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { cachedFetcher } from './cache.js'
import { cachedBytes } from './confirm.js'
import { auditWorkflows, type Fetcher, usesIn } from './index.js'
import { toSarif } from './sarif.js'

async function main (argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  const sarif = argv.includes('--sarif')
  const confirm = argv.includes('--confirm')
  const args = argv.filter((a) => a !== '--json' && a !== '--sarif' && a !== '--no-cache' && a !== '--confirm')
  if (args.some((a) => a === '-h' || a === '--help')) {
    console.log('usage: action-dependency-audit [DIR] [--json | --sarif] [--confirm] [--no-cache]   (DIR: a repository; default: the current directory)')
    return 0
  }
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
  const fetch = argv.includes('--no-cache') ? undefined : cachedFetcher(globalThis.fetch as unknown as Fetcher, cacheDir)
  const root = args[0] ?? '.'
  // The repository's own actions (uses: ./path) are read from DIR: their uses: are checked as if in a workflow.
  const inputs = files.map((f) => ({ path: relative(root, f), text: readFileSync(f, 'utf8') }))
  const localSeen = new Set<string>()
  for (let i = 0; i < inputs.length && i < 500; i++) {
    for (const u of usesIn((inputs[i] as { text: string }).text)) {
      if (!u.startsWith('./') || u.split('/').includes('..') || localSeen.has(u)) continue
      localSeen.add(u)
      for (const name of ['action.yml', 'action.yaml']) {
        const p = join(root, u, name)
        try { inputs.push({ path: relative(root, p), text: readFileSync(p, 'utf8') }); break } catch {}
      }
    }
  }
  const result = await auditWorkflows(inputs, {
    token, ...(fetch ? { fetch } : {}), ...(confirm ? { confirm: cachedBytes(argv.includes('--no-cache') ? null : join(cacheDir, 'tarballs')) } : {})
  })
  for (const w of result.warnings) console.error(`warning: ${w}`)
  if (sarif) {
    console.log(JSON.stringify(toSarif(result), null, 1))
  } else if (json) {
    console.log(JSON.stringify(result, null, 1))
  } else {
    for (const a of result.actions) {
      const found = result.findings.filter((f) => f.action === a.action)
      const status = a.note ?? (a.kind !== 'node' ? a.kind : `${a.dependencies} production dependencies, ${found.length} with advisories`)
      console.log(`${a.action} (${a.commit?.slice(0, 12) ?? '?'}): ${status}`)
      for (const f of found) {
        const where = f.inBundle === true ? ' [in the bundle]' : f.inBundle === false ? ' [not found in the bundle]' : ''
        console.log(`  ${f.package}@${f.version}${where}: ${f.advisories.join(', ')}${f.via.length ? ` (via ${f.via.join(' > ')})` : ''}`)
      }
    }
    console.log(`${result.actions.length} actions; ${new Set(result.findings.map((f) => f.action)).size} of them bundle dependencies with advisories (${result.findings.length} packages).`)
  }
  if (result.incomplete) {
    console.error('action-dependency-audit: incomplete: some actions, lockfiles or OSV answers could not be read (see the warnings)')
    return 2
  }
  return result.findings.length > 0 ? 1 : 0
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (e) => { console.error(`action-dependency-audit: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2 })
