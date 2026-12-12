import { fileSchema, type WorkspaceFile } from '@/shared/agents'
import type { Tool } from '../tools'

export function fileWorkspace(inputs: WorkspaceFile[]) {
  const files = new Map(inputs.map((f) => [f.name, f]))
  const outputs = new Map<string, WorkspaceFile>()
  const name = {
    type: 'string',
    description: '会话中的文件名，支持 txt、md、csv、json，不允许路径',
  }
  function read(key: unknown) {
    const file = files.get(String(key))
    if (!file) throw new Error('文件不存在，请用 list_files 查看')
    return file
  }
  function save(value: unknown) {
    const file = fileSchema.parse(value)
    if (!outputs.has(file.name) && outputs.size >= 4)
      throw new Error('每轮最多交付四个文件')
    if (/\.json$/i.test(file.name)) JSON.parse(file.content)
    files.set(file.name, file)
    outputs.set(file.name, file)
    return JSON.stringify({ saved: file.name, length: file.content.length })
  }
  const tools: Tool[] = [
    {
      name: 'list_files',
      description: '列出本轮和最近三轮已完成任务中的文件，重名取最新版本',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: async () =>
        JSON.stringify(
          [...files.values()].map((f) => ({
            name: f.name,
            length: f.content.length,
          }))
        ),
    },
    {
      name: 'read_file',
      description: '读取文件内容。每次最多 6000 字符，按 nextOffset 继续读取。',
      parameters: {
        type: 'object',
        properties: {
          name,
          offset: { type: 'number', description: '起始字符位置，默认 0' },
        },
        required: ['name'],
      },
      execute: async (args) => {
        const { content } = read(args.name)
        const start = Number(args.offset ?? 0)
        if (!Number.isSafeInteger(start) || start < 0 || start > content.length)
          throw new Error('无效位置')
        return JSON.stringify({
          data: content.slice(start, start + 6000),
          nextOffset: start + 6000 < content.length ? start + 6000 : null,
        })
      },
    },
    {
      name: 'write_file',
      description:
        '创建可下载文件或保存新版本，每个最多 32000 字符。不会改动原件。',
      parameters: {
        type: 'object',
        properties: {
          name,
          content: { type: 'string', description: '完整文件正文' },
        },
        required: ['name', 'content'],
      },
      execute: async (args) => save(args),
    },
    {
      name: 'edit_file',
      description: '替换文件中唯一匹配的文本并交付新版本。',
      parameters: {
        type: 'object',
        properties: {
          name,
          before: { type: 'string', description: '唯一原文' },
          after: { type: 'string', description: '新文本' },
        },
        required: ['name', 'before', 'after'],
      },
      execute: async (args) => {
        const file = read(args.name)
        const { before, after } = args
        if (
          typeof before !== 'string' ||
          !before ||
          typeof after !== 'string' ||
          !file.content.includes(before) ||
          file.content.indexOf(before) !== file.content.lastIndexOf(before)
        )
          throw new Error('请选择一处唯一匹配的原文')
        return save({
          ...file,
          content: file.content.replace(before, () => after),
        })
      },
    },
  ]
  return { tools, outputs, hasUploads: inputs.length > 0 }
}
