import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actionKind, auditWorkflows, lockedProductionDependencies, usesIn } from '../dist/index.js'

const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)

test('usesIn', () => {
  const wf = `jobs:\n  a:\n    uses: org/repo/.github/workflows/ci.yml@main\n  b:\n    steps:\n      - uses: actions/checkout@${SHA} # v7.0.1\n      - name: x\n        uses: "actions/setup-node@v7"\n      - uses: './local'\n`
  assert.deepEqual(usesIn(wf), ['org/repo/.github/workflows/ci.yml@main', `actions/checkout@${SHA}`, 'actions/setup-node@v7', './local'])
})

test('actionKind and lockfiles', () => {
  assert.equal(actionKind("runs:\n  using: 'node24'\n  main: dist/index.js"), 'node')
  assert.equal(actionKind('runs:\n  using: composite\n  steps: []'), 'composite')
  assert.equal(actionKind('runs:\n  using: docker\n  image: Dockerfile'), 'docker')
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/undici': { version: '6.27.0' }, 'node_modules/typescript': { version: '5.0.0', dev: true }, 'node_modules/a/node_modules/semver': { version: '7.8.4' }, 'node_modules/x': { link: true } } })
  assert.deepEqual(lockedProductionDependencies(lock), [{ name: 'semver', version: '7.8.4' }, { name: 'undici', version: '6.27.0' }])
  assert.equal(lockedProductionDependencies('nope'), null)
})

test('auditWorkflows with a composite action', async () => {
  const files = {
    [`https://api.github.com/repos/actions/checkout/commits/v7`]: JSON.stringify({ sha: SHA }),
    [`https://raw.githubusercontent.com/actions/checkout/${SHA}/action.yml`]: "runs:\n  using: 'node24'\n",
    [`https://raw.githubusercontent.com/actions/checkout/${SHA}/package-lock.json`]: JSON.stringify({ packages: { 'node_modules/undici': { version: '6.27.0' }, 'node_modules/ok': { version: '1.0.0' } } }),
    [`https://api.github.com/repos/org/comp/commits/v1`]: JSON.stringify({ sha: SHA2 }),
    [`https://raw.githubusercontent.com/org/comp/${SHA2}/action.yml`]: 'runs:\n  using: composite\n  steps:\n    - uses: actions/checkout@v7\n',
    [`https://api.github.com/repos/org/docker-thing/commits/v2`]: JSON.stringify({ sha: SHA2 }),
    [`https://raw.githubusercontent.com/org/docker-thing/${SHA2}/action.yml`]: 'runs:\n  using: docker\n'
  }
  const fetch = async (url, init) => {
    if (url === 'https://api.osv.dev/v1/querybatch') {
      const q = JSON.parse(init.body).queries
      return { status: 200, text: async () => JSON.stringify({ results: q.map((x) => (x.package.name === 'undici' ? { vulns: [{ id: 'GHSA-test-undici' }] } : {})) }) }
    }
    return url in files ? { status: 200, text: async () => files[url] } : { status: 404, text: async () => '' }
  }
  const r = await auditWorkflows(['steps:\n  - uses: org/comp@v1\n  - uses: org/docker-thing@v2\n  - uses: missing/action@v1\n'], { fetch })
  assert.deepEqual(r.findings.map((f) => [f.action, f.package, f.advisories, f.via]), [['actions/checkout@v7', 'undici', ['GHSA-test-undici'], ['org/comp@v1']]])
  assert.deepEqual(r.actions.map((a) => [a.action, a.kind]), [['org/comp@v1', 'composite'], ['org/docker-thing@v2', 'docker'], ['actions/checkout@v7', 'node']])
  assert.match(r.warnings[0], /missing\/action@v1: ref not resolved/)
})

test('origins and SARIF', async () => {
  const { toSarif } = await import('../dist/sarif.js')
  const files = {
    [`https://api.github.com/repos/actions/checkout/commits/v7`]: JSON.stringify({ sha: SHA }),
    [`https://raw.githubusercontent.com/actions/checkout/${SHA}/action.yml`]: "runs:\n  using: 'node24'\n",
    [`https://raw.githubusercontent.com/actions/checkout/${SHA}/package-lock.json`]: JSON.stringify({ packages: { 'node_modules/undici': { version: '6.27.0' } } })
  }
  const fetch = async (url, init) => url.endsWith('querybatch')
    ? { status: 200, text: async () => JSON.stringify({ results: [{ vulns: [{ id: 'GHSA-u' }] }] }) }
    : (url in files ? { status: 200, text: async () => files[url] } : { status: 404, text: async () => '' })
  const r = await auditWorkflows([{ path: '.github/workflows/ci.yml', text: 'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n' }], { fetch })
  assert.deepEqual(r.findings[0].origins, [{ file: '.github/workflows/ci.yml', line: 4 }])
  const sarif = toSarif(r)
  const res = sarif.runs[0].results[0]
  assert.equal(res.ruleId, 'bundled-dependency-advisory')
  assert.deepEqual(res.locations[0].physicalLocation, { artifactLocation: { uri: '.github/workflows/ci.yml' }, region: { startLine: 4 } })
  assert.match(res.message.text, /actions\/checkout@v7 bundles undici@6\.27\.0: GHSA-u/)
})
