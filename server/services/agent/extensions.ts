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

export async function extensions(config: Config, signal: AbortSignal) {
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
            const connection = await connect()
            try {
              const response = await connection.callTool(
                { name: tool.name, arguments: args },
                undefined,
                { signal: abort, timeout: 30000 }
              )
              if (response.isError) throw new Error('MCP tool failed')
              return JSON.stringify(response.content).slice(0, 12000)
            } finally {
              await connection.close()
            }
          },
        })
      }
      if (!tools.some((t) => t.name.startsWith('mcp_')))
        throw new Error('No approved tools')
    } finally {
      await client.close()
    }
  }
  return tools
}
