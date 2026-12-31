import { defineConfig } from 'prisma/config'
import { safeDatabaseUrl } from './src/database.ts'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: safeDatabaseUrl() },
})
