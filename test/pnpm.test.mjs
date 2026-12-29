import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pnpmProductionDependencies } from '../dist/index.js'

test('pnpm v9: root dependencies and their closure, without devDependencies', () => {
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@actions/core':
        specifier: ^1.10.1
        version: 1.11.1
      semver:
        specifier: ^7.8.5
        version: 7.8.5
    devDependencies:
      typescript:
        specifier: ^5.3.3
        version: 5.7.3

packages:

  '@actions/core@1.11.1':
    resolution: {integrity: sha512-x}

snapshots:

  '@actions/core@1.11.1':
    dependencies:
      '@actions/http-client': 2.2.3

  '@actions/http-client@2.2.3':
    dependencies:
      undici: 5.28.5

  semver@7.8.5: {}

  typescript@5.7.3: {}

  undici@5.28.5: {}
`
  assert.deepEqual(pnpmProductionDependencies(lock), [
    { name: '@actions/core', version: '1.11.1' }, { name: '@actions/http-client', version: '2.2.3' },
    { name: 'semver', version: '7.8.5' }, { name: 'undici', version: '5.28.5' }])
})

test('pnpm v6: packages not marked dev', () => {
  const lock = `lockfileVersion: '6.0'

packages:

  /semver@7.5.4:
    resolution: {integrity: sha512-x}
    dev: false

  /typescript@5.0.0:
    resolution: {integrity: sha512-y}
    dev: true

  /@actions/core@1.10.1:
    resolution: {integrity: sha512-z}
    dev: false
`
  assert.deepEqual(pnpmProductionDependencies(lock), [{ name: '@actions/core', version: '1.10.1' }, { name: 'semver', version: '7.5.4' }])
  assert.equal(pnpmProductionDependencies('nothing'), null)
})
