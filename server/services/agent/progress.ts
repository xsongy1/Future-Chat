import type { RuntimeEvent } from './events'
import type { Progress } from '@/shared/agents'

export function failureMessage(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (/Missing API key|API error: (401|403)/i.test(message))
    return '模型密钥缺失或无效，请检查个人设置。'
  if (/API error: 402/.test(message)) return '模型账户余额不足。'
  if (/API error: 429/.test(message)) return '模型服务限流，请稍后重试。'
  if (/Local terminal required/.test(message))
    return '请在本机交互终端启动 Worker 后重试。'
  if (
    /MCP|Provider unavailable|Local tools|DSH|Connection closed/i.test(message)
  )
    return '工具连接或授权失败，请检查 MCP 配置、本机绑定和终端。'
  if (/Skill unavailable/.test(message)) return '未找到技能，请检查技能目录。'
  if (/Tool unavailable/.test(message))
    return '所选工具不可用，请检查搜索或知识库配置。'
  if (/No output/.test(message)) return '模型没有返回正文，请调整任务后重试。'
  if (/fetch failed|API error|模型服务/.test(message))
    return '模型请求失败，请检查服务及网络连接。'
  return '执行中断，请查看 Worker 终端并从已保存步骤继续。'
}

export function track(role: string, save: (value: Progress) => Promise<void>) {
  const state: Progress = { role, activity: '准备执行', preview: '', tools: [] }
  const active = new Map<string, string>()
  let dirty = true
  let flushing: Promise<void> | undefined
  function event(e: RuntimeEvent) {
    switch (e.type) {
      case 'turn_start':
        state.activity = '请求模型'
        state.preview = ''
        break
      case 'thinking_delta':
        if (state.activity === '分析中') return
        state.activity = '分析中'
        break
      case 'text_delta':
        state.preview = (state.preview + e.content).slice(-12000)
        state.activity = '正在生成'
        break
      case 'tool_start':
        active.set(e.id, e.name)
        state.tools!.push(e.name)
        state.activity = '调用工具 · ' + [...active.values()].join('、')
        break
      case 'tool_end':
        active.delete(e.id)
        state.activity = active.size
          ? '调用工具 · ' + [...active.values()].join('、')
          : '已收到工具结果'
        break
      default:
        return
    }
    dirty = true
  }
  function notice(activity: string) {
    state.activity = activity
    dirty = true
  }
  async function flush() {
    if (flushing) return flushing
    if (!dirty) return
    dirty = false
    flushing = save({ ...state, tools: [...state.tools!] })
      .catch(() => {
        dirty = true
      })
      .finally(() => {
        flushing = undefined
      })
    return flushing
  }
  return {
    event,
    notice,
    flush,
    plan(items: string[]) {
      state.plan = items
      dirty = true
    },
  }
}
