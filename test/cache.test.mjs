import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cachedFetcher } from '../dist/cache.js'

test('cachedFetcher keeps files at commits, not OSV queries', async () => {
  let calls = 0
  const base = async (url) => { calls++; return { status: url.includes('missing') ? 404 : 200, text: async () => `body of ${url}` } }
  const f = cachedFetcher(base, join(mkdtempSync(join(tmpdir(), 'ada-')), 'c'))
  const raw = `https://raw.githubusercontent.com/a/b/${'c'.repeat(40)}/action.yml`
  assert.equal(await (await f(raw)).text(), `body of ${raw}`)
  assert.equal(await (await f(raw)).text(), `body of ${raw}`)
  assert.equal(calls, 1)
  const missing = `https://raw.githubusercontent.com/a/b/${'c'.repeat(40)}/missing`
  assert.equal((await f(missing)).status, 404)
  assert.equal((await f(missing)).status, 404)
  assert.equal(calls, 2)
  await f('https://api.osv.dev/v1/querybatch', { method: 'POST', body: '{}' })
  await f('https://api.osv.dev/v1/querybatch', { method: 'POST', body: '{}' })
  assert.equal(calls, 4)
  // A branch name in the URL is not a commit: not cached as immutable (API answers are, for an hour).
  await f('https://raw.githubusercontent.com/a/b/main/action.yml')
  await f('https://raw.githubusercontent.com/a/b/main/action.yml')
  assert.equal(calls, 6)
})
