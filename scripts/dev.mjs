import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const web = spawn(
  process.execPath,
  [require.resolve('next/dist/bin/next'), 'dev', ...process.argv.slice(2)],
  { stdio: ['ignore', 'inherit', 'inherit'] }
)
const worker = spawn(
  process.execPath,
  [
    '--env-file-if-exists=.env',
    '--env-file-if-exists=.env.local',
    '--env-file-if-exists=.env.development',
    '--env-file-if-exists=.env.development.local',
    '--import',
    'tsx',
    'scripts/agent-worker.ts',
  ],
  { stdio: 'inherit' }
)
let closing = false
function stop(code) {
  if (closing) return
  closing = true
  process.exitCode = code
  for (const child of [web, worker])
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
}
for (const child of [web, worker]) {
  child.on('error', (error) => {
    console.error(error.message)
    stop(1)
  })
  child.on('exit', (code) => stop(code ?? 0))
}
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
