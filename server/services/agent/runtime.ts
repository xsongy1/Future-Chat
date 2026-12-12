import type {
  StreamContextWithTools,
  ToolExecutionResult as Result,
} from '../chat/stream.handler'
import type { ToolCall } from '../tools'
import type { RuntimeEvent } from './events'
import { runPi } from './pi.runtime'
export interface Round {
  answerContent: string
  toolCalls: ToolCall[]
  toolPromises: Promise<Result>[]
  usage: {
    inputTokens: number
    outputTokens: number
    totalTokens: number
  } | null
}

export interface ChatRuntimeInput extends Pick<
  StreamContextWithTools,
  | 'model'
  | 'contextMessages'
  | 'allowedTools'
  | 'cancelSignal'
  | 'enableThinking'
> {
  forcePi?: boolean
  onEvent?: (event: RuntimeEvent) => void
  maxRounds: number
  read(deferTools: boolean): Promise<Round>
  execute(call: ToolCall): Promise<Result>
  finish(round: Round, results: Result[]): void
}

export async function runChatRuntime(input: ChatRuntimeInput) {
  if (!input.forcePi && process.env.CHAT_RUNTIME === 'legacy') {
    for (let i = 0; i < input.maxRounds; i++) {
      const turn = await input.read(false)
      if (!turn.toolCalls.length) break
      input.finish(turn, await Promise.all(turn.toolPromises))
    }
    return
  }
  await runPi(input)
}
