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
      select: { id: true, status: true, steps: true },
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
