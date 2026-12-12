import type { AgentEvent } from '@earendil-works/pi-agent-core'
export type RuntimeEvent =
  | { type: 'agent_start' | 'agent_end' | 'turn_start' | 'turn_end' }
  | { type: 'tool_start' | 'tool_end'; name: string; id: string }
  | { type: 'text_delta' | 'thinking_delta'; content: string }
  | { type: 'tool_progress'; id: string; progress: number }
  | { type: 'error'; error: unknown }

export function lifecycle(event: AgentEvent): RuntimeEvent | undefined {
  switch (event.type) {
    case 'agent_start':
    case 'agent_end':
    case 'turn_start':
    case 'turn_end':
      return { type: event.type }
    case 'tool_execution_start':
    case 'tool_execution_end':
      return {
        type: event.type === 'tool_execution_start' ? 'tool_start' : 'tool_end',
        name: event.toolName,
        id: event.toolCallId,
      }
  }
}
