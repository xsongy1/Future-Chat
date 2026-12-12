import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { skills } from '@/shared/agents'

// Only the administrator controls the directory. Skill text cannot grant tools.
export async function skillCatalog() {
  const catalog = new Map<string, string>(Object.entries(skills))
  const dir = process.env.AGENT_SKILLS_DIR
  if (!dir) return catalog
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,48}$/.test(entry.name))
      continue
    const content = await readFile(
      join(dir, entry.name, 'SKILL.md'),
      'utf8'
    ).catch(() => null)
    const instructions = content
      ?.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .trim()
    if (instructions && instructions.length <= 8000)
      catalog.set('custom:' + entry.name, instructions)
  }
  return catalog
}
