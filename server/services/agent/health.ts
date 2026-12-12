import { prisma } from '@/server/db/client'
export async function workerState() {
  const workers = await prisma.agentWorker.findMany({
    where: { lastSeen: { gt: new Date(Date.now() - 20000) } },
    select: { interactive: true },
  })
  return {
    online: workers.length > 0,
    interactive: workers.some((w) => w.interactive),
  }
}
export async function registerWorker(id: string) {
  const data = {
    lastSeen: new Date(),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  }
  await prisma.agentWorker.upsert({
    where: { id },
    create: { id, ...data },
    update: data,
  })
}
