import { workerState } from '../health'
import { track, failureMessage } from '../progress'
import { GET as live } from '@/app/api/agents/live/route'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { initial, configSchema } from '@/shared/agents'
import { mcpConfig, extensions, withTools } from '../extensions'
import { fitTools } from '../model.adapter'
import { getDefaultModel } from '@/shared/constants/models'
import { GET, POST } from '@/app/api/agents/route'
const db = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(async () => ({ count: 0 })),
  create: vi.fn(),
}))
vi.mock('../health', () => ({
  workerState: vi.fn(async () => ({ online: true, interactive: true })),
}))
vi.mock('@/server/auth/utils', () => ({
  getCurrentUserId: async () => 'owner',
}))
vi.mock('@/server/db/client', () => ({
  prisma: { agentSession: db, agentJob: db },
}))
const send = (data: object) =>
  POST(
    new Request('http://localhost/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  )
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
describe('workspace permissions', () => {
  it('limits reads and writes to authenticated owner', async () => {
    await GET(new Request('http://localhost/api/agents'))
    expect(db.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'owner' } })
    )
    expect(
      (
        await send({
          type: 'start',
          sessionId: 'other',
          config: initial,
          goal: 'test',
        })
      ).status
    ).toBe(404)
    expect(db.findFirst).toHaveBeenCalledWith({
      where: { id: 'other', userId: 'owner' },
    })
    expect(db.create).not.toHaveBeenCalled()
    await send({ type: 'cancel', id: 'other' })
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ session: { userId: 'owner' } }),
      })
    )
  })
  it('polls only matching jobs and excludes memory and config', async () => {
    await GET(
      new Request('http://localhost/api/agents?sessionId=s&job=a&job=b')
    )
    expect(db.findMany).toHaveBeenCalledWith({
      where: {
        sessionId: 's',
        session: { userId: 'owner' },
        id: { in: ['a', 'b'] },
      },
      select: { id: true, status: true, steps: true, progress: true },
    })
    expect(db.findFirst).not.toHaveBeenCalled()
  })
  it('rejects arbitrary tools and MCP locations', async () => {
    expect(
      configSchema.safeParse({ ...initial, url: 'https://example.org' }).success
    ).toBe(false)
    expect(await extensions(initial, new AbortController().signal)).toEqual([])
    vi.stubEnv('AGENT_MCP_URL', 'http://example.org')
    vi.stubEnv('AGENT_MCP_READ_TOOLS', 'search')
    expect(() => mcpConfig()).toThrow()
  })
  it('trims tool payloads without changing the persisted source', () => {
    vi.stubEnv('CONTEXT_WINDOW_OVERRIDE', '5000')
    const input = [
      { role: 'assistant', content: null },
      { role: 'tool', content: '测'.repeat(20000) },
    ]
    const fitted = fitTools(input, [], getDefaultModel().id, false)
    expect(fitted[1].content).toContain('截断')
    expect(input[1].content).toHaveLength(20000)
  })
})

it('intersects the server allowlist with read-only MCP tools', async () => {
  vi.stubEnv('AGENT_MCP_URL', 'https://tools.example.org/mcp')
  vi.stubEnv('AGENT_MCP_READ_TOOLS', 'lookup,write')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  vi.spyOn(Client.prototype, 'close').mockResolvedValue(undefined)
  vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
    tools: ['lookup', 'write', 'other'].map((name) => ({
      name,
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: name !== 'write' },
    })),
  })
  vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
    content: [{ type: 'text', text: 'value' }],
  })
  try {
    const tools = await extensions(
      { ...initial, mcp: true },
      new AbortController().signal
    )
    expect(tools.map((t) => t.name)).toEqual(['mcp_lookup'])
    expect(await tools[0].execute({})).toContain('value')
  } finally {
    vi.restoreAllMocks()
  }
})

it('requires the bound local account for browser and desktop at both entry points', async () => {
  vi.stubEnv('AGENT_LOCAL_USER_ID', 'other')
  vi.stubEnv('AGENT_BROWSER_ORIGINS', 'https://example.org')
  vi.stubEnv('AGENT_DSH_CLI', 'fake')
  for (const key of ['browser', 'computer']) {
    const config = { ...initial, [key]: true }
    expect((await send({ type: 'start', config, goal: 'test' })).status).toBe(
      403
    )
    await expect(
      withTools(
        config,
        new AbortController().signal,
        'owner',
        'job',
        async () => {}
      )
    ).rejects.toThrow('not authorized')
  }
  expect(db.create).not.toHaveBeenCalled()
})
it('reuses a single MCP connection and releases it even if the task fails', async () => {
  vi.stubEnv('AGENT_MCP_URL', 'https://tools.example.org/mcp')
  vi.stubEnv('AGENT_MCP_READ_TOOLS', 'lookup')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const connect = vi
    .spyOn(Client.prototype, 'connect')
    .mockResolvedValue(undefined)
  const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue(undefined)
  vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
    tools: [
      {
        name: 'lookup',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true },
      },
    ],
  })
  vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
    content: [{ type: 'text', text: 'ok' }],
  })
  try {
    await expect(
      withTools(
        { ...initial, mcp: true },
        new AbortController().signal,
        'owner',
        'job',
        async (tools) => {
          await tools[0].execute({})
          await tools[0].execute({})
          throw new Error('stop')
        }
      )
    ).rejects.toThrow('stop')
    expect(connect).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    vi.restoreAllMocks()
  }
})

it('rejects enqueue when the worker is offline', async () => {
  vi.mocked(workerState).mockResolvedValueOnce({
    online: false,
    interactive: false,
  })
  expect(
    (await send({ type: 'start', goal: 'hello', config: initial })).status
  ).toBe(503)
  expect(db.create).not.toHaveBeenCalled()
})
it('streams the final state only for jobs owned by the user', async () => {
  const row = {
    id: 'j',
    status: 'done',
    updatedAt: new Date(),
    progress: {},
    steps: [],
  }
  db.findMany.mockResolvedValueOnce([row]).mockResolvedValueOnce([row])
  const res = await live(
    new Request('http://localhost/api/agents/live?sessionId=s&job=j')
  )
  expect(await res.text()).toContain('"status":"done"')
  for (const [request] of db.findMany.mock.calls)
    expect(request.where.session).toEqual({ userId: 'owner' })
})
it('batches preview writes, omits reasoning and sanitizes model errors', async () => {
  const save = vi.fn(async (_progress: unknown) => {})
  const tracker = track('执行', save)
  tracker.event({ type: 'thinking_delta', content: 'sensitive' })
  tracker.event({ type: 'text_delta', content: 'hello' })
  tracker.event({ type: 'text_delta', content: ' world' })
  await tracker.flush()
  await tracker.flush()
  expect(save).toHaveBeenCalledTimes(1)
  expect(save.mock.calls[0][0]).toMatchObject({ preview: 'hello world' })
  expect(JSON.stringify(save.mock.calls)).not.toContain('sensitive')
  expect(
    failureMessage(new Error('SiliconFlow API error: 401 secret'))
  ).not.toContain('secret')
})

it('ends the live stream when the requester disconnects', async () => {
  const abort = new AbortController()
  abort.abort()
  const res = await live(
    new Request('http://localhost/api/agents/live?sessionId=s&job=j', {
      signal: abort.signal,
    })
  )
  expect(await res.text()).toBe('')
  expect(db.findMany).not.toHaveBeenCalled()
})

it('accepts only a goal and derives the available tools on the server', async () => {
  vi.stubEnv('AGENT_LOCAL_USER_ID', 'someone-else')
  vi.stubEnv('TAVILY_API_KEY', 'test')
  db.create.mockResolvedValueOnce({ id: 's', jobs: [{ id: 'j' }] })
  const res = await send({ type: 'start', goal: 'hello' })
  expect(res.status).toBe(200)
  expect(db.create.mock.calls[0][0].data.jobs.create.config).toMatchObject({
    auto: true,
    team: false,
    autonomous: true,
    web: true,
    browser: false,
    computer: false,
  })
})
it('does not connect optional services until the model requests them', async () => {
  vi.stubEnv('AGENT_MCP_URL', 'https://tools.example.org/mcp')
  vi.stubEnv('AGENT_MCP_READ_TOOLS', 'lookup')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const connect = vi
    .spyOn(Client.prototype, 'connect')
    .mockResolvedValue(undefined)
  vi.spyOn(Client.prototype, 'close').mockResolvedValue(undefined)
  vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
    tools: [
      {
        name: 'lookup',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true },
      },
    ],
  })
  try {
    await withTools(
      { ...initial, autonomous: true, mcp: true },
      new AbortController().signal,
      'owner',
      'j',
      async (tools) => {
        expect(connect).not.toHaveBeenCalled()
        const skill = tools.find((t) => t.name === 'read_skill')!
        expect(await skill.execute({ name: 'report' })).toContain('摘要')
        expect(connect).not.toHaveBeenCalled()
        await tools.find((t) => t.name === 'connect_mcp')!.execute({})
        expect(tools.map((t) => t.name)).toContain('mcp_lookup')
        expect(connect).toHaveBeenCalledTimes(1)
      }
    )
  } finally {
    vi.restoreAllMocks()
  }
})
