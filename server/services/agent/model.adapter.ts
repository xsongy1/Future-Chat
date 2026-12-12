import {
  createChatCompletion,
  type ChatCompletionOptions,
} from '../ai/siliconflow'
import { isContextLengthError } from '../chat/context'
import { estimateTokens } from '../chat/context/tokens'
import { resolveContextWindowPlan } from '../chat/context/budget'
import { getContextConfig } from '../chat/context/config'
import { getModelById } from '@/shared/constants/models'

type Messages = { role: string; content: string | null }[]
export async function openModel(
  key: string,
  options: Omit<ChatCompletionOptions, 'messages'>,
  messages: Messages,
  fallback?: Messages
) {
  try {
    return {
      ...(await createChatCompletion(key, {
        ...options,
        messages: messages as ChatCompletionOptions['messages'],
      })),
      messages,
    }
  } catch (error) {
    if (!fallback || options.signal?.aborted || !isContextLengthError(error))
      throw error
    return {
      ...(await createChatCompletion(key, {
        ...options,
        messages: fallback as ChatCompletionOptions['messages'],
      })),
      messages: fallback,
    }
  }
}

// Preserve assistant/tool pairs. Shrink only the model-facing copy of tool output.
export function fitTools<T extends { role: string; content: string | null }>(
  messages: T[],
  tools: unknown,
  model: string,
  thinking: boolean
) {
  const info = getModelById(model)
  if (!info) return messages
  const limit = resolveContextWindowPlan(
    info,
    thinking,
    getContextConfig()
  ).hardInputLimitTokens
  let fitted = messages
  for (const size of [16000, 4000, 1000, 200]) {
    if (estimateTokens(JSON.stringify([tools, fitted])) <= limit) return fitted
    fitted = fitted.map((m) =>
      m.role === 'tool' && m.content && m.content.length > size
        ? { ...m, content: m.content.slice(0, size) + '…[截断]' }
        : m
    )
  }
  if (estimateTokens(JSON.stringify([tools, fitted])) > limit)
    throw new Error('工具上下文超出模型窗口')
  return fitted
}
