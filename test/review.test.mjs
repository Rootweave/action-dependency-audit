import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditWorkflows, lockedProductionDependencies, parseUses, pnpmProductionDependencies, yarnProductionDependencies } from '../dist/index.js'
import { inBundle } from '../dist/confirm.js'

const SHA = 'a'.repeat(40)
const node = (lock) => ({
  [`https://api.github.com/repos/actions/checkout/commits/v7`]: JSON.stringify({ sha: SHA }),
  [`https://raw.githubusercontent.com/actions/checkout/${SHA}/action.yml`]: "runs:\n  using: 'node24'\n",
  [`https://raw.githubusercontent.com/actions/checkout/${SHA}/package-lock.json`]: JSON.stringify(lock)
})
const fetcherFor = (files, osv) => async (url, init) => url.endsWith('querybatch')
  ? osv(JSON.parse(init.body).queries)
  : (url in files ? { status: 200, text: async () => files[url] } : { status: 404, text: async () => '' })

test('an unresolved ref or a failed OSV request makes the result incomplete (not clean)', async () => {
  const r = await auditWorkflows(['- uses: nope/nope@v1\n'], { fetch: async () => ({ status: 401, text: async () => '' }) })
  assert.equal(r.incomplete, true)
  const files = node({ packages: { 'node_modules/undici': { version: '6.27.0' } } })
  const r2 = await auditWorkflows(['- uses: actions/checkout@v7\n'], { fetch: fetcherFor(files, async () => ({ status: 503, text: async () => '' })) })
  assert.equal(r2.incomplete, true)
})

test('every workflow line using an action is an origin; OSV pages are followed', async () => {
  const files = node({ packages: { 'node_modules/undici': { version: '6.27.0' } } })
  const osv = async (q) => ({ status: 200, text: async () => JSON.stringify({ results: q.map((x) => (x.page_token ? { vulns: [{ id: 'GHSA-page2' }] } : { vulns: [{ id: 'GHSA-page1' }], next_page_token: 't' })) }) })
  const r = await auditWorkflows([{ path: 'a.yml', text: '- uses: actions/checkout@v7\n' }, { path: 'b.yml', text: '\n- uses: actions/checkout@v7\n' }], { fetch: fetcherFor(files, osv) })
  assert.deepEqual(r.findings[0].origins, [{ file: 'a.yml', line: 1 }, { file: 'b.yml', line: 2 }])
  assert.deepEqual(r.findings[0].advisories, ['GHSA-page1', 'GHSA-page2'])
  assert.equal(r.incomplete, false)
})

test('lockfiles: aliases, devOptional, v1, pnpm v5 suffixes', () => {
  assert.deepEqual(lockedProductionDependencies(JSON.stringify({ packages: { 'node_modules/foo': { name: 'lodash', version: '4.17.15' }, 'node_modules/opt': { version: '1.0.0', devOptional: true } } })),
    [{ name: 'lodash', version: '4.17.15' }, { name: 'opt', version: '1.0.0' }])
  assert.deepEqual(lockedProductionDependencies(JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.0.0', dependencies: { b: { version: '2.0.0' } } }, d: { version: '3.0.0', dev: true }, foo: { version: 'npm:lodash@4.17.15' } } })),
    [{ name: 'a', version: '1.0.0' }, { name: 'b', version: '2.0.0' }, { name: 'lodash', version: '4.17.15' }])
  const berry = '"foo@npm:lodash@^4.17.0":\n  version: 4.17.15\n  resolution: "lodash@npm:4.17.15"\n'
  assert.deepEqual(yarnProductionDependencies(berry, JSON.stringify({ dependencies: { foo: 'npm:lodash@^4.17.0' } })), [{ name: 'lodash', version: '4.17.15' }])
  const v9 = "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      foo:\n        specifier: npm:lodash@^4\n        version: lodash@4.17.15\n\nsnapshots:\n\n  lodash@4.17.15: {}\n"
  assert.deepEqual(pnpmProductionDependencies(v9), [{ name: 'lodash', version: '4.17.15' }])
  const v5 = "lockfileVersion: 5.4\n\npackages:\n\n  /react-dom/18.0.0_react@18.0.0:\n    resolution: {integrity: x}\n    dev: false\n"
  assert.deepEqual(pnpmProductionDependencies(v5), [{ name: 'react-dom', version: '18.0.0' }])
})

test('parseUses rejects path traversal; confirm needs a tenth of the literals', () => {
  assert.equal(parseUses('evil/repo/../../../victim/repo@main'), null)
  const lits = new Set(Array.from({ length: 500 }, (_, i) => `distinctive literal number ${i} of the package`))
  assert.equal(inBundle('distinctive literal number 1 of the package distinctive literal number 2 of the package', lits), false)
  assert.equal(inBundle([...lits].slice(0, 60).join(' '), lits), true)
})

test('npm lockfiles: production closure from the package (workspace or root), nested resolution, links', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { a: '^1' }, devDependencies: { jest: '^29' } },
      'node_modules/a': { version: '1.0.0', dependencies: { b: '^2' } },
      'node_modules/a/node_modules/b': { version: '2.5.0' },
      'node_modules/b': { version: '1.0.0' },
      'node_modules/jest': { version: '29.0.0', dev: true },
      'node_modules/unused-but-not-dev': { version: '9.9.9' },
      'packages/action-x': { dependencies: { c: '^3', wslib: '*' } },
      'node_modules/c': { version: '3.1.0' },
      'node_modules/wslib': { link: true, resolved: 'packages/wslib' },
      'packages/wslib': { dependencies: { d: '^4' } },
      'node_modules/d': { version: '4.0.0' }
    }
  })
  // Root: a and the b nested under it (not the hoisted b 1.0.0, not jest, not unreferenced packages).
  assert.deepEqual(lockedProductionDependencies(lock), [{ name: 'a', version: '1.0.0' }, { name: 'b', version: '2.5.0' }])
  // A workspace action: its own dependencies, through a workspace link.
  assert.deepEqual(lockedProductionDependencies(lock, 'packages/action-x'), [{ name: 'c', version: '3.1.0' }, { name: 'd', version: '4.0.0' }])
})

test('uses: in flow style and with quoted keys', async () => {
  const { usesIn } = await import('../dist/index.js')
  assert.deepEqual(usesIn('steps:\n  - { name: a, uses: actions/checkout@v7, with: { fetch-depth: 0 } }\n  - "uses": actions/setup-node@v7\n  - run: echo uses-not-a-key\n'),
    ['actions/checkout@v7', 'actions/setup-node@v7'])
})

test('review 2: transient errors, origins through composites, workspace packages, depth cap', async () => {
  // A 503 on the lockfile: incomplete, not "no lockfile".
  const SHA3 = 'c'.repeat(40)
  const base = {
    'https://api.github.com/repos/o/js/commits/v1': JSON.stringify({ sha: SHA3 }),
    [`https://raw.githubusercontent.com/o/js/${SHA3}/action.yml`]: "runs:\n  using: 'node24'\n"
  }
  const r1 = await auditWorkflows(['- uses: o/js@v1\n'], { fetch: async (url) => url in base ? { status: 200, text: async () => base[url] } : { status: url.endsWith('package-lock.json') ? 503 : 404, text: async () => '' } })
  assert.equal(r1.incomplete, true)
  assert.match(r1.warnings.join(' '), /package-lock\.json not read \(HTTP 503\)/)
  // A composite used in two workflows: the inner action's findings carry both origins.
  const files = {
    ...base,
    [`https://raw.githubusercontent.com/o/js/${SHA3}/package-lock.json`]: JSON.stringify({ packages: { '': { dependencies: { undici: '*' } }, 'node_modules/undici': { version: '6.0.0' } } }),
    'https://api.github.com/repos/o/comp/commits/v1': JSON.stringify({ sha: SHA3 }),
    [`https://raw.githubusercontent.com/o/comp/${SHA3}/action.yml`]: 'runs:\n  using: composite\n  steps:\n    - uses: o/js@v1\n'
  }
  const fetch = async (url, init) => url.endsWith('querybatch')
    ? { status: 200, text: async () => JSON.stringify({ results: JSON.parse(init.body).queries.map(() => ({ vulns: [{ id: 'GHSA-x' }] })) }) }
    : (url in files ? { status: 200, text: async () => files[url] } : { status: 404, text: async () => '' })
  const r2 = await auditWorkflows([{ path: 'a.yml', text: '- uses: o/comp@v1\n' }, { path: 'b.yml', text: '- uses: o/comp@v1\n' }], { fetch })
  assert.deepEqual(r2.findings[0].origins, [{ file: 'a.yml', line: 1 }, { file: 'b.yml', line: 1 }])
  // Depth cap: reported, incomplete.
  const r3 = await auditWorkflows(['- uses: o/comp@v1\n'], { fetch, maxDepth: 0 })
  assert.equal(r3.incomplete, true)
})

test('npm closure: workspace packages are not npm packages; an empty workspace is empty', () => {
  const lock = JSON.stringify({
    packages: {
      '': { dependencies: { common: '*' } },
      'node_modules/common': { link: true, resolved: 'packages/common' },
      'packages/common': { version: '1.0.0', dependencies: { left: '^1' } },
      'node_modules/left': { version: '1.3.0' },
      'packages/empty': {},
      'node_modules/other': { version: '5.0.0' }
    }
  })
  assert.deepEqual(lockedProductionDependencies(lock), [{ name: 'left', version: '1.3.0' }])
  assert.deepEqual(lockedProductionDependencies(lock, 'packages/empty'), [])
})

test('severity from OSV records; SARIF security-severity and level', async () => {
  const { toSarif } = await import('../dist/sarif.js')
  const files = node({ packages: { '': { dependencies: { undici: '*' } }, 'node_modules/undici': { version: '6.27.0' } } })
  files['https://api.osv.dev/v1/vulns/GHSA-a'] = JSON.stringify({ id: 'GHSA-a', database_specific: { severity: 'MODERATE' } })
  files['https://api.osv.dev/v1/vulns/GHSA-b'] = JSON.stringify({ id: 'GHSA-b', database_specific: { severity: 'HIGH' } })
  const fetch = fetcherFor(files, async (q) => ({ status: 200, text: async () => JSON.stringify({ results: q.map(() => ({ vulns: [{ id: 'GHSA-a' }, { id: 'GHSA-b' }] })) }) }))
  const r = await auditWorkflows([{ path: 'w.yml', text: '- uses: actions/checkout@v7\n' }], { fetch })
  assert.equal(r.findings[0].severity, 'HIGH')
  const res = toSarif(r).runs[0].results[0]
  assert.equal(res.level, 'error')
  assert.equal(res.properties['security-severity'], '8.0')
})
