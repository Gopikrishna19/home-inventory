import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { defineConfig } from 'prisma/config'
import { databasePath, safeDatabaseUrl } from './src/database.ts'

if (existsSync('.env')) loadEnvFile('.env')

const databaseUrl = safeDatabaseUrl()
if (process.argv.includes('migrate') && process.argv.includes('deploy') && !existsSync(databasePath(databaseUrl))) {
  throw new Error('The database is missing. Start the app to restore a backup or explicitly create a new inventory before migrating.')
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: databaseUrl },
})
