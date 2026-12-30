import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bunProductionDependencies, pnpmProductionDependencies, yarnProductionDependencies } from '../dist/index.js'

// Lockfiles written by yarn 4.19, yarn 1.22, pnpm and bun 1.5 for small test repositories.
const fx = (p) => readFileSync(new URL(`fixtures/${p}`, import.meta.url), 'utf8')
const names = (list) => list.map((d) => `${d.name}@${d.version}`)

test('yarn Berry: resolutions, file: with ::locator, patch:', () => {
  const unresolved = []
  const deps = yarnProductionDependencies(fx('berry/yarn.lock'), fx('berry/package.json'), unresolved)
  assert.deepEqual(unresolved, [])
  assert.ok(names(deps).includes('ms@2.1.2'), names(deps).join(' '))
  assert.ok(names(deps).includes('is-number@7.0.0'))
  // local-lib (file:) is not an npm package; its dependency once is followed.
  assert.ok(names(deps).includes('once@1.4.0'), names(deps).join(' '))
})

test('yarn Berry workspaces: a followed workspace contributes its production dependencies only', () => {
  const workspaces = new Map()
  const need = []
  const opts = { rootPackageJson: fx('berryws/package.json'), workspaces, needWorkspaces: need }
  yarnProductionDependencies(fx('berryws/yarn.lock'), fx('berryws/action.package.json'), [], opts)
  assert.deepEqual(need, ['packages/shared'])
  workspaces.set('packages/shared', fx('berryws/shared.package.json'))
  const unresolved = []
  const deps = names(yarnProductionDependencies(fx('berryws/yarn.lock'), fx('berryws/action.package.json'), unresolved, opts))
  assert.deepEqual(unresolved, [])
  assert.ok(deps.includes('once@1.4.0') && deps.includes('wrappy@1.0.2'), deps.join(' '))
  assert.ok(!deps.some((d) => d.startsWith('is-number@')), 'devDependency of the workspace')
})

test('yarn v1 workspaces: the sibling package is unresolved (reported, not silently dropped)', () => {
  const unresolved = []
  yarnProductionDependencies(fx('classic/yarn.lock'), fx('classic/action.package.json'), unresolved, { rootPackageJson: fx('classic/package.json') })
  assert.deepEqual(unresolved, ['@org/shared@1.0.0'])
})

test('pnpm: root importer "{}", workspace link, file: dependency followed, peers and aliases', () => {
  const lock = fx('pn/pnpm-lock.yaml')
  assert.deepEqual(pnpmProductionDependencies(lock, '.'), [])
  const unresolved = []
  const deps = names(pnpmProductionDependencies(lock, 'packages/action', unresolved))
  assert.deepEqual(unresolved, [])
  for (const d of ['once@1.4.0', 'is-number@7.0.0', '@octokit/plugin-paginate-rest@9.2.1', 'inherits@2.0.4']) assert.ok(deps.includes(d), `${d} in ${deps.join(' ')}`)
  assert.ok(!deps.some((d) => d.startsWith('loc@')))
})

test('bun: workspace-scoped keys are looked up first, also in followed workspaces', () => {
  const unresolved = []
  const deps = names(bunProductionDependencies(fx('bn/bun.lock'), 'packages/action', unresolved))
  assert.deepEqual(unresolved, [])
  assert.ok(deps.includes('ms@2.0.0'), deps.join(' '))
  assert.ok(deps.includes('ms@2.1.1'), deps.join(' '))
  assert.ok(!deps.includes('ms@2.1.3'), deps.join(' '))
})

test('end to end: yarn v1 workspace sibling is unchecked (not an error); Berry workspace package.json is fetched', async () => {
  const { auditWorkflows } = await import('../dist/index.js')
  const SHA = 'f'.repeat(40)
  const raw = (p) => `https://raw.githubusercontent.com/o/m/${SHA}/${p}`
  const base = { 'https://api.github.com/repos/o/m/commits/v1': JSON.stringify({ sha: SHA }), [raw('packages/action/action.yml')]: 'runs:\n  using: node24\n' }
  const fetcher = (fs) => async (url, init) => url.endsWith('querybatch')
    ? { status: 200, text: async () => JSON.stringify({ results: JSON.parse(init.body).queries.map(() => ({})) }) }
    : (url in fs ? { status: 200, text: async () => fs[url] } : { status: 404, text: async () => '' })
  const classic = { ...base, [raw('yarn.lock')]: fx('classic/yarn.lock'), [raw('package.json')]: fx('classic/package.json'), [raw('packages/action/package.json')]: fx('classic/action.package.json') }
  const r1 = await auditWorkflows(['- uses: o/m/packages/action@v1\n'], { fetch: fetcher(classic) })
  assert.equal(r1.incomplete, false, r1.warnings.join('\n'))
  assert.ok(r1.unchecked.some((u) => /yarn v1 workspace/.test(u.reason)))
  const berry = { ...base, [raw('yarn.lock')]: fx('berryws/yarn.lock'), [raw('package.json')]: fx('berryws/package.json'), [raw('packages/action/package.json')]: fx('berryws/action.package.json'), [raw('packages/shared/package.json')]: fx('berryws/shared.package.json') }
  const r2 = await auditWorkflows(['- uses: o/m/packages/action@v1\n'], { fetch: fetcher(berry) })
  assert.equal(r2.incomplete, false, r2.warnings.join('\n'))
  assert.ok(r2.actions[0].dependencies >= 4, JSON.stringify(r2.actions[0]))
})
