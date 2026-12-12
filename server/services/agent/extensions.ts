import { skillCatalog } from './skills'
import { initial, skills } from '@/shared/agents'
import { createWebSearchTool, createKnowledgeSearchTool } from '../tools'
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
  if (config.autonomous && scope) return automaticTools(config, signal, scope)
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

async function automaticTools(
  config: Config,
  signal: AbortSignal,
  scope: Scope
) {
  const tools: Tool[] = []
  let privateMode = false
  const protect = (tool: Tool): Tool => ({
    ...tool,
    execute: async (...args) => {
      if (privateMode)
        throw new Error('本次任务已读取私有知识库，不能再发送外部请求')
      return tool.execute(...args)
    },
  })
  if (config.web && process.env.TAVILY_API_KEY)
    tools.push(protect(createWebSearchTool(process.env.TAVILY_API_KEY)))
  if (config.knowledge) {
    const knowledge = createKnowledgeSearchTool(process.env.SILICONFLOW_API_KEY)
    tools.push({
      ...knowledge,
      description:
        '仅在用户明确要求查询其私有知识库或已上传文件时使用。读取后本任务关闭外部工具。',
      execute: async (...args) => {
        privateMode = true
        const keep = tools.filter((t) =>
          [
            'set_plan',
            'list_files',
            'read_file',
            'write_file',
            'edit_file',
            'knowledge_search',
            'read_skill',
            'request_review',
          ].includes(t.name)
        )
        tools.splice(0, tools.length, ...keep)
        return knowledge.execute(...args)
      },
    })
  }
  const catalog = await skillCatalog().catch(
    () => new Map(Object.entries(skills))
  )
  const names = [...catalog.keys()].filter((name) => name !== 'natural')
  tools.push({
    name: 'read_skill',
    description:
      '按需读取专业指引。report 报告，checklist 清单，concise 摘要，custom 为已安装技能。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名', enum: names },
      },
      required: ['name'],
    },
    execute: async ({ name }) => {
      const value = catalog.get(String(name))
      if (!value) throw new Error('Skill unavailable')
      return JSON.stringify({ instructions: value })
    },
  })
  const labels = {
    browser: '操作用户指定的网页，打开隔离浏览器。',
    computer: '使用本机桌面应用，需要用户在本机逐次授权。',
    mcp: '发现服务端已授权的只读扩展工具。',
  }
  for (const kind of ['mcp', 'browser', 'computer'] as const) {
    if (!config[kind]) continue
    if (
      kind !== 'mcp' &&
      (!process.stdin.isTTY ||
        !process.stdout.isTTY ||
        !permitted({ ...initial, [kind]: true }, scope.userId))
    )
      continue
    const name = 'connect_' + kind
    let pending: Promise<Tool[]> | undefined
    tools.push(
      protect({
        name,
        description:
          labels[kind] + '仅任务确有需要时连接一次，下一轮使用返回的工具。',
        parameters: { type: 'object', properties: {}, required: [] },
        async execute() {
          signal.throwIfAborted()
          pending ??= extensions({ ...initial, [kind]: true }, signal, scope)
          const loaded = await pending
          if (!privateMode) {
            for (const tool of loaded)
              if (!tools.some((item) => item.name === tool.name))
                tools.push(protect(tool))
            const offset = tools.findIndex((item) => item.name === name)
            if (offset !== -1) tools.splice(offset, 1)
          }
          return JSON.stringify({ available: loaded.map((t) => t.name) })
        },
      })
    )
  }
  return tools
}
