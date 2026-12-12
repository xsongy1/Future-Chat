import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createInterface } from 'node:readline/promises'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, isAbsolute } from 'node:path'
import { origins } from './local-policy'
import type { Tool } from '../tools'

const browser = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_press_key',
  'browser_select_option',
  'browser_navigate_back',
  'browser_wait_for',
])
const desktop = new Set(['cua_get_api_reference', 'cua_run_code', 'cua_reset'])
export type Scope = {
  notice?: (activity: string) => void
  userId: string
  jobId: string
  cleanup: (fn: () => Promise<void>) => void
}

async function confirmOnce(
  job: string,
  name: string,
  args: unknown,
  signal: AbortSignal
) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  signal.throwIfAborted()
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const details = JSON.stringify(args).replace(
      /[\u202a-\u202e\u2066-\u2069]/g,
      '�'
    )
    const answer = await rl.question(
      '\n任务 ' +
        job +
        ' 请求 ' +
        name +
        '\n' +
        details +
        '\n操作结果将发送给模型。输入 YES 仅允许本次，其他输入拒绝 > ',
      { signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]) }
    )
    return answer === 'YES'
  } finally {
    rl.close()
  }
}

export async function localTools(
  kind: 'browser' | 'computer',
  scope: Scope,
  signal: AbortSignal
) {
  const dir = await mkdtemp(join(tmpdir(), 'future-agent-'))
  scope.cleanup(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const env: Record<string, string> = {}
  let args: string[]
  if (kind === 'browser') {
    const cli = join(
      dirname(
        createRequire(join(process.cwd(), 'package.json')).resolve(
          '@playwright/mcp/package.json'
        )
      ),
      'cli.js'
    )
    if (!origins().length) throw new Error('Missing browser origins')
    args = [
      cli,
      '--browser',
      process.platform === 'win32' ? 'msedge' : 'chrome',
      '--isolated',
      '--headless',
      '--block-service-workers',
      '--allowed-origins',
      origins().join(';'),
    ]
  } else {
    const cli = process.env.AGENT_DSH_CLI
    if (!cli || !isAbsolute(cli)) throw new Error('Invalid DSH CLI')
    const profile = join(dir, 'profiles', 'cua-mcp')
    await mkdir(profile, { recursive: true })
    await writeFile(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-cua-mcp',
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-cua-mcp'] } },
      })
    )
    env.DSH_HOME = dir
    env.DSH_CUA_CONSENT = 'elicit'
    args = [cli, '--profile', 'cua-mcp']
  }
  const client = new Client(
    { name: 'future-chat', version: '1' },
    { capabilities: { elicitation: { form: {} } } }
  )
  scope.cleanup(() => client.close())
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    if (params.mode === 'url') return { action: 'decline' }
    const fields = Object.entries(params.requestedSchema.properties)
    if (fields.length !== 1) return { action: 'decline' }
    const [key, field] = fields[0]
    if (field.type !== 'string' || !('enum' in field))
      return { action: 'decline' }
    scope.notice?.('等待本机终端批准应用访问')
    const once = field.enum?.find((v) =>
      /^(allow for this session|allow[_-]?session|session|allow[_-]?once)$/i.test(
        v
      )
    )
    if (
      !once ||
      !(await confirmOnce(
        scope.jobId,
        '授权应用（当前任务）',
        params.message,
        signal
      ))
    )
      return { action: 'decline' }
    return { action: 'accept', content: { [key]: once } }
  })
  const command =
    kind === 'computer' && process.env.AGENT_DSH_NODE
      ? process.env.AGENT_DSH_NODE
      : process.execPath
  if (!isAbsolute(command)) throw new Error('Invalid Node path')
  await client.connect(
    new StdioClientTransport({
      command,
      args,
      cwd: dir,
      env,
      stderr: process.env.AGENT_MCP_DEBUG === '1' ? 'inherit' : 'ignore',
    }),
    { signal, timeout: 30000 }
  )
  const list = await client.listTools(undefined, { signal, timeout: 15000 })
  const allowed = kind === 'browser' ? browser : desktop
  const tools: Tool[] = list.tools
    .filter((t) => allowed.has(t.name))
    .map((t) => ({
      name: t.name,
      description: t.description ?? t.name,
      parameters: t.inputSchema as Tool['parameters'],
      async execute(input, abort) {
        const active = abort ? AbortSignal.any([signal, abort]) : signal
        active.throwIfAborted()
        if ('filename' in input || 'filePath' in input)
          throw new Error('File output disabled')
        if (t.name === 'browser_navigate') {
          const url = new URL(String(input.url))
          if (url.username || url.password || !origins().includes(url.origin))
            throw new Error('Origin not approved')
        }
        if (t.name !== 'cua_get_api_reference')
          scope.notice?.('等待本机终端授权 · ' + t.name)
        if (
          t.name !== 'cua_get_api_reference' &&
          !(await confirmOnce(scope.jobId, t.name, input, active))
        )
          throw new Error('本机未授权')
        scope.notice?.('执行本机操作 · ' + t.name)
        const response = await client.callTool(
          { name: t.name, arguments: input },
          undefined,
          { signal: active, timeout: 120000 }
        )
        if (response.isError || !Array.isArray(response.content))
          throw new Error('MCP operation failed')
        const text = response.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n')
        return JSON.stringify({
          text: text.slice(0, 24000),
          truncated: text.length > 24000,
        })
      },
    }))
  if (
    !tools.some(
      (t) =>
        t.name === (kind === 'browser' ? 'browser_navigate' : 'cua_run_code')
    )
  )
    throw new Error('Provider unavailable')
  return tools
}
