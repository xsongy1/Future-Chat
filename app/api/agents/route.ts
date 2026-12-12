import { capabilities, permitted } from '@/server/services/agent/local-policy'
import { skillCatalog } from '@/server/services/agent/skills'
import { getCurrentUserId } from '@/server/auth/utils'
import { prisma } from '@/server/db/client'
import { configSchema } from '@/shared/agents'
import { z } from 'zod'
const id = z.string().min(1).max(100)
const action = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    sessionId: id.optional(),
    goal: z.string().trim().min(1).max(4000),
    config: configSchema,
  }),
  z.object({ type: z.literal('memory'), id, memory: z.string().max(2000) }),
  z.object({ type: z.enum(['cancel', 'retry', 'delete']), id }),
])
const fail = (status: number) =>
  Response.json(
    {
      error:
        status === 401
          ? '请先登录'
          : status === 409
            ? '任务状态已更新，请刷新后重试'
            : '请求无效或资源不可用',
    },
    { status }
  )
export async function GET(req: Request) {
  const userId = await getCurrentUserId().catch(() => null)
  if (!userId) return fail(401)

  const params = new URL(req.url).searchParams
  const sessionId = params.get('sessionId')
  const active = params.getAll('job')
  const headers = { 'Cache-Control': 'private, no-store' }
  if (active.length) {
    if (!sessionId || active.length > 20) return fail(400)
    const updates = await prisma.agentJob.findMany({
      where: { sessionId, session: { userId }, id: { in: active } },
      select: { id: true, status: true, steps: true },
    })
    return Response.json({ updates }, { headers })
  }
  const [sessions, session] = await Promise.all([
    prisma.agentSession.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, title: true },
    }),
    sessionId
      ? prisma.agentSession.findFirst({
          where: { id: sessionId, userId },
          select: {
            id: true,
            title: true,
            memory: true,
            jobs: {
              orderBy: { createdAt: 'desc' },
              take: 20,
              select: {
                id: true,
                status: true,
                goal: true,
                steps: true,
                config: true,
              },
            },
          },
        })
      : null,
  ])
  return Response.json(
    {
      sessions,
      session,
      local: capabilities(userId),
      customSkills: [...(await skillCatalog()).keys()].filter((k) =>
        k.startsWith('custom:')
      ),
      mcp: !!(process.env.AGENT_MCP_URL && process.env.AGENT_MCP_READ_TOOLS),
    },
    { headers }
  )
}
export async function POST(req: Request) {
  const userId = await getCurrentUserId().catch(() => null)
  if (!userId) return fail(401)
  if (!req.headers.get('content-type')?.startsWith('application/json'))
    return fail(415)
  const parsed = action.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return fail(400)
  const a = parsed.data
  if (a.type === 'start') {
    if (!permitted(a.config, userId)) return fail(403)
    if (!(await skillCatalog()).has(a.config.skill)) return fail(400)
    if (!a.sessionId) {
      const session = await prisma.agentSession.create({
        data: {
          userId,
          title: Array.from(a.goal).slice(0, 40).join(''),
          jobs: { create: { goal: a.goal, config: a.config } },
        },
        select: { id: true, jobs: { select: { id: true } } },
      })
      return Response.json({ sessionId: session.id, jobId: session.jobs[0].id })
    }
    const session = await prisma.agentSession.findFirst({
      where: { id: a.sessionId, userId },
    })
    if (!session) return fail(404)
    const job = await prisma.agentJob.create({
      data: { sessionId: session.id, goal: a.goal, config: a.config },
    })
    return Response.json({ sessionId: session.id, jobId: job.id })
  }
  const where = { id: a.id, userId }
  if (a.type === 'memory')
    return (
      await prisma.agentSession.updateMany({
        where,
        data: { memory: a.memory },
      })
    ).count
      ? Response.json({})
      : fail(404)
  if (a.type === 'delete')
    return (
      await prisma.agentSession.deleteMany({
        where: {
          ...where,
          jobs: { none: { status: { in: ['queued', 'running'] } } },
        },
      })
    ).count
      ? Response.json({})
      : fail(409)
  const cancel = a.type === 'cancel'
  const change = await prisma.agentJob.updateMany({
    where: {
      id: a.id,
      session: { userId },
      status: {
        in: cancel
          ? ['queued', 'running']
          : ['failed', 'cancelled', 'interrupted'],
      },
    },
    data: { status: cancel ? 'cancelled' : 'queued', lease: null },
  })
  return change.count ? Response.json({}) : fail(409)
}
