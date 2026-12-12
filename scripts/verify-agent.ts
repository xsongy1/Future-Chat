import { PrismaClient } from '@prisma/client'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { initial } from '../shared/agents'
async function main() {
  const url = new URL(process.env.DATABASE_URL!)
  assert(['localhost', '127.0.0.1'].includes(url.hostname))
  const schema = 'agent_test_' + crypto.randomUUID().replaceAll('-', '')
  const admin = new PrismaClient()
  await admin.$executeRawUnsafe('CREATE SCHEMA "' + schema + '"')
  url.searchParams.set('schema', schema)
  process.env.DATABASE_URL = url.href
  const { prisma } = await import('../server/db/client')
  const { processNext } = await import('../server/services/agent/jobs')
  try {
    const [row] = await prisma.$queryRawUnsafe<{ name: string }[]>(
      'SELECT current_schema() as name'
    )
    assert.equal(row.name, schema)
    await prisma.$executeRawUnsafe(
      'CREATE TABLE "User" (id TEXT PRIMARY KEY,"apiKey" TEXT)'
    )
    for (const sql of readFileSync(
      'prisma/migrations/20261212050000_agent_workspace/migration.sql',
      'utf8'
    ).split(';'))
      if (sql.trim()) await prisma.$executeRawUnsafe(sql)
    await prisma.$executeRawUnsafe(`INSERT INTO "User" (id) VALUES ('a'),('b')`)
    const session = await prisma.agentSession.create({
      data: { userId: 'a', title: 'Demo', memory: 'brief' },
    })
    const job = await prisma.agentJob.create({
      data: {
        sessionId: session.id,
        goal: 'List two colors. Respond in five words or fewer.',
        config: initial,
      },
    })
    assert.equal(
      (await prisma.agentJob.findMany({ where: { session: { userId: 'b' } } }))
        .length,
      0
    )
    let calls = 0
    if (!process.argv.includes('--live')) {
      process.env.SILICONFLOW_API_KEY = 'test'
      global.fetch = async (_, opts) => {
        const { messages } = JSON.parse(String(opts?.body))
        assert.equal(JSON.parse(messages[1].content).memory, 'brief')
        calls++
        return new Response(
          'data: ' +
            JSON.stringify({
              choices: [{ delta: { content: 'blue green' } }],
            }) +
            '\n\ndata: [DONE]\n\n'
        )
      }
    }
    const read = () =>
      prisma.agentJob.findUniqueOrThrow({ where: { id: job.id } })
    await processNext()
    assert.equal((await read()).status, 'done')
    assert.equal(((await read()).steps as unknown[]).length, 4)
    console.log('team completed')
    if (!calls) return
    await prisma.agentJob.update({
      where: { id: job.id },
      data: {
        status: 'running',
        lease: 'old',
        updatedAt: new Date(0),
        steps: ((await read()).steps as string[]).slice(0, 2),
      },
    })
    await processNext()
    assert.equal((await read()).status, 'interrupted')
    await prisma.agentJob.update({
      where: { id: job.id },
      data: { status: 'queued' },
    })
    await processNext()
    assert.equal(calls, 6)
    assert.equal((await read()).status, 'done')
    await prisma.agentJob.update({
      where: { id: job.id },
      data: { status: 'cancelled' },
    })
    assert.equal(await processNext(), false)
    await prisma.agentJob.update({
      where: { id: job.id },
      data: { status: 'queued', steps: [] },
    })
    global.fetch = async (_, opts) => {
      await prisma.agentJob.update({
        where: { id: job.id },
        data: { status: 'cancelled', lease: null },
      })
      const signal = opts!.signal!
      return new Promise<Response>((_, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('cancel timeout')),
          5000
        )
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timeout)
            reject(signal.reason)
          },
          { once: true }
        )
      })
    }
    const start = Date.now()
    await processNext()
    assert(Date.now() - start < 4500)
    assert.equal((await read()).status, 'cancelled')
    assert.deepEqual((await read()).steps, [])
    console.log('resume, running cancellation and owner filtering passed')
  } finally {
    await prisma.$disconnect()
    await admin.$executeRawUnsafe('DROP SCHEMA "' + schema + '" CASCADE')
    await admin.$disconnect()
  }
}
main().catch((e) => {
  console.error(
    e.name,
    e.code,
    e instanceof assert.AssertionError ? e.message : 'verification failed'
  )
  process.exitCode = 1
})
