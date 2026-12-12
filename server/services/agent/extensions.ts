import { localTools, type Scope } from './local-mcp'
import { permitted } from './local-policy'
import type { Tool } from '../tools'
import { ensureToolsReady, toolRegistry } from '../tools'
import type { Config } from '@/shared/agents'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export function mcpConfig() {
  const endpoint = process.env.AGENT_MCP_URL
  const names = new Set(
    (process.env.AGENT_MCP_READ_TOOLS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  )
  if (!endpoint || !names.size) return
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Invalid MCP endpoint')
  return { url, names }
}

export async function extensions(
  config: Config,
  signal: AbortSignal,
  scope?: Scope
) {
  if (!permitted(config, scope?.userId ?? ''))
    throw new Error('Local tools not authorized')
  if (config.web || config.knowledge) await ensureToolsReady()
  const tools: Tool[] = []
  for (const [enabled, name] of [
    [config.web, 'web_search'],
    [config.knowledge, 'knowledge_search'],
  ] as const) {
    if (!enabled) continue
    const tool = toolRegistry.get(name)
    if (!tool) throw new Error('Tool unavailable')
    tools.push(tool)
  }
  if (config.mcp) {
    const settings = mcpConfig()
    if (!settings) throw new Error('MCP unavailable')
    const connect = async () => {
      const client = new Client({ name: 'future-chat', version: '1' })
      try {
        await client.connect(
          new StreamableHTTPClientTransport(settings.url, {
            requestInit: { redirect: 'error' },
          }),
          { signal, timeout: 15000 }
        )
        return client
      } catch (e) {
        await client.close()
        throw e
      }
    }
    const client = await connect()
    scope?.cleanup(() => client.close())
    try {
      const list = await client.listTools(undefined, { signal, timeout: 15000 })
      for (const tool of list.tools) {
        if (
          !settings.names.has(tool.name) ||
          !tool.annotations?.readOnlyHint ||
          !/^[a-zA-Z0-9_-]{1,60}$/.test(tool.name)
        )
          continue
        tools.push({
          name: 'mcp_' + tool.name,
          description: tool.description ?? tool.name,
          parameters: tool.inputSchema as Tool['parameters'],
          async execute(args, abort) {
            const connection = scope ? client : await connect()
            try {
              const response = await connection.callTool(
                { name: tool.name, arguments: args },
                undefined,
                { signal: abort, timeout: 30000 }
              )
              if (response.isError) throw new Error('MCP tool failed')
              return JSON.stringify(response.content).slice(0, 12000)
            } finally {
              if (!scope) await connection.close()
            }
          },
        })
      }
      if (!tools.some((t) => t.name.startsWith('mcp_')))
        throw new Error('No approved tools')
    } finally {
      if (!scope) await client.close()
    }
  }
  if (scope) {
    for (const kind of ['browser', 'computer'] as const)
      if (config[kind]) {
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          throw new Error('Local terminal required')
        tools.push(...(await localTools(kind, scope, signal)))
      }
  }
  return tools
}

export async function withTools<T>(
  config: Config,
  signal: AbortSignal,
  userId: string,
  jobId: string,
  run: (tools: Tool[]) => Promise<T>,
  notice?: (activity: string) => void
) {
  const cleanup: Array<() => Promise<void>> = []
  try {
    return await run(
      await extensions(config, signal, {
        userId,
        jobId,
        notice,
        cleanup: (fn) => cleanup.push(fn),
      })
    )
  } finally {
    for (const close of cleanup.reverse())
      await close().catch(() => console.warn('MCP cleanup failed', jobId))
  }
}
