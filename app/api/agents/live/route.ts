import { getCurrentUserId } from '@/server/auth/utils'
import { prisma } from '@/server/db/client'
import { busy } from '@/shared/agents'
import { setTimeout as sleep } from 'node:timers/promises'

export async function GET(req: Request) {
  const userId = await getCurrentUserId().catch(() => null)
  if (!userId) return new Response(null, { status: 401 })
  const query = new URL(req.url).searchParams
  const sessionId = query.get('sessionId')
  const ids = query.getAll('job')
  if (!sessionId || !ids.length || ids.length > 20)
    return new Response(null, { status: 400 })
  const where = { sessionId, session: { userId }, id: { in: ids } }
  const stop = new AbortController()
  const signal = AbortSignal.any([req.signal, stop.signal])
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    cancel() {
      stop.abort()
    },
    async start(controller) {
      const versions = new Map<string, string>()
      const completed = new Map<string, number>()
      try {
        let ticks = 0
        while (!signal.aborted) {
          const jobs = await prisma.agentJob.findMany({
            where,
            select: { id: true, status: true, updatedAt: true },
          })
          if (signal.aborted) return
          if (jobs.length !== ids.length) {
            controller.enqueue(encoder.encode('event: reload\ndata: {}\n\n'))
            break
          }
          const changed = jobs.filter(
            (j) => versions.get(j.id) !== j.status + ':' + j.updatedAt.getTime()
          )
          if (changed.length) {
            const rows = await prisma.agentJob.findMany({
              where: { ...where, id: { in: changed.map((j) => j.id) } },
              select: {
                id: true,
                status: true,
                updatedAt: true,
                steps: true,
                progress: true,
              },
            })
            if (signal.aborted) return
            const updates = rows.map(
              ({ id, status, updatedAt, steps, progress }) => {
                versions.set(id, status + ':' + updatedAt.getTime())
                const count = Array.isArray(steps) ? steps.length : 0
                const include = completed.get(id) !== count || !busy(status)
                completed.set(id, count)
                return { id, status, progress, ...(include ? { steps } : {}) }
              }
            )
            controller.enqueue(
              encoder.encode('data: ' + JSON.stringify(updates) + '\n\n')
            )
          } else if (++ticks % 10 === 0)
            controller.enqueue(encoder.encode(': heartbeat\n\n'))
          if (jobs.every((j) => !busy(j.status))) break
          await sleep(
            jobs.some((j) => j.status === 'running') ? 800 : 1800,
            undefined,
            { signal }
          )
        }
      } catch (e) {
        if (!signal.aborted) {
          controller.error(e)
          stop.abort()
        }
      } finally {
        if (!stop.signal.aborted) controller.close()
      }
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}
