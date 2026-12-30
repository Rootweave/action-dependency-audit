import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditWorkflows } from '../dist/index.js'

const SHA = 'b'.repeat(40)
const respond = (files, statuses = {}) => async (url) => url in statuses
  ? { status: statuses[url], text: async () => '' }
  : (url in files ? { status: 200, text: async () => files[url] } : { status: 404, text: async () => '' })
const base = (extra) => ({
  'https://api.github.com/repos/o/a/commits/v1': JSON.stringify({ sha: SHA }),
  [`https://raw.githubusercontent.com/o/a/${SHA}/action.yml`]: "runs:\n  using: 'node24'\n  main: dist/index.js\n",
  ...extra
})

test('a node action without a lockfile: release build vs package.json only (both complete, versions unknown)', async () => {
  const r1 = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: respond(base({})) })
  assert.match(r1.actions[0].note, /no package\.json or lockfile/)
  assert.equal(r1.incomplete, false)
  const r2 = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: respond(base({ [`https://raw.githubusercontent.com/o/a/${SHA}/package.json`]: '{}' })) })
  assert.match(r2.actions[0].note, /package\.json without a lockfile/)
})

test('a lockfile request that fails is incomplete, not "no lockfile"', async () => {
  const r = await auditWorkflows(['- uses: o/a@v1\n'], { fetch: respond(base({}), { [`https://raw.githubusercontent.com/o/a/${SHA}/pnpm-lock.yaml`]: 502 }) })
  assert.equal(r.incomplete, true)
  assert.equal(r.actions[0].note, 'lockfile not read')
})

test('a SHA that is not in the repository (HTTP 422) is named as such', async () => {
  const sha = 'c'.repeat(40)
  const r = await auditWorkflows([`- uses: o/a@${sha}\n`], { fetch: respond({}, { [`https://api.github.com/repos/o/a/commits/${sha}`]: 422 }) })
  assert.equal(r.incomplete, true)
  assert.ok(r.warnings.some((w) => w.includes(`no commit ${sha} in o/a`)), r.warnings.join('\n'))
})

test('bun.lock is read', async () => {
  const lock = '{ "workspaces": { "": { "dependencies": { "undici": "^6", }, }, }, "packages": { "undici": ["undici@6.21.0", "", {}, "x"], }, }'
  const files = base({ [`https://raw.githubusercontent.com/o/a/${SHA}/bun.lock`]: lock })
  const fetch = async (url, init) => url.endsWith('querybatch')
    ? { status: 200, text: async () => JSON.stringify({ results: JSON.parse(init.body).queries.map(() => ({})) }) }
    : respond(files)(url)
  const r = await auditWorkflows(['- uses: o/a@v1\n'], { fetch })
  assert.equal(r.actions[0].lockfile, 'bun.lock')
  assert.equal(r.actions[0].dependencies, 1)
  assert.equal(r.incomplete, false)
})
