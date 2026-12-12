import { localTools } from '../server/services/agent/local-mcp'
import assert from 'node:assert/strict'
async function main() {
  process.env.AGENT_BROWSER_ORIGINS = 'https://example.org'
  for (const kind of ['browser', 'computer'] as const) {
    if (kind === 'computer' && !process.env.AGENT_DSH_CLI) continue
    const clean: Array<() => Promise<void>> = []
    try {
      const tools = await localTools(
        kind,
        { userId: 'test', jobId: 'discovery', cleanup: (f) => clean.push(f) },
        AbortSignal.timeout(60000)
      )
      console.log(
        kind,
        tools.map((t) => t.name)
      )
      if (kind === 'computer') {
        const result = JSON.parse(
          await tools
            .find((t) => t.name === 'cua_get_api_reference')!
            .execute({})
        )
        assert(result.text.length > 0)
        console.log(
          'CUA reference',
          result.text.length,
          'truncated',
          result.truncated
        )
      }
      if (kind === 'browser') {
        const navigate = tools.find((t) => t.name === 'browser_navigate')!
        await assert.rejects(
          navigate.execute({ url: 'https://unapproved.invalid' }),
          /Origin not approved/
        )
        assert(!tools.some((t) => t.name === 'browser_evaluate'))
      }
    } finally {
      for (const f of clean.reverse()) await f()
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
