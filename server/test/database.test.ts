import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { safeDatabaseUrl } from '../src/database.ts'

test('a renamed default never silently replaces an existing inventory database', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-database-test-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const oldDatabase = join(directory, 'inventory.db')
  const newDatabase = join(directory, 'home-inventory.db')
  const newUrl = `file:${newDatabase}`
  assert.equal(safeDatabaseUrl(newUrl), newUrl)
  writeFileSync(oldDatabase, 'old database')
  assert.throws(() => safeDatabaseUrl(newUrl), /Found the old inventory\.db/)
  assert.equal(safeDatabaseUrl(`file:${oldDatabase}`), `file:${oldDatabase}`)
  writeFileSync(newDatabase, 'renamed database')
  assert.equal(safeDatabaseUrl(newUrl), newUrl)
})
