import { test } from 'node:test'
import assert from 'node:assert/strict'
import { yarnProductionDependencies } from '../dist/index.js'

const BERRY = `__metadata:
  version: 10
  cacheKey: 10

"@actions/core@npm:^3.0.1":
  version: 3.0.1
  resolution: "@actions/core@npm:3.0.1"
  dependencies:
    "@actions/http-client": "npm:^4.0.1"
  languageName: node

"@actions/http-client@npm:^4.0.1":
  version: 4.0.1
  dependencies:
    undici: "npm:^6.25.0"

"undici@npm:^6.25.0":
  version: 6.25.0

"typescript@npm:^5.0.0":
  version: 5.9.0

"login-action@workspace:.":
  version: 0.0.0-use.local
`
const V1 = `# yarn lockfile v1

"@actions/core@^1.10.0", "@actions/core@^1.2.6":
  version "1.10.1"
  resolved "https://registry.yarnpkg.com/@actions/core/-/core-1.10.1.tgz"
  dependencies:
    "@actions/http-client" "^2.0.1"
    uuid "^8.3.2"

"@actions/http-client@^2.0.1":
  version "2.2.0"

uuid@^8.3.2:
  version "8.3.2"

jest@^29.0.0:
  version "29.7.0"
`

test('yarn Berry: production closure from package.json', () => {
  const pkg = JSON.stringify({ dependencies: { '@actions/core': '^3.0.1' }, devDependencies: { typescript: '^5.0.0' } })
  assert.deepEqual(yarnProductionDependencies(BERRY, pkg), [
    { name: '@actions/core', version: '3.0.1' }, { name: '@actions/http-client', version: '4.0.1' }, { name: 'undici', version: '6.25.0' }])
})

test('yarn v1', () => {
  const pkg = JSON.stringify({ dependencies: { '@actions/core': '^1.10.0' }, devDependencies: { jest: '^29.0.0' } })
  assert.deepEqual(yarnProductionDependencies(V1, pkg), [
    { name: '@actions/core', version: '1.10.1' }, { name: '@actions/http-client', version: '2.2.0' }, { name: 'uuid', version: '8.3.2' }])
  assert.equal(yarnProductionDependencies(V1, 'not json'), null)
})
