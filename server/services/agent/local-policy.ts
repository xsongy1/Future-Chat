import type { Config } from '@/shared/agents'

export function origins() {
  return (process.env.AGENT_BROWSER_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      try {
        const url = new URL(s)
        return (
          url.protocol === 'https:' &&
          url.origin === s &&
          !url.host.includes('*')
        )
      } catch {
        return false
      }
    })
}
export function capabilities(userId: string) {
  const owner = !!userId && process.env.AGENT_LOCAL_USER_ID === userId
  return {
    browser: owner && origins().length > 0,
    computer: owner && !!process.env.AGENT_DSH_CLI,
  }
}
export function permitted(config: Config, userId: string) {
  const allowed = capabilities(userId)
  return (
    (!config.browser || allowed.browser) &&
    (!config.computer || allowed.computer)
  )
}
