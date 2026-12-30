// pnpm-lock.yaml -> production dependencies. lockfileVersion 9: the root importer's dependencies and
// optionalDependencies, then the closure through `snapshots`; lockfileVersion 6/7: `packages` entries not marked
// `dev: true`. The file is read by indentation (no YAML parser): the sections used are regular.

const unq = (s: string): string => s.trim().replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1')
// "1.2.3(react@18.0.0)" -> "1.2.3"
const plain = (v: string): string => v.replace(/\(.*$/, '')

// "packages/a" joined with "../lib" -> "packages/lib" ("." for the root).
function joinPath (from: string, rel: string): string {
  const parts = from === '.' ? [] : from.split('/')
  for (const p of rel.split('/')) {
    if (p === '' || p === '.') continue
    if (p === '..') parts.pop(); else parts.push(p)
  }
  return parts.length === 0 ? '.' : parts.join('/')
}

/**
 * The production dependencies of importer `importer` (null if the lockfile has no such importer; lockfileVersion 9).
 * Workspace links (link:../lib) are followed into that importer. Dependencies whose snapshot is missing are added to
 * `unresolved`, if given.
 */
export function pnpmProductionDependencies (text: string, importer = '.', unresolved?: string[]): Array<{ name: string, version: string }> | null {
  const lines = text.split(/\r?\n/)
  const versionLine = /^lockfileVersion:\s*'?([\d.]+)'?/m.exec(text)
  if (versionLine === null) return null
  const major = Number((versionLine[1] as string).split('.')[0])
  const out = new Map<string, { name: string, version: string }>()
  const add = (name: string, version: string): void => { out.set(`${name}@${version}`, { name, version }) }
  if (major < 9) {
    // packages: '/name@1.2.3:' or '/name/1.2.3:' with 'dev: true' for development packages.
    let section = ''
    let current: { name: string, version: string } | null = null
    let dev = false
    const flush = (): void => { if (current !== null && !dev) add(current.name, current.version); current = null; dev = false }
    for (const line of lines) {
      if (/^\S/.test(line)) { flush(); section = line.replace(/:.*/, ''); continue }
      if (section !== 'packages') continue
      const key = /^ {2}'?\/((?:@[^/]+\/)?[^/@]+)[@/]([^:(/']+)[^:]*'?:\s*$/.exec(line)
      // v5 writes peers after "_" (/react-dom/18.0.0_react@18.0.0).
      if (key !== null) { flush(); current = { name: key[1] as string, version: (key[2] as string).replace(/_.*$/, '') }; continue }
      if (/^ {4}dev:\s*true/.test(line)) dev = true
    }
    flush()
    return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  // v9: importers -> their deps; snapshots -> dependency graph.
  const importers = new Map<string, Array<[string, string]>>()
  let current: Array<[string, string]> = []
  const graph = new Map<string, Array<[string, string]>>()
  let section = ''
  let inImporter = false
  let depBlock = false
  let pendingName: string | null = null
  let snapKey: string | null = null
  let inSnapDeps = false
  for (const line of lines) {
    if (/^\S/.test(line)) { section = line.replace(/:.*/, ''); inImporter = false; snapKey = null; continue }
    if (section === 'importers') {
      // "  packages/a:" or, without dependencies, "  .: {}".
      const imp = /^ {2}(\S.*?):(?:\s*\{\})?\s*$/.exec(line)
      if (imp !== null) { current = []; importers.set(unq(imp[1] as string), current); inImporter = true; depBlock = false; continue }
      if (!inImporter) continue
      const blk = /^ {4}(\w+):\s*$/.exec(line)
      if (blk !== null) { depBlock = blk[1] === 'dependencies' || blk[1] === 'optionalDependencies'; continue }
      if (!depBlock) continue
      const name = /^ {6}(\S.*):\s*$/.exec(line)
      if (name !== null) { pendingName = unq(name[1] as string); continue }
      const ver = /^ {8}version:\s*(\S+)/.exec(line)
      if (ver !== null && pendingName !== null) { current.push([pendingName, unq(ver[1] as string)]); pendingName = null }
    } else if (section === 'snapshots') {
      // "  name@1.0.0:" or, without dependencies, "  name@1.0.0: {}".
      const key = /^ {2}(\S.*?):(?:\s*\{\})?\s*$/.exec(line)
      if (key !== null) { snapKey = unq(key[1] as string); graph.set(snapKey, []); inSnapDeps = false; continue }
      if (snapKey === null) continue
      const blk = /^ {4}(\w+):\s*$/.exec(line)
      if (blk !== null) { inSnapDeps = blk[1] === 'dependencies' || blk[1] === 'optionalDependencies'; continue }
      const dep = inSnapDeps ? /^ {6}(\S+?):\s*(\S+)\s*$/.exec(line) : null
      if (dep !== null) graph.get(snapKey)?.push([unq(dep[1] as string), unq(dep[2] as string)])
    }
  }
  const roots = importers.get(importer)
  if (roots === undefined) return null
  const seen = new Set<string>()
  const stack: Array<[string, string, string | null]> = roots.map(([n, v]) => [n, v, importer])
  const followed = new Set<string>([importer])
  while (stack.length > 0) {
    const [name, version, from] = stack.pop() as [string, string, string | null]
    if (version.startsWith('link:')) {
      // A workspace package (from an importer): its own dependencies are followed. (From a package's snapshot the
      // directory is unknown.)
      const target = from === null ? null : joinPath(from, version.slice('link:'.length))
      if (target === null) { unresolved?.push(`${name}@${version}`); continue }
      if (!followed.has(target)) {
        followed.add(target)
        const deps = importers.get(target)
        if (deps === undefined) unresolved?.push(`${name}@${version}`)
        else stack.push(...deps.map(([n, v]): [string, string, string | null] => [n, v, target]))
      }
      continue
    }
    if (version.startsWith('file:')) {
      // A local directory or tarball (snapshot "name@file:path"): not an npm package, its dependencies are.
      const key = `${name}@${version}`
      if (seen.has(key)) continue
      seen.add(key)
      const next = graph.get(key)
      if (next === undefined) { unresolved?.push(key); continue }
      stack.push(...next.map(([n, v]): [string, string, string | null] => [n, v, null]))
      continue
    }
    // An alias: "foo: lodash@4.17.15" is lodash 4.17.15 (its snapshot is keyed by the real name). The name part has
    // no "(": "2.6.7(encoding@0.1.13)" is a version with a peer suffix, not an alias.
    const alias = /^((?:@[^@/(]+\/)?[^@(]+)@(\d.*)$/.exec(version)
    const [realName, realVersion] = alias !== null ? [alias[1] as string, alias[2] as string] : [name, version]
    const key = `${realName}@${realVersion}`
    if (seen.has(key)) continue
    seen.add(key)
    add(realName, plain(realVersion))
    const next = graph.get(key)
    if (next === undefined) { unresolved?.push(key); continue }
    stack.push(...next.map(([n, v]): [string, string, string | null] => [n, v, null]))
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}
