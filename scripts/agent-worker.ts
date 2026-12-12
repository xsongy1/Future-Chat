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
  while (!stopping) {
    try {
      if (!(await processNext())) await sleep(2000)
    } catch {
      console.warn('Agent queue unavailable. Check database and migrations.')
      await sleep(5000)
    }
  }
}
void main().finally(resetProbeResult)
