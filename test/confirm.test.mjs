import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { inBundle, literals, untar } from '../dist/confirm.js'

// A minimal ustar archive: 512-byte headers (name, octal size, type '0'), data padded to 512.
function tar (files) {
  const parts = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const h = Buffer.alloc(512)
    h.write(name, 0)
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('0', 156)
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}

test('untar, literals, inBundle', () => {
  const tgz = tar({
    'package/lib/index.js': "throw new Error('Request body length does not match content-length header'); const x = \"the socket was closed by the other side\"; const y = 'shortone'",
    'package/test/a.js': "'this string is only in a test file of the package'",
    'package/README.md': "'a readme string is not code at all here ok'"
  })
  const files = untar(tgz)
  assert.deepEqual([...files.keys()].sort(), ['package/README.md', 'package/lib/index.js', 'package/test/a.js'])
  const lits = literals(files)
  assert.deepEqual([...lits].sort(), ['Request body length does not match content-length header', 'the socket was closed by the other side'])
  assert.equal(inBundle('xx Request body length does not match content-length header yy the socket was closed by the other side', lits), true)
  assert.equal(inBundle('Request body length does not match content-length header only', lits), false)
  assert.equal(inBundle('anything', new Set()), null)
})
