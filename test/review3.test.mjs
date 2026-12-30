import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditWorkflows, bunProductionDependencies, lockedProductionDependencies, parseUses, pnpmProductionDependencies, yarnProductionDependencies } from '../dist/index.js'
import { toSarif } from '../dist/sarif.js'

const SHA = 'd'.repeat(40)
const raw = (p) => `https://raw.githubusercontent.com/o/a/${SHA}/${p}`
const files = (extra) => ({ 'https://api.github.com/repos/o/a/commits/v1': JSON.stringify({ sha: SHA }), ...extra })
const fetcher = (fs, osv = (q) => q.map(() => ({}))) => async (url, init) => url.endsWith('querybatch')
  ? { status: 200, text: async () => JSON.stringify({ results: osv(JSON.parse(init.body).queries) }) }
  : (url in fs ? { status: 200, text: async () => fs[url] } : { status: 404, text: async () => '' })
const NODE = "runs:\n  using: node24\n  main: dist/index.js\n"

test('yarn Berry: a header quoted once with several descriptors', () => {
  const lock = '__metadata:\n  version: 8\n\n"lodash@npm:^4.17.0, lodash@npm:^4.17.21":\n  version: 4.17.21\n  resolution: "lodash@npm:4.17.21"\n  dependencies:\n    undici: "npm:^6.0.0"\n\n"undici@npm:^6.0.0":\n  version: 6.21.0\n  resolution: "undici@npm:6.21.0"\n'
  assert.deepEqual(yarnProductionDependencies(lock, JSON.stringify({ dependencies: { lodash: '^4.17.21' } })),
    [{ name: 'lodash', version: '4.17.21' }, { name: 'undici', version: '6.21.0' }])
})

test('yarn classic: an alias is reported under the real package', () => {
  const lock = '# yarn lockfile v1\n\n"foo@npm:lodash@^4":\n  version "4.17.15"\n  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.15.tgz"\n'
  assert.deepEqual(yarnProductionDependencies(lock, JSON.stringify({ dependencies: { foo: 'npm:lodash@^4' } })), [{ name: 'lodash', version: '4.17.15' }])
})

test('yarn: workspace packages are followed; unresolved dependencies are reported', () => {
  const lock = '__metadata:\n  version: 8\n\n"lib@workspace:^, lib@workspace:packages/lib":\n  version: 0.0.0-use.local\n  resolution: "lib@workspace:packages/lib"\n  dependencies:\n    undici: "npm:^6.0.0"\n\n"undici@npm:^6.0.0":\n  version: 6.21.0\n  resolution: "undici@npm:6.21.0"\n'
  const unresolved = []
  assert.deepEqual(yarnProductionDependencies(lock, JSON.stringify({ dependencies: { lib: 'workspace:^', missing: '^1' }, optionalDependencies: { gone: '^1' } }), unresolved), [{ name: 'undici', version: '6.21.0' }])
  assert.deepEqual(unresolved, ['missing@^1'])
})

test('pnpm v9: an unscoped peer suffix is not an alias; workspace links are followed; missing importer is null', () => {
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      lib:
        specifier: workspace:*
        version: link:packages/lib

  packages/lib:
    dependencies:
      node-fetch:
        specifier: ^2.6.7
        version: 2.6.7(encoding@0.1.13)

snapshots:

  encoding@0.1.13: {}

  node-fetch@2.6.7(encoding@0.1.13):
    dependencies:
      whatwg-url: 5.0.0

  whatwg-url@5.0.0: {}
`
  const unresolved = []
  assert.deepEqual(pnpmProductionDependencies(lock, '.', unresolved), [{ name: 'node-fetch', version: '2.6.7' }, { name: 'whatwg-url', version: '5.0.0' }])
  assert.deepEqual(unresolved, [])
  assert.equal(pnpmProductionDependencies(lock, 'packages/none'), null)
})

test('bun: nested keys resolve through every ancestor; workspace packages are followed', () => {
  const lock = JSON.stringify({
    workspaces: { '': { dependencies: { a: '1', lib: 'workspace:*' } }, 'packages/lib': { dependencies: { x: '1' } } },
    packages: {
      a: ['a@1.0.0', '', { dependencies: { b: '1' } }, ''],
      'a/b': ['b@1.0.0', '', { dependencies: { c: '2' } }, ''],
      'a/c': ['c@2.0.0', '', {}, ''],
      c: ['c@1.0.0', '', {}, ''],
      lib: ['lib@workspace:packages/lib'],
      x: ['x@3.0.0', '', {}, '']
    }
  })
  assert.deepEqual(bunProductionDependencies(lock), [{ name: 'a', version: '1.0.0' }, { name: 'b', version: '1.0.0' }, { name: 'c', version: '2.0.0' }, { name: 'x', version: '3.0.0' }])
  assert.equal(bunProductionDependencies(lock, 'packages/none'), null)
})

test('npm: a missing workspace is null; unresolved non-optional dependencies are reported', () => {
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { a: '1', gone: '1' }, optionalDependencies: { opt: '1' }, peerDependencies: { peer: '1' } }, 'node_modules/a': { version: '1.0.0' } } })
  const unresolved = []
  assert.deepEqual(lockedProductionDependencies(lock, '', unresolved), [{ name: 'a', version: '1.0.0' }])
  assert.deepEqual(unresolved, ['gone'])
  assert.equal(lockedProductionDependencies(lock, 'packages/x'), null)
})

test('unchecked by design: Docker, no lockfile, expressions; listed in the result and in SARIF', async () => {
  const fs = files({ [raw('action.yml')]: NODE })
  const r = await auditWorkflows(['- uses: o/a@v1\n- uses: ${{ matrix.a }}\n- uses: docker://alpine:3\n'], { fetch: fetcher(fs) })
  assert.equal(r.incomplete, false)
  assert.equal(r.unchecked.length, 3)
  const notes = toSarif(r).runs[0].invocations[0].toolExecutionNotifications.map((n) => n.message.text)
  assert.equal(notes.length, 3)
})

test('errors: an action.yml missing at a resolved commit, an unparsed uses:, an unresolved dependency, a short OSV answer', async () => {
  const r1 = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: fetcher(files({})) })
  assert.equal(r1.incomplete, true)
  const r2 = await auditWorkflows(['- uses: &co o/a@v1\n'], { fetch: fetcher(files({})) })
  assert.equal(r2.incomplete, true)
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { a: '1', gone: '1' } }, 'node_modules/a': { version: '1.0.0' } } })
  const fs = files({ [raw('action.yml')]: NODE, [raw('package-lock.json')]: lock })
  const r3 = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: fetcher(fs) })
  assert.equal(r3.incomplete, true)
  assert.ok(r3.warnings.some((w) => w.includes('not resolved')))
  const ok = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { a: '1' } }, 'node_modules/a': { version: '1.0.0' } } })
  const r4 = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: fetcher(files({ [raw('action.yml')]: NODE, [raw('package-lock.json')]: ok }), () => []) })
  assert.equal(r4.incomplete, true)
})

test('subdirectory action: own package.json not in the root lockfile is unchecked, not the root closure', async () => {
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { prettier: '3' } }, 'node_modules/prettier': { version: '3.0.0' } } })
  const fs = files({ 'https://api.github.com/repos/o/a/commits/v1': JSON.stringify({ sha: SHA }), [raw('sub/action.yml')]: NODE, [raw('sub/package.json')]: '{}', [raw('package-lock.json')]: lock })
  const r = await auditWorkflows(['- uses: o/a/sub@v1\n'], { fetch: fetcher(fs) })
  assert.equal(r.actions[0].dependencies, 0)
  assert.match(r.actions[0].note, /not a workspace/)
  // Without a package.json of its own: the root's (one package that builds several actions).
  delete fs[raw('sub/package.json')]
  const r2 = await auditWorkflows(['- uses: o/a/sub@v1\n'], { fetch: fetcher(fs) })
  assert.equal(r2.actions[0].dependencies, 1)
})

test('parseUses rejects percent-encoded traversal', () => {
  assert.equal(parseUses('evil/r/%2e%2e/%2e%2e/victim/repo/main@v1'), null)
  assert.equal(parseUses('evil/r/a\\..\\b@v1'), null)
})

test('$/path and nested ./.github/workflows/x.yml resolve in the calling repository at its commit', async () => {
  const C = 'e'.repeat(40)
  const fs = {
    'https://api.github.com/repos/o/r/commits/v1': JSON.stringify({ sha: C }),
    [`https://raw.githubusercontent.com/o/r/${C}/.github/workflows/outer.yml`]: 'jobs:\n  a:\n    uses: ./.github/workflows/inner.yml\n  b:\n    steps:\n      - uses: $/sub\n      - uses: ./checkout-local\n',
    [`https://api.github.com/repos/o/r/commits/${C}`]: JSON.stringify({ sha: C }),
    [`https://raw.githubusercontent.com/o/r/${C}/.github/workflows/inner.yml`]: 'jobs: {}\n',
    [`https://raw.githubusercontent.com/o/r/${C}/sub/action.yml`]: 'runs:\n  using: docker\n  image: Dockerfile\n'
  }
  const r = await auditWorkflows(['- uses: o/r/.github/workflows/outer.yml@v1\n- uses: $/local\n'], { fetch: fetcher(fs) })
  assert.equal(r.incomplete, false, r.warnings.join('\n'))
  assert.deepEqual(r.actions.map((a) => a.action).sort(), [`o/r/.github/workflows/inner.yml@${C}`, 'o/r/.github/workflows/outer.yml@v1', `o/r/sub@${C}`])
  assert.ok(r.unchecked.some((u) => u.action.startsWith('./checkout-local')))
})
