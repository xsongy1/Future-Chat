import { resetProbeResult } from '../server/services/image/network-probe'
import { processNext } from '../server/services/agent/jobs'
import { registerWorker } from '../server/services/agent/health'
import { prisma } from '../server/db/client'
import { setTimeout as sleep } from 'node:timers/promises'
async function main() {
  const id = crypto.randomUUID()
  const stop = new AbortController()
  process.once('SIGTERM', () => stop.abort())
  process.once('SIGINT', () => stop.abort())
  let nextSweep = 0
  let online = false
  let pulse: Promise<void> | undefined
  function beat() {
    if (!pulse)
      pulse = registerWorker(id)
        .then(() => {
          if (!online) console.log('[Agent] Worker 已连接任务队列')
          online = true
        })
        .catch(() => {
          online = false
          console.warn('[Agent] 无法连接队列，请检查 DATABASE_URL 和数据库迁移')
        })
        .finally(() => {
          pulse = undefined
        })
    return pulse
  }
  await beat()
  const timer = setInterval(beat, 5000)
  try {
    while (!stop.signal.aborted) {
      try {
        if (!online) {
          await sleep(1000)
          continue
        }
        const sweep = Date.now() >= nextSweep
        if (sweep)
          await prisma.agentWorker.deleteMany({
            where: { lastSeen: { lt: new Date(Date.now() - 86400000) } },
          })
        const worked = await processNext(sweep, stop.signal)
        if (sweep) nextSweep = Date.now() + 30000
        if (!worked) await sleep(1000)
      } catch (e) {
        console.warn(
          '[Agent] 队列检查失败',
          e instanceof Error ? e.name : '未知错误'
        )
        await sleep(3000)
      }
    }
  } finally {
    clearInterval(timer)
    await pulse
    await prisma.agentWorker.deleteMany({ where: { id } }).catch(() => {})
    resetProbeResult()
    await prisma.$disconnect()
  }
}
void main()
