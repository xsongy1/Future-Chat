'use client'
import Link from 'next/link'
import { useEffect, useState, useRef } from 'react'
import { ArrowLeft, ArrowUp, Layers, Plus, Trash2 } from 'lucide-react'
import { busy, initial, type Config, type Session } from '@/shared/agents'

const status: Record<string, string> = {
  queued: '排队中',
  running: '执行中',
  interrupted: '已中断',
  cancelled: '已取消',
  failed: '执行失败',
  done: '已完成',
}
const field =
  'w-full rounded-lg border bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600'
export default function Workspace() {
  const [sessions, setSessions] = useState<Pick<Session, 'id' | 'title'>[]>([])
  const [id, select] = useState('')
  const [config, setConfig] = useState(initial)
  const [goal, setGoal] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [custom, setCustom] = useState<string[]>([])
  const [local, setLocal] = useState({ browser: false, computer: false })
  const [mcp, setMcp] = useState(false)
  const [detail, setDetail] = useState<Session | null>(null)
  const session = detail?.id === id ? detail : null
  const [revision, reload] = useState(0)
  const loaded = useRef('')
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout>
    let inFlight = false
    let active: string[] = []
    async function refresh(full: boolean) {
      if (signal.aborted || inFlight || document.hidden) return
      clearTimeout(timer)
      inFlight = true
      let retry = false
      try {
        const params = new URLSearchParams()
        if (id) params.set('sessionId', id)
        if (!full) for (const key of active) params.append('job', key)
        const res = await fetch('/api/agents?' + params, {
          cache: 'no-store',
          signal,
        })
        if (!res.ok) {
          if (res.status === 401) {
            setSessions([])
            setDetail(null)
            active = []
          }
          throw new Error(
            res.status === 401 ? '请先登录' : '无法加载任务，请稍后重试'
          )
        }
        const data = await res.json()
        if (signal.aborted) return
        setLoadError('')
        if (full) {
          const current: Session | null = data.session
          setSessions(data.sessions)
          setDetail(current)
          setCustom(data.customSkills)
          setMcp(data.mcp)
          setLocal(data.local)
          if (id && !current) {
            select('')
            setGoal('')
            setConfig(initial)
            return
          }
          if (loaded.current !== id) {
            const saved = current?.jobs[0]?.config ?? initial
            setConfig({
              ...saved,
              browser: false,
              computer: false,
              mcp: saved.mcp && data.mcp,
            })
            loaded.current = id
          }
          active =
            current?.jobs.filter((j) => busy(j.status)).map((j) => j.id) ?? []
        } else {
          const updates: Pick<
            Session['jobs'][number],
            'id' | 'status' | 'steps'
          >[] = data.updates
          if (updates.length !== active.length) {
            reload((v) => v + 1)
            return
          }
          setDetail(
            (prev) =>
              prev && {
                ...prev,
                jobs: prev.jobs.map((job) => {
                  const patch = updates.find((u) => u.id === job.id)
                  return patch ? { ...job, ...patch } : job
                }),
              }
          )
          active = updates.filter((j) => busy(j.status)).map((j) => j.id)
        }
      } catch (e) {
        if (!signal.aborted && e instanceof Error) {
          setLoadError(e.message)
          retry = e.message !== '请先登录'
        }
      } finally {
        inFlight = false
        if (!signal.aborted && (retry || active.length))
          timer = setTimeout(() => void refresh(retry), retry ? 10000 : 5000)
      }
    }
    function visible() {
      if (!document.hidden) void refresh(true)
    }
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [id, revision])
  async function act(type: string, body: object) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, ...body }),
      })
      if (!res.ok) {
        setError((await res.json()).error)
        return
      }
      const result = await res.json()
      if (type === 'start') {
        select(result.sessionId)
        setGoal('')
      }
      if (type === 'delete') select('')
      reload((v) => v + 1)
    } catch {
      setError('请求失败，请刷新确认任务状态')
    } finally {
      setSaving(false)
    }
  }
  return (
    <main className="min-h-screen bg-muted/40 text-foreground">
      <header className="flex items-center gap-6 border-b bg-background px-6 py-4">
        <Link href="/chat" className="flex items-center gap-2 text-sm">
          <ArrowLeft size={16} />
          聊天
        </Link>
        <h1 className="flex items-center gap-2 border-l pl-6 font-semibold">
          <Layers size={18} className="text-teal-600" />
          Agent 工作空间
        </h1>
      </header>
      <div className="mx-auto grid max-w-7xl gap-6 p-5 md:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="space-y-2">
          <button
            disabled={saving}
            onClick={() => {
              select('')
              setConfig(initial)
              setGoal('')
            }}
            className="flex w-full items-center justify-center gap-2 rounded-xl border bg-background p-3 text-sm font-medium"
          >
            <Plus size={16} />
            新建会话
          </button>
          <p className="px-2 pt-4 text-xs text-muted-foreground">最近会话</p>
          <div className="flex gap-1 overflow-auto md:block md:max-h-[68vh]">
            {sessions.map((s) => (
              <button
                key={s.id}
                disabled={saving}
                onClick={() => {
                  select(s.id)
                  setError('')
                  setGoal('')
                }}
                className={
                  'block w-full min-w-32 truncate rounded-lg p-3 text-left text-sm ' +
                  (id === s.id
                    ? 'bg-teal-600/15 font-semibold'
                    : 'hover:bg-muted')
                }
              >
                {s.title}
              </button>
            ))}
          </div>
        </aside>
        <section className="min-w-0 space-y-5">
          {(error || loadError) && (
            <p role="alert" className="text-red-600">
              {error || loadError}
            </p>
          )}
          <div className="flex items-center justify-between gap-4">
            <h2 className="truncate text-xl font-semibold">
              {session?.title || '准备一个新任务'}
            </h2>
            {session && (
              <button
                title="删除会话"
                onClick={() =>
                  confirm('删除此会话、记忆及所有任务？') &&
                  act('delete', { id })
                }
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
          {session && (
            <details
              key={id}
              className="rounded-xl border bg-background p-4 text-sm"
            >
              <summary className="cursor-pointer">
                会话记忆 · {session.memory ? '已设置' : '未设置'}
              </summary>
              <form
                className="mt-3 space-y-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act('memory', {
                    id,
                    memory: new FormData(e.currentTarget).get('memory'),
                  })
                }}
              >
                <textarea
                  className={field}
                  name="memory"
                  maxLength={2000}
                  defaultValue={session.memory}
                  placeholder="后续任务共享的偏好或背景，清空后保存即可删除"
                />
                <button className="text-teal-600">保存记忆</button>
              </form>
            </details>
          )}
          <form
            className="space-y-4 rounded-2xl border bg-background p-5 shadow-sm"
            onSubmit={(e) => {
              e.preventDefault()
              void act('start', { sessionId: id || undefined, goal, config })
            }}
          >
            <fieldset
              disabled={saving || (!!id && !session)}
              className="space-y-4"
            >
              <div className="flex flex-wrap gap-3">
                <label className="grow text-sm">
                  角色
                  <input
                    className={field + ' mt-1'}
                    required
                    maxLength={500}
                    value={config.role}
                    onChange={(e) =>
                      setConfig({ ...config, role: e.target.value })
                    }
                  />
                </label>
                <label className="text-sm">
                  技能
                  <select
                    className={field + ' mt-1'}
                    value={config.skill}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        skill: e.target.value as Config['skill'],
                      })
                    }
                  >
                    <option value="report">撰写报告</option>
                    <option value="concise">提炼要点</option>
                    <option value="checklist">执行清单</option>
                    {custom.map((k) => (
                      <option key={k} value={k}>
                        {k.slice(7)}
                      </option>
                    ))}{' '}
                  </select>
                </label>
              </div>
              <textarea
                required
                className={field}
                rows={4}
                maxLength={4000}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="描述目标、约束和期望的交付物…"
              />
              <div className="flex flex-wrap gap-4 text-sm">
                {(
                  [
                    ['team', '团队协作'],
                    ['web', '联网搜索'],
                    ['knowledge', '私有知识库'],
                    ['mcp', 'MCP 工具'],
                    ['browser', 'Browser Use'],
                    ['computer', 'Computer Use'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2">
                    <input
                      className="accent-teal-600"
                      type="checkbox"
                      disabled={
                        key === 'browser' || key === 'computer'
                          ? !local[key]
                          : key === 'mcp' && !mcp
                      }
                      checked={!!config[key]}
                      onChange={(e) =>
                        setConfig({ ...config, [key]: e.target.checked })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {config.team
                  ? '规划 → 执行 → 复核 → 交付，至少调用模型四次。'
                  : '单个执行 Agent。'}{' '}
                {(config.browser || config.computer) &&
                  '请在 Worker 本机终端逐次确认操作。'}
                仅执行阶段可调用勾选的工具。外部工具可能收到任务和会话资料。
              </p>
              <button
                disabled={
                  saving || !!loadError || (!!id && !session) || !goal.trim()
                }
                className="ml-auto flex items-center gap-2 rounded-xl bg-teal-700 px-5 py-3 text-sm font-medium text-white disabled:opacity-50"
              >
                提交后台任务
                <ArrowUp size={16} />
              </button>
            </fieldset>
          </form>
          {session?.jobs.map((job) => (
            <article
              key={job.id}
              className="space-y-4 rounded-2xl border bg-background p-5"
            >
              <div className="flex items-center justify-between text-sm">
                <span className="text-teal-600">
                  {status[job.status]} · {job.config.role}
                </span>
                {job.status !== 'done' && (
                  <button
                    disabled={saving}
                    onClick={() =>
                      act(busy(job.status) ? 'cancel' : 'retry', { id: job.id })
                    }
                  >
                    {busy(job.status) ? '取消' : '从已保存步骤继续'}
                  </button>
                )}
              </div>
              <h3 className="whitespace-pre-wrap break-words font-medium">
                {job.goal}
              </h3>
              {job.steps.map((s, i) => (
                <details
                  key={s.role}
                  open={i === job.steps.length - 1}
                  className="border-t pt-3 text-sm"
                >
                  <summary className="cursor-pointer font-medium">
                    {s.role} {s.tools.join(' · ')}
                  </summary>
                  <p className="mt-3 whitespace-pre-wrap break-words leading-7">
                    {s.output}
                  </p>
                </details>
              ))}
            </article>
          ))}
        </section>
      </div>
    </main>
  )
}
