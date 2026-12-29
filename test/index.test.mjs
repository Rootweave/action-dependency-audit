import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseUses } from '../dist/index.js'

test('parseUses', () => {
  assert.deepEqual(parseUses('actions/checkout@v7'), { owner: 'actions', repo: 'checkout', path: '', ref: 'v7' })
  assert.deepEqual(parseUses('github/codeql-action/init@v4'), { owner: 'github', repo: 'codeql-action', path: 'init', ref: 'v4' })
  assert.deepEqual(parseUses('actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'), { owner: 'actions', repo: 'setup-node', path: '', ref: '949feb2413d6458794dcd2491c4babbbce0c15c1' })
  assert.equal(parseUses('./.github/actions/local'), null)
  assert.equal(parseUses('docker://alpine:3.20'), null)
  assert.equal(parseUses('actions/checkout'), null)
})
