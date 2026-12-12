import { z } from 'zod'
export const skills = {
  natural: '按用户要求自然作答，简单问题直接简短回答。',
  concise: '先给出结论，再列出三条依据。标出不确定之处。',
  report: '按摘要、证据、风险和建议组织报告，保留可核对的来源。',
  checklist: '输出可执行的清单，每项包含验收条件。',
}
export const fileSchema = z.object({
  name: z
    .string()
    .max(90)
    .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]*\.(txt|md|csv|json)$/iu),
  content: z
    .string()
    .max(32000)
    .refine((value) => !value.includes('\0')),
})
export type WorkspaceFile = z.infer<typeof fileSchema>
export const configSchema = z
  .object({
    files: z.array(fileSchema).max(3).optional(),
    role: z.string().trim().min(1).max(500),
    skill: z
      .string()
      .regex(/^(natural|report|concise|checklist|custom:[a-zA-Z0-9_-]{1,48})$/),
    team: z.boolean(),
    auto: z.boolean().optional(),
    autonomous: z.boolean().optional(),
    web: z.boolean(),
    knowledge: z.boolean(),
    mcp: z.boolean(),
    browser: z.boolean().optional(),
    computer: z.boolean().optional(),
  })
  .strict()
const planSchema = z.array(z.string().max(100)).max(6).optional()
export const stepSchema = z.object({
  role: z.string(),
  output: z.string(),
  plan: planSchema,
  files: z.array(fileSchema).max(4).optional(),
  tools: z.array(z.string()),
})
export type Config = z.infer<typeof configSchema>
export type Step = z.infer<typeof stepSchema>
export type Progress = {
  role?: string
  plan?: string[]
  preview?: string
  activity?: string
  error?: string
  tools?: string[]
}
export type WorkerState = { online: boolean; interactive: boolean }
export type Session = {
  id: string
  title: string
  memory: string
  jobs: {
    id: string
    goal: string
    status: string
    progress?: Progress
    steps: Step[]
    config: Config
  }[]
}
export const busy = (status: string) =>
  status === 'queued' || status === 'running'
export const initial: Config = {
  role: '智能助理',
  skill: 'natural',
  auto: true,
  team: false,
  web: false,
  knowledge: false,
  mcp: false,
}
