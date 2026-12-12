import { resetProbeResult } from '../server/services/image/network-probe'
import { processNext } from '../server/services/agent/jobs'
import { setTimeout as sleep } from 'node:timers/promises'
async function main() {
  let stopping = false
  process.on('SIGTERM', () => {
    stopping = true
  })
  process.on('SIGINT', () => {
    stopping = true
  })
  let nextSweep = 0
  while (!stopping) {
    try {
      const sweep = Date.now() >= nextSweep
      const worked = await processNext(sweep)
      if (sweep) nextSweep = Date.now() + 30000
      if (!worked) await sleep(2000)
    } catch {
      console.warn('Agent queue unavailable. Check database and migrations.')
      await sleep(5000)
    }
  }
}
void main().finally(resetProbeResult)
