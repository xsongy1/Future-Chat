import type {
  StreamContextWithTools,
  ToolExecutionResult as Result,
} from '../chat/stream.handler'
import type { ToolCall } from '../tools'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, Model } from '@earendil-works/pi-ai'
import { getModelById, resolveMaxOutputTokens } from '@/shared/constants/models'

interface Round {
  answerContent: string
  toolCalls: ToolCall[]
  toolPromises: Promise<Result>[]
  usage: {
    inputTokens: number
    outputTokens: number
    totalTokens: number
  } | null
}

interface ChatRuntimeInput extends Pick<
  StreamContextWithTools,
  | 'model'
  | 'contextMessages'
  | 'allowedTools'
  | 'cancelSignal'
  | 'enableThinking'
> {
  maxRounds: number
  read(deferTools: boolean): Promise<Round>
  execute(call: ToolCall): Promise<Result>
  finish(round: Round, results: Result[]): void
}

export async function runChatRuntime(input: ChatRuntimeInput) {
  if (process.env.CHAT_RUNTIME === 'legacy') {
    for (let i = 0; i < input.maxRounds; i++) {
      const turn = await input.read(false)
      if (!turn.toolCalls.length) break
      input.finish(turn, await Promise.all(turn.toolPromises))
    }
    return
  }
  await runPi(input)
}

// SiliconFlow retains the wire transcript, token deltas and first-request retry.
// Pi schedules subsequent turns and validates tool arguments.
async function runPi(input: ChatRuntimeInput) {
  const { runAgentLoop } = await import('@earendil-works/pi-agent-core')
  const { createAssistantMessageEventStream } =
    await import('@earendil-works/pi-ai')
  const info = getModelById(input.model)
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const model: Model<'openai-completions'> = {
    id: input.model,
    name: input.model,
    api: 'openai-completions',
    provider: 'siliconflow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    reasoning: input.enableThinking,
    input: ['text'],
    cost,
    contextWindow: info?.contextWindow ?? 0,
    maxTokens: info ? resolveMaxOutputTokens(info, input.enableThinking) : 0,
  }
  const results = new Map<string, Result>()
  let round = 0
  let turn: Round | undefined
  const tools: AgentTool[] = input.allowedTools.map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: tool.parameters as AgentTool['parameters'],
    async execute(id, args) {
      input.cancelSignal?.throwIfAborted()
      const result = await input.execute({
        id,
        type: 'function',
        function: { name: tool.name, arguments: JSON.stringify(args) },
      })
      results.set(id, result)
      return {
        content: [{ type: 'text', text: result.content }],
        details: result,
        isError: !result.success,
        terminate: round >= input.maxRounds,
      }
    },
  }))
  const last = input.contextMessages.at(-1)
  await runAgentLoop(
    [{ role: 'user', content: last?.content ?? '', timestamp: Date.now() }],
    { messages: [], tools },
    { model, convertToLlm: (messages) => messages, toolExecution: 'parallel' },
    async (event) => {
      if (event.type !== 'turn_end' || !turn || !turn.toolCalls.length) return
      input.finish(
        turn,
        event.toolResults.map(
          (result) =>
            results.get(result.toolCallId) ?? {
              toolCallId: result.toolCallId,
              name: result.toolName,
              success: false,
              content: JSON.stringify({ error: result.content }),
            }
        )
      )
    },
    input.cancelSignal,
    async () => {
      results.clear()
      const stream = createAssistantMessageEventStream()
      turn = round < input.maxRounds ? await input.read(true) : undefined
      round++
      const usage = turn?.usage
      const message: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        usage: {
          input: usage?.inputTokens ?? 0,
          output: usage?.outputTokens ?? 0,
          totalTokens: usage?.totalTokens ?? 0,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { ...cost, total: 0 },
        },
        content: [{ type: 'text', text: turn?.answerContent ?? '' }],
        stopReason: turn?.toolCalls.length ? 'toolUse' : 'stop',
      }
      for (const call of turn?.toolCalls ?? []) {
        message.content.push({
          type: 'toolCall',
          id: call.id,
          name: call.function.name,
          arguments: JSON.parse(call.function.arguments),
        })
      }
      stream.push({
        type: 'done',
        reason: turn?.toolCalls.length ? 'toolUse' : 'stop',
        message,
      })
      stream.end()
      return stream
    }
  )
}
