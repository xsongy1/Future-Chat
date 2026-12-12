'use client'
import { AuthGuard } from '@/features/auth/components/AuthGuard'
import { MainLayout } from '@/components/MainLayout'
import { Sidebar } from '@/components/Sidebar'
import { Header } from '@/components/Header'
import { composerClass } from '@/features/chat/components/ChatInput/composer'
import { fileSchema, type WorkspaceFile } from '@/shared/agents'
import { Menu, FileUp, Download, X } from 'lucide-react'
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
export default function AgentPage() {
  return (
    <AuthGuard redirectTo="/">
      <Workspace />
    </AuthGuard>
  )
}
function Workspace() {
  const [drawer, setDrawer] = useState(false)
  const [files, setFiles] = useState<WorkspaceFile[]>([])
  const [search, setSearch] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  async function attach(selected: File[]) {
    setSaving(true)
    try {
      if (files.length + selected.length > 3)
        throw new Error('最多添加三个文件')
      const next = [...files]
      for (const f of selected) {
        if (f.size > 128000) throw new Error('文件过大，每份最多 32000 字符')
        const parsed = fileSchema.safeParse({
          name: f.name,
          content: new TextDecoder('utf-8', { fatal: true }).decode(
            await f.arrayBuffer()
          ),
        })
        if (!parsed.success)
          throw new Error(
            '请选择文件名以文字或数字开头的 TXT、MD、CSV、JSON，每份最多 32000 字符'
          )
        if (next.some((item) => item.name === f.name))
          throw new Error('请勿重复添加同名文件')
        next.push(parsed.data)
      }
      setFiles(next)
      setError('')
    } catch (e) {
      setError(
        e instanceof TypeError ? '请使用 UTF-8 编码' : (e as Error).message
      )
    } finally {
      setSaving(false)
    }
  }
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
    if (input.current && !input.current.value) input.current.style.height = 'auto'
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
            setFiles([])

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
        setFiles([])
      }
      if (type === 'delete') {
        select('')
        setGoal('')
        setFiles([])
      }
      reload((v) => v + 1)
    } catch {
      setError('请求失败，请刷新确认任务状态')
    } finally {
      setSaving(false)
    }
  }
  return (
    <MainLayout
      sidebar={
        <>
          {drawer && (
            <button
              aria-label="关闭会话列表"
              className="fixed inset-0 z-20 bg-black/20 md:hidden"
              onClick={() => setDrawer(false)}
            />
          )}
          <Sidebar
            className={
              'max-md:absolute max-md:z-30 max-md:shadow-md ' +
              (drawer ? '' : 'max-md:hidden')
            }
          >
            <div className="space-y-2">
              <Link
                href="/chat"
                className="flex items-center gap-2 p-3 text-sm"
              >
                <ArrowLeft size={16} />
                返回聊天
              </Link>
              <button
                disabled={saving}
                onClick={() => {
                  select('')
                  setDrawer(false)
                  setError('')
                  setGoal('')
                  setFiles([])
                }}
                className="flex w-full shrink-0 items-center justify-center gap-2 rounded-xl border bg-background p-3 text-sm font-medium"
              >
                <Plus size={16} />
                新建会话
              </button>
              <p className="hidden px-2 pt-4 text-xs text-muted-foreground md:block">
                最近会话
              </p>
              <div className="space-y-1">
                <input
                  aria-label="搜索会话"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索会话"
                  className="w-full bg-transparent px-3 py-2 text-sm"
                />{' '}
                {sessions
                  .filter((s) =>
                    s.title.toLowerCase().includes(search.toLowerCase())
                  )
                  .map((s) => (
                    <button
                      key={s.id}
                      disabled={saving}
                      onClick={() => {
                        select(s.id)
                        setDrawer(false)
                        setError('')
                        setGoal('')
                        setFiles([])
                      }}
                      className={
                        'block w-full min-w-32 truncate rounded-lg p-3 text-left text-sm ' +
                        (id === s.id
                          ? 'bg-[hsl(var(--sidebar-hover))] font-semibold'
                          : 'hover:bg-muted')
                      }
                    >
                      {s.title}
                    </button>
                  ))}
              </div>
            </div>
          </Sidebar>
        </>
      }
      header={
        <div className="">
          <Header
            leading={
              <div className="flex items-center gap-2 font-medium">
                <button
                  className="md:hidden"
                  aria-label="会话列表"
                  onClick={() => setDrawer(true)}
                >
                  <Menu size={18} />
                </button>
                <span
                  role="status"
                  title={worker?.online ? '已连接' : '服务未连接'}
                  className={
                    'size-2 rounded-full ' +
                    (worker?.online ? 'bg-green-500' : 'bg-amber-500')
                  }
                />
                Agent
              </div>
            }
          />
        </div>
      }
    >
      <section className="flex min-h-0 min-w-0 flex-1 flex-col px-4">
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
          <div className="flex flex-1 items-center justify-center">
            <h1 className="mb-8 text-[32px] font-normal text-[hsl(var(--text-primary))]">
              我能帮你什么？
            </h1>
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
                  const plan =
                    job.progress?.plan ?? job.steps.find((s) => s.plan)?.plan
                  const names = [
                    ...job.steps.flatMap((s) => s.tools),
                    ...(job.progress?.tools ?? []),
                  ]
                  return (
                    <article key={job.id} className="space-y-4">
                      <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-[hsl(var(--message-user-bg))] px-5 py-3 text-[15px]">
                        {job.goal}
                        {job.config?.files?.map((f) => (
                          <span className="mt-2 block text-xs" key={f.name}>
                            {f.name}
                          </span>
                        ))}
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
                      {plan && (
                        <details
                          open={busy(job.status)}
                          className="text-sm text-muted-foreground"
                        >
                          <summary className="cursor-pointer">执行计划</summary>
                          <ol className="mt-2 list-decimal space-y-1 pl-6">
                            {plan.map((item, i) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ol>
                        </details>
                      )}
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
                      {job.steps
                        .flatMap((s) => s.files ?? [])
                        .map((file) => (
                          <details
                            key={file.name}
                            className="rounded-xl border p-3 text-sm"
                          >
                            <summary className="cursor-pointer break-all">
                              {file.name} · {file.content.length} 字符
                            </summary>
                            <pre className="my-3 max-h-56 overflow-auto whitespace-pre-wrap break-all">
                              {file.content}
                            </pre>
                            <button
                              className="flex items-center gap-2"
                              onClick={() => {
                                const url = URL.createObjectURL(
                                  new Blob([file.content], {
                                    type: 'text/plain;charset=utf-8',
                                  })
                                )
                                const a = document.createElement('a')
                                a.href = url
                                a.download = file.name
                                a.click()
                                setTimeout(
                                  () => URL.revokeObjectURL(url),
                                  10000
                                )
                              }}
                            >
                              <Download size={16} />
                              下载文件
                            </button>
                          </details>
                        ))}
                    </article>
                  )
                })}
            </div>
          </div>
        )}
        <div className={'mx-auto w-full max-w-4xl shrink-0 px-6 py-4'}>
          <form
            className={composerClass}
            onSubmit={(e) => {
              e.preventDefault()
              if (canSend)
                void act('start', {
                  sessionId: id || undefined,
                  goal,
                  ...(files.length ? { files } : {}),
                })
            }}
          >
            <textarea
              key={id}
              ref={input}
              aria-label="发送消息"
              maxLength={4000}
              value={goal}
              disabled={saving}
              rows={1}
              onChange={(e) => {
                setGoal(e.target.value)
                e.target.style.height = 'auto'
                e.target.style.height = e.target.scrollHeight + 'px'
              }}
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
              className="mb-2 block max-h-48 min-h-12 w-full resize-none rounded-3xl bg-white px-5 py-3 text-[15px] leading-6 outline-none dark:bg-gray-800"
            />
            <div className="flex items-center justify-between pl-2">
              <input
                ref={picker}
                hidden
                type="file"
                multiple
                accept=".txt,.md,.csv,.json"
                onChange={(e) => {
                  void attach(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                aria-label="上传文件"
                title="上传 TXT、MD、CSV 或 JSON"
                disabled={saving}
                className="rounded-lg p-2 hover:bg-muted"
                onClick={() => picker.current?.click()}
              >
                <FileUp size={16} />
              </button>
              <div className="flex min-w-0 flex-1 flex-wrap">
                {files.map((f) => (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setFiles(files.filter((x) => x !== f))}
                    key={f.name}
                    className="flex min-w-0 items-center rounded-lg bg-muted p-2 text-xs"
                  >
                    <span className="truncate">{f.name}</span>
                    <X size={14} />
                  </button>
                ))}
              </div>
              <button
                aria-label="发送"
                disabled={!canSend}
                className="rounded-full bg-[hsl(var(--button-primary-bg))] p-2 text-white transition hover:bg-[hsl(var(--button-primary-hover))] disabled:opacity-35"
              >
                <ArrowUp size={18} />
              </button>
            </div>
          </form>
          <p className="mt-2 text-center text-xs text-muted-foreground">
            附件会交给模型处理。读取会话文件期间暂停联网。本机操作需确认。
          </p>
        </div>
      </section>
    </MainLayout>
  )
}
