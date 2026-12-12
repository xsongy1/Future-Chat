'use client'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { WorkerState } from '@/shared/agents'
import Link from 'next/link'
import { useEffect, useState, useRef } from 'react'
import { ArrowLeft, ArrowUp, Layers, Plus, Trash2 } from 'lucide-react'
import { busy, type Session } from '@/shared/agents'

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
  const [worker, setWorker] = useState<WorkerState | null>(null)
  const [sessions, setSessions] = useState<Pick<Session, 'id' | 'title'>[]>([])
  const [id, select] = useState('')
  const [goal, setGoal] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detail, setDetail] = useState<Session | null>(null)
  const session = detail?.id === id ? detail : null
  useEffect(() => {
    const last = new URLSearchParams(window.location.search).get('session')
    if (last) select(last)
  }, [])
  const [revision, reload] = useState(0)
  const transcript = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    follow.current = true
  }, [id])
  useEffect(() => {
    const pane = transcript.current
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight
  }, [session])
  useEffect(() => {
    if (!saving) input.current?.focus({ preventScroll: true })
  }, [saving, id])
  const [loadError, setLoadError] = useState('')
  const canSend =
    !!goal.trim() &&
    !saving &&
    worker?.online &&
    !loadError &&
    (!id || !!session)

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout>
    let inFlight = false
    let active: string[] = []
    let live: EventSource | undefined
    function subscribe() {
      if (!active.length || document.hidden || signal.aborted) return
      const params = new URLSearchParams({ sessionId: id })
      for (const key of active) params.append('job', key)
      const source = new EventSource('/api/agents/live?' + params)
      live = source
      source.addEventListener('reload', () => {
        source.close()
        reload((v) => v + 1)
      })
      source.onmessage = (message) => {
        if (signal.aborted || live !== source) return
        const updates: Partial<Session['jobs'][number]>[] = JSON.parse(
          message.data
        )
        setDetail((prev) =>
          prev && prev.id === id
            ? {
                ...prev,
                jobs: prev.jobs.map((job) => {
                  const patch = updates.find((u) => u.id === job.id)
                  return patch ? { ...job, ...patch } : job
                }),
              }
            : prev
        )
        active = active.filter(
          (key) =>
            !updates.some((u) => u.id === key && u.status && !busy(u.status))
        )
        if (!active.length) source.close()
      }
      source.onerror = () => {
        source.close()
        if (!signal.aborted && live === source && active.length) {
          live = undefined
          timer = setTimeout(() => void refresh(false), 2000)
        }
      }
    }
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
          setWorker(data.worker)
          setSessions(data.sessions)
          setDetail(current)

          if (id && !current) {
            select('')
            setGoal('')

            return
          }
          const url = new URL(window.location.href)
          if (id) url.searchParams.set('session', id)
          else url.searchParams.delete('session')
          window.history.replaceState(null, '', url)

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
        if (!retry && full && active.length) subscribe()
        else if (!signal.aborted && (retry || active.length))
          timer = setTimeout(() => void refresh(retry), retry ? 10000 : 5000)
      }
    }
    function visible() {
      live?.close()
      live = undefined
      clearTimeout(timer)
      if (!document.hidden) void refresh(true)
    }
    visible()
    const health = setInterval(async () => {
      if (document.hidden) return
      try {
        const res = await fetch('/api/agents?health=1', {
          signal,
          cache: 'no-store',
        })
        if (res.ok) {
          const state = await res.json()
          if (!signal.aborted) setWorker(state)
        } else if (res.status === 401) {
          setDetail(null)
          setSessions([])
          setLoadError('请先登录')
          live?.close()
        } else setWorker(null)
      } catch {
        if (!signal.aborted) setWorker(null)
      }
    }, 10000)
    document.addEventListener('visibilitychange', visible)
    return () => {
      clearInterval(health)
      live?.close()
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
        follow.current = true
        select(result.sessionId)
        setGoal('')
      }
      if (type === 'delete') {
        select('')
        setGoal('')
      }
      reload((v) => v + 1)
    } catch {
      setError('请求失败，请刷新确认任务状态')
    } finally {
      setSaving(false)
    }
  }
  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="flex shrink-0 items-center gap-3 border-b px-4 py-3 md:gap-6">
        <Link href="/chat" className="flex items-center gap-2 text-sm">
          <ArrowLeft size={16} />
          聊天
        </Link>
        <h1 className="flex items-center gap-2 border-l pl-6 font-semibold">
          <Layers size={18} className="text-teal-600" />
          Agent 工作空间
        </h1>
        <span
          role="status"
          className={
            'ml-auto flex items-center gap-2 text-xs ' +
            (worker?.online ? 'text-teal-600' : 'text-amber-600')
          }
        >
          <span className="size-2 rounded-full bg-current" />
          {worker === null
            ? '检查执行服务…'
            : worker.online
              ? '已连接'
              : '服务离线'}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="flex shrink-0 gap-2 border-b bg-muted/30 p-3 md:block md:w-60 md:space-y-2 md:overflow-auto md:border-b-0 md:border-r">
          <button
            disabled={saving}
            onClick={() => {
              select('')
              setError('')
              setGoal('')
            }}
            className="flex shrink-0 items-center justify-center gap-2 rounded-xl border bg-background p-3 text-sm font-medium md:w-full"
          >
            <Plus size={16} />
            新建会话
          </button>
          <p className="hidden px-2 pt-4 text-xs text-muted-foreground md:block">
            最近会话
          </p>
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
        <section className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-3 md:px-8">
          {worker && !worker.online && (
            <div
              role="alert"
              className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
            >
              执行服务离线，已排队任务会保留。请在项目目录运行{' '}
              <code>pnpm agent:worker</code>，或用 <code>pnpm dev</code>{' '}
              重启完整开发环境。
              <button
                onClick={() => reload((v) => v + 1)}
                className="ml-3 underline"
              >
                重新检测
              </button>
            </div>
          )}
          {(error || loadError) && (
            <p role="alert" className="text-red-600">
              {error || loadError}
            </p>
          )}

          {session && (
            <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 border-b pb-3">
              <h2 className="truncate font-medium">{session.title}</h2>
              <button
                className="text-muted-foreground"
                title="删除会话"
                onClick={() =>
                  confirm('删除此会话、记忆和任务？') && act('delete', { id })
                }
              >
                <Trash2 size={16} />
              </button>
            </div>
          )}
          <div className="mx-auto w-full max-w-3xl shrink-0">
            {session && (
              <details key={id} className="py-2 text-xs text-muted-foreground">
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
          </div>
          {!id && (
            <div className="mt-auto pb-7 text-center">
              <Layers className="mx-auto mb-5 text-teal-600" size={30} />
              <h2 className="text-2xl font-semibold tracking-tight md:text-3xl">
                今天想完成什么？
              </h2>
              <p className="mt-3 text-sm text-muted-foreground">
                直接说目标，我会按需查资料、调用工具和复核结果。
              </p>
            </div>
          )}
          {id && (
            <div
              ref={transcript}
              onScroll={(e) => {
                const p = e.currentTarget
                follow.current =
                  p.scrollHeight - p.scrollTop - p.clientHeight < 80
              }}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <div className="mx-auto max-w-3xl space-y-9 py-5">
                {!session && !loadError && (
                  <p className="text-sm text-muted-foreground">正在打开会话…</p>
                )}
                {session?.jobs
                  .slice()
                  .reverse()
                  .map((job) => {
                    const last = job.steps.at(-1)
                    const answer = job.status === 'done' ? last : undefined
                    const process = answer ? job.steps.slice(0, -1) : job.steps
                    const names = [
                      ...job.steps.flatMap((s) => s.tools),
                      ...(job.progress?.tools ?? []),
                    ]
                    return (
                      <article key={job.id} className="space-y-4">
                        <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-muted px-4 py-3 text-[15px]">
                          {job.goal}
                        </p>
                        <div className="flex items-center gap-2 text-sm">
                          <Layers size={16} className="text-teal-600" />
                          <strong>Future</strong>
                          <span
                            role="status"
                            className="truncate text-xs text-muted-foreground"
                          >
                            {job.status === 'running'
                              ? [
                                  job.progress?.role,
                                  job.progress?.activity || '正在处理',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')
                              : job.status === 'queued' && !worker?.online
                                ? '等待服务启动'
                                : job.status === 'done'
                                  ? ''
                                  : status[job.status]}
                          </span>
                          {job.status !== 'done' && (
                            <button
                              className="ml-auto shrink-0 rounded-lg border px-3 py-1 text-xs"
                              disabled={
                                saving || (!busy(job.status) && !worker?.online)
                              }
                              onClick={() =>
                                act(busy(job.status) ? 'cancel' : 'retry', {
                                  id: job.id,
                                })
                              }
                            >
                              {busy(job.status) ? '停止' : '继续执行'}
                            </button>
                          )}
                        </div>
                        {(names.length > 0 || process.length > 0) && (
                          <details className="rounded-xl bg-muted/40 p-3 text-sm text-muted-foreground">
                            <summary className="cursor-pointer">
                              执行记录
                              {names.length
                                ? ' · ' + names.length + ' 次调用'
                                : ''}
                            </summary>
                            <p className="mt-2 break-words">
                              {names.join(' → ')}
                            </p>
                            {process.map((step) => (
                              <div className="mt-3" key={step.role}>
                                <strong>{step.role}</strong>
                                <p className="whitespace-pre-wrap break-words">
                                  {step.output}
                                </p>
                              </div>
                            ))}
                          </details>
                        )}
                        {job.progress?.error && (
                          <p role="alert" className="text-sm text-red-600">
                            {job.progress.error}
                          </p>
                        )}
                        {job.status === 'running' && (
                          <p className="whitespace-pre-wrap break-words text-[15px] leading-7">
                            {job.progress?.preview}
                            <span className="ml-1 inline-block h-4 w-1 animate-pulse bg-teal-600" />
                          </p>
                        )}
                        {answer && (
                          <div className="prose prose-sm max-w-none break-words leading-7 dark:prose-invert [&_pre]:overflow-auto">
                            <Markdown
                              remarkPlugins={[remarkGfm]}
                              skipHtml
                              components={{ img: () => null }}
                            >
                              {answer.output}
                            </Markdown>
                          </div>
                        )}
                      </article>
                    )
                  })}
              </div>
            </div>
          )}
          <div
            className={
              'mx-auto w-full max-w-3xl shrink-0 py-3 ' + (!id ? 'mb-auto' : '')
            }
          >
            <form
              className="rounded-3xl border bg-background p-3 shadow-sm transition focus-within:border-teal-600/60 focus-within:shadow-md"
              onSubmit={(e) => {
                e.preventDefault()
                if (canSend)
                  void act('start', { sessionId: id || undefined, goal })
              }}
            >
              <textarea
                ref={input}
                aria-label="发送消息"
                maxLength={4000}
                value={goal}
                disabled={saving}
                rows={id ? 2 : 3}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault()
                    if (canSend) e.currentTarget.form?.requestSubmit()
                  }
                }}
                placeholder={
                  id
                    ? '继续追问，或交代新的任务…'
                    : '输入问题或描述你想完成的任务…'
                }
                className="block max-h-48 w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-6 outline-none"
              />
              <div className="flex items-center justify-between pl-2">
                <span className="text-xs text-muted-foreground">
                  Enter 发送 · Shift + Enter 换行
                </span>
                <button
                  aria-label="发送"
                  disabled={!canSend}
                  className="rounded-full bg-teal-700 p-2.5 text-white transition hover:bg-teal-800 disabled:opacity-35"
                >
                  <ArrowUp size={18} />
                </button>
              </div>
            </form>
            <p className="mt-2 text-center text-xs text-muted-foreground">
              按需联网，查询私有资料请在消息中说明。本机操作需单独确认。
            </p>
          </div>
        </section>
      </div>
    </main>
  )
}
