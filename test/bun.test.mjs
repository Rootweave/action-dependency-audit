import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bunProductionDependencies } from '../dist/index.js'

// Shape of a real bun.lock (oven-sh/setup-bun), trailing commas included.
const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "setup-bun",
      "dependencies": {
        "@actions/cache": "^5.0.5",
        "compat": "^1.0.0",
      },
      "optionalDependencies": { "fsevents-like": "^2.0.0", },
      "devDependencies": { "typescript": "^5.0.0", },
    },
    "packages/sub": {
      "name": "sub",
      "dependencies": { "semver": "^7.0.0", },
    },
  },
  "packages": {
    "@actions/cache": ["@actions/cache@5.0.5", "", { "dependencies": { "@actions/core": "^2.0.0", "semver": "^6.0.0" } }, "sha512-a"],
    "@actions/core": ["@actions/core@2.0.1", "", { "dependencies": { "undici": "^6.0.0" } }, "sha512-b"],
    "@actions/cache/semver": ["semver@6.3.1", "", {}, "sha512-c"],
    "semver": ["semver@7.6.0", "", {}, "sha512-d"],
    "undici": ["undici@6.21.0", "", {}, "sha512-e"],
    "compat": ["compat@1.0.0", "", { "peerDependencies": { "undici": "*" } }, "sha512-f"],
    "fsevents-like": ["fsevents-like@2.3.3", "", {}, "sha512-g"],
    "typescript": ["typescript@5.9.2", "", {}, "sha512-h"],
    "sub": ["sub@workspace:packages/sub"],
    "weird": ["a string, with \\"quotes\\", and a comma, ]"],
  }
}
`

test('bun.lock: production closure of the root workspace, nested keys first', () => {
  assert.deepEqual(bunProductionDependencies(LOCK), [
    { name: '@actions/cache', version: '5.0.5' },
    { name: '@actions/core', version: '2.0.1' },
    { name: 'compat', version: '1.0.0' },
    { name: 'fsevents-like', version: '2.3.3' },
    { name: 'semver', version: '6.3.1' },
    { name: 'undici', version: '6.21.0' }
  ])
})

test('bun.lock: a workspace, and unreadable input', () => {
  assert.deepEqual(bunProductionDependencies(LOCK, 'packages/sub'), [{ name: 'semver', version: '7.6.0' }])
  assert.equal(bunProductionDependencies('{ not json'), null)
  assert.equal(bunProductionDependencies('{"workspaces": {}}'), null)
})
