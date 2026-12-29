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
