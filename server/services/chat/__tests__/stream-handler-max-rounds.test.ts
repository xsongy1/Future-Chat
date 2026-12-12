/**
 * 集成回归测试：多轮 Function Calling 达到轮次上限时，落库正文不能为空
 *
 * 这个用例真的把 createSSEStreamWithTools 跑完 5 轮：
 * 每一轮上游都返回「一段正文 + 一个 tool_call」，所以循环是因为
 * 达到轮次上限后应直接收尾。
 *
 * 修复前：finalAnswerContent 只在"无工具调用"分支赋值 → 运行时是 ''
 *        → persistMessage 收到 answerContent: '' （前端已显示最后一轮正文，刷新后消失）
 * 修复后：每轮都用 pickPersistedAnswer 更新 → 落库的是最后一轮正文
 *
 * 外部依赖（上游 HTTP / 数据库 / 工具实现）全部 mock，只验证本模块的编排与落库内容。
 */

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  /** 每次 createChatCompletion 返回的下一个 reader（含第 1 轮之后发起的每一轮） */
  readers: [] as unknown[],
  readerIndex: 0,
  /** 每轮请求携带的消息条数，用于验证多轮上下文确实在累积 */
  messageCounts: [] as number[],
  persistMessage: vi.fn(),
  processImageResults: vi.fn((answer: string) => answer),
  executeByName: vi.fn(
    async (
      _name: string,
      _args: Record<string, unknown>,
      _signal?: AbortSignal,
      _context?: unknown
    ): Promise<string> => JSON.stringify({ ok: true })
  ),
}))

vi.mock('@/server/services/ai/siliconflow', () => ({
  createChatCompletion: vi.fn(
    async (_apiKey: string, options: { messages: unknown[] }) => {
      h.messageCounts.push(options.messages.length)
      const reader = h.readers[h.readerIndex]
      h.readerIndex++
      if (!reader) throw new Error('测试没有准备足够的上游流')
      return { reader }
    }
  ),
}))

vi.mock('@/server/services/chat/message-persister', () => ({
  persistMessage: h.persistMessage,
  processImageResults: h.processImageResults,
}))

vi.mock('@/server/services/tools', () => ({
  toolRegistry: {
    executeByName: h.executeByName,
  },
}))

vi.mock('@/server/services/tools/image-generation', () => ({
  executeImageGeneration: vi.fn(async () => ({
    url: 'https://example.com/x.png',
  })),
}))

import {
  createSSEStream,
  createSSEStreamWithTools,
} from '@/server/services/chat/stream.handler'

const encoder = new TextEncoder()

/** 把若干"OpenAI 兼容流式 chunk"拼成一个上游流 */
function makeUpstreamStream(
  chunks: unknown[]
): ReadableStreamDefaultReader<Uint8Array> {
  const payload =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') +
    'data: [DONE]\n\n'
  const bytes = encoder.encode(payload)
  let sent = false
  return {
    read: async () => {
      if (sent) return { done: true, value: undefined }
      sent = true
      return { done: false, value: bytes }
    },
    cancel: async () => {},
  } as unknown as ReadableStreamDefaultReader<Uint8Array>
}

/** 一轮的上游响应：一段正文 + 一个 tool_call（arguments 分两片到达，验证按 index 累加） */
function makeRoundChunks(round: number) {
  return [
    { choices: [{ delta: { content: `第${round}轮正文` } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${round}`,
                function: { name: 'web_search', arguments: '{"que' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }],
          },
        },
      ],
    },
    {
      choices: [{ delta: {} }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  ]
}

const allowedTools = [
  {
    name: 'web_search',
    description: '联网搜索',
    parameters: { type: 'object', properties: { query: { type: 'string' } } },
  },
] as never

function makeContext() {
  return {
    messageId: 'msg-1',
    conversationId: 'conv-1',
    userId: 'user-1',
    sessionId: 'sess-1',
    apiKey: 'sk-test',
    model: 'test-model',
    contextMessages: [{ role: 'user', content: '帮我查一下' }],
    enableThinking: false,
    thinkingBudget: 4096,
    allowedTools,
  }
}

/** 把 SSE 流读空（模拟客户端消费），返回收到的事件类型序列 */
async function drain(stream: ReadableStream): Promise<string[]> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const events: string[] = []
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const raw = line.slice(6).trim()
      if (raw === '[DONE]') {
        events.push('done')
        continue
      }
      try {
        events.push((JSON.parse(raw) as { type: string }).type)
      } catch {
        /* 非法行忽略 */
      }
    }
  }
  return events
}

describe.each(['pi', 'legacy'])(
  '%s createSSEStreamWithTools：轮次跑满上限时的持久化内容',
  (runtime) => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })
    beforeEach(() => {
      vi.stubEnv('CHAT_RUNTIME', runtime)
      h.readerIndex = 0
      h.messageCounts.length = 0
      h.persistMessage.mockClear()
      h.processImageResults.mockClear()
      h.executeByName.mockClear()
      // 第 1 轮的流由用例显式传入，这里准备的是"第 2~5 轮"各发起一次请求所需的流。
      h.readers = [2, 3, 4, 5].map((r) =>
        makeUpstreamStream(makeRoundChunks(r))
      )
    })

    it('无工具时单轮结束，不发起额外请求', async () => {
      const stream = createSSEStreamWithTools(
        makeUpstreamStream([
          { choices: [{ delta: { content: '你好' } }] },
        ]) as unknown as ReadableStreamDefaultReader<Uint8Array>,
        { ...makeContext(), allowedTools: [] } as never
      )
      expect(await drain(stream)).toContain('complete')
      expect(h.messageCounts).toEqual([])
      expect(h.persistMessage).toHaveBeenCalledTimes(1)
    })
    it('5 轮全部带工具调用时，落库正文是最后一轮的正文明文（不是空字符串）', async () => {
      const stream = createSSEStreamWithTools(
        makeUpstreamStream(
          makeRoundChunks(1)
        ) as unknown as ReadableStreamDefaultReader<Uint8Array>,
        makeContext() as never
      )

      const events = await drain(stream)

      // 落库只发生一次，且内容不是空的
      expect(h.persistMessage).toHaveBeenCalledTimes(1)
      const [, , , content] = h.persistMessage.mock.calls[0] as [
        string,
        string,
        string,
        { answerContent: string },
      ]
      expect(content.answerContent).toBe('第5轮正文')

      // 工具确实被调用了 5 次（一轮一次），且参数分片被正确拼成合法 JSON
      expect(h.executeByName).toHaveBeenCalledTimes(5)
      expect(h.executeByName.mock.calls[0][1]).toEqual({ query: 'x' })

      expect(h.messageCounts).toHaveLength(4)
      // 每轮把「assistant(tool_calls) + 1 条 tool 结果」追加进上下文，所以消息数每轮 +2
      expect(h.messageCounts).toEqual([3, 5, 7, 9])

      // 客户端侧拿到了完整收尾事件
      expect(events.filter((e) => e === 'tool_call')).toHaveLength(5)
      expect(events.filter((e) => e === 'complete')).toHaveLength(1)
      expect(events.at(-1)).toBe('done')
    })

    it('对照：某一轮不再调用工具时，落库的就是那一轮正文（原有正常路径未被破坏）', async () => {
      // 第 2 轮没有 tool_call → 循环在 round=2 就 break
      h.readers = [
        makeUpstreamStream([{ choices: [{ delta: { content: '最终回答' } }] }]),
      ]

      const stream = createSSEStreamWithTools(
        makeUpstreamStream(
          makeRoundChunks(1)
        ) as unknown as ReadableStreamDefaultReader<Uint8Array>,
        makeContext() as never
      )
      await drain(stream)

      const [, , , content] = h.persistMessage.mock.calls[0] as [
        string,
        string,
        string,
        { answerContent: string },
      ]
      expect(content.answerContent).toBe('最终回答')
      expect(h.executeByName).toHaveBeenCalledTimes(1)
      // 只有第 2 轮这一次后续请求，上下文为「原始 1 条 + assistant + tool」= 3 条
      expect(h.messageCounts).toEqual([3])
    })
  }
)

it('Pi opens the initial stream once and signals readiness', async () => {
  vi.stubEnv('CHAT_RUNTIME', 'pi')
  try {
    const ready = Promise.withResolvers<void>()
    const context = makeContext()
    const open = vi.fn(async () => ({
      reader: makeUpstreamStream([
        { choices: [{ delta: { content: 'ready' } }] },
      ]),
      messages: context.contextMessages,
    }))
    const stream = createSSEStreamWithTools(undefined, {
      ...context,
      open,
      ready,
    } as never)
    await ready.promise
    expect(await drain(stream)).toContain('complete')
    expect(open).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllEnvs()
  }
})
it('Pi propagates first request failures before SSE headers', async () => {
  vi.stubEnv('CHAT_RUNTIME', 'pi')
  try {
    const ready = Promise.withResolvers<void>()
    const stream = createSSEStreamWithTools(undefined, {
      ...makeContext(),
      open: async () => {
        throw new Error('provider unavailable')
      },
      ready,
    } as never)
    await expect(ready.promise).rejects.toThrow('provider unavailable')
    await expect(drain(stream)).rejects.toThrow('provider unavailable')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('保留无尾换行的最后一段正文和跨字节中文', async () => {
  const data = encoder.encode(
    'data: {"choices":[{"delta":{"content":"结束"}}]}'
  )
  const reader = new ReadableStream<Uint8Array>({
    start(c) {
      for (const b of data) c.enqueue(Uint8Array.of(b))
      c.close()
    },
  }).getReader()
  const output = vi.fn()
  await drain(
    createSSEStreamWithTools(reader, { ...makeContext(), onAnswer: output })
  )
  expect(output).toHaveBeenCalledWith('结束')
})
it('上游流内错误不能作为成功结果保存', async () => {
  const output = vi.fn()
  const stream = createSSEStreamWithTools(
    makeUpstreamStream([{ error: { message: 'failed' } }]),
    { ...makeContext(), onAnswer: output }
  )
  await expect(drain(stream)).rejects.toThrow()
  expect(output).not.toHaveBeenCalled()
})
it('后台任务不生成无消费者的 SSE 数据', async () => {
  const output = vi.fn()
  const stream = createSSEStreamWithTools(
    makeUpstreamStream([{ choices: [{ delta: { content: '结果' } }] }]),
    { ...makeContext(), onAnswer: output }
  )
  expect(await new Response(stream).text()).toBe('')
  expect(output).toHaveBeenCalledWith('结果')
})

it('旧内核取消单轮聊天时关闭流且不写入答案', async () => {
  h.persistMessage.mockClear()
  const stream = createSSEStream(makeUpstreamStream([]), {
    ...makeContext(),
    cancelSignal: AbortSignal.abort(),
  })
  expect(await drain(stream)).toEqual([])
  expect(h.persistMessage).not.toHaveBeenCalled()
})

it('refreshes the Pi tool set after discovery without starting a second agent', async () => {
  const input = (name: string) =>
    makeUpstreamStream([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: name, function: { name, arguments: '{}' } },
              ],
            },
          },
        ],
      },
    ])
  const parameters = { type: 'object' as const, properties: {}, required: [] }
  const execute = vi.fn(async () => 'ok')
  const tools: import('@/server/services/tools').Tool[] = [
    {
      name: 'connect_mcp',
      description: 'discover',
      parameters,
      execute: async () => {
        tools.splice(0, 1, {
          name: 'mcp_lookup',
          description: 'lookup',
          parameters,
          execute,
        })
        return 'ready'
      },
    },
  ]
  h.readerIndex = 0
  h.readers = [
    input('mcp_lookup'),
    makeUpstreamStream([{ choices: [{ delta: { content: 'done' } }] }]),
  ]
  const done = vi.fn()
  await drain(
    createSSEStreamWithTools(input('connect_mcp'), {
      ...makeContext(),
      allowedTools: tools,
      onAnswer: done,
    })
  )
  expect(execute).toHaveBeenCalledTimes(1)
  expect(done).toHaveBeenCalledWith('done')
})
