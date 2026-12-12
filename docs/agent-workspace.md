# Agent 工作空间

从聊天侧栏进入 `/agents`。原聊天仍走 `/api/chat`，默认使用 Pi。设置 `CHAT_RUNTIME=legacy` 并重启可回退普通聊天。工作空间始终使用 Pi。

## 部署

使用项目指定的 Node 和 pnpm 版本。应用与 worker 共用 PostgreSQL、工具配置和模型凭据。生产部署前先检查待执行的迁移。

```sh
pnpm install --frozen-lockfile
pnpm exec dotenv -e .env -- prisma generate
pnpm exec dotenv -e .env -- prisma migrate status
pnpm exec dotenv -e .env -- prisma migrate deploy
pnpm dev
```

开发时 `pnpm dev` 同时启动 Next.js 和 Worker，会领取数据库里已有的排队任务。只启动页面可运行 `pnpm dev:web`。生产环境单独运行 `pnpm agent:worker`，使用进程管理器托管 worker，需要源码和 tsx、dotenv-cli 等依赖。Worker 每 5 秒报告一次状态，超过 20 秒无心跳即视为离线。离线时保留既有任务，拒绝新提交和重试。建议先部署单个 worker，每次取一个任务。数据库保存运行状态和检查点，关闭页面不会停止任务。

## 使用

1. 直接输入目标，按 Enter 发送，Shift + Enter 换行。模型自行选择角色、技能和工具，简单问题直接回答，复杂请求可通过 request_review 安排独立复核及修订。执行使用用户自己的密钥，缺失时回退到服务端密钥。部署到多人环境前请结合实际配额限制调用量。
2. 旧版团队任务的四个角色分别开启独立 Pi 循环，依次完成规划、执行、复核、交付。规划内容交给执行者，复核意见交给交付者。角色顺序固定，只有执行者能访问所选工具。工作空间每个角色最多十二轮，普通聊天仍为五轮。所有角色默认使用同一模型。
3. 会话记忆由用户主动编辑，可清空。后续任务同时引用本会话最近三个成功任务的目标与最终产物，合计最多 6000 字符。清空记忆不会删除历史任务。切换会话可隔离上下文。界面展示最近 50 个会话，每个会话最多 20 个任务。
4. 界面通过 SSE 接收当前角色、可见正文片段、工具状态和终端授权提示。网络异常时回退到轮询。每个角色结束后保存一次结果。取消会撤销执行权，worker 每 1.5 秒检查一次。单任务限时 15 分钟。心跳超过两分钟后，下次轮询将任务标记为中断。点击继续会从首个未保存角色重跑，可能重复调用该角色已使用的工具。取消不会撤回已发出的外部请求。
5. 删除会话会删除关联任务，需先取消正在排队或执行的任务。

## 扩展

- 内置报告、要点与清单三种技能。将 `AGENT_SKILLS_DIR` 指向管理员维护的绝对路径。每个子目录放一份 `SKILL.md`，目录名由英文字母、数字、下划线或短横线组成，最长 48 字符。可选 YAML 头会被跳过，正文上限 8000 字符。技能提供提示词，不运行附带脚本。Web 和 worker 必须能读取同一目录。
- 外部工具插件通过 MCP Streamable HTTP 连接。服务端配置 `AGENT_MCP_URL` 和逗号分隔的 `AGENT_MCP_READ_TOOLS`。当前支持单个可信 HTTPS 服务，只加载工具列表首页中明确标记为只读且在白名单内的工具。管理员需核实工具行为，元数据本身不能保证只读。未配置时默认关闭。不支持 OAuth 授权流程。
- 工作空间默认让模型按需使用服务端提供的工具。联网需配置 TAVILY_API_KEY，外部服务会收到模型提交的查询参数。仅在消息中明确要求时检索本人私有资料，调用知识库后本任务关闭外部工具。不要在对话中提供密钥。
- 运行时通过 `server/services/agent/events.ts` 统一生命周期和流式事件。原聊天仍由 SSEWriter 输出原有数据格式。工作空间按角色保存交付物与调用过的工具名称，不保存思考过程。临时进度最多保留最近 12000 个字符，不参与断点恢复。

## 验证

`pnpm exec vitest run` 运行单元测试。使用 `node --env-file=.env --import tsx scripts/verify-agent.ts` 在本机 PostgreSQL 随机临时 schema 内验证迁移、四步协作、用户过滤和中断恢复，测试后清理自身 schema。默认模拟模型响应。附加 `--live` 会向 SiliconFlow 发送合成任务并产生 API 费用。

## 本机 Browser Use / Computer Use

在可信 Windows 个人工作站上用交互式终端运行单个 `pnpm agent:worker`。操作发生在 Worker 所在机器，无法通过服务器直接控制访客电脑。Web 与 Worker 使用相同的本机配置。没有绑定用户时两个开关默认禁用。不要在共享主机启用桌面控制。

```dotenv
AGENT_LOCAL_USER_ID=替换成当前账户的数据库用户ID
AGENT_BROWSER_ORIGINS=https://example.org,https://example.com
AGENT_DSH_NODE=C:/Users/你的用户名/AppData/Local/Future-Chat/dsh-runtime/node_modules/node-win-x64/bin/node.exe
AGENT_DSH_CLI=C:/Users/你的用户名/AppData/Local/Future-Chat/dsh-0.3/node_modules/@deepseek-ai/dsh/lib/bin.js
```

每项能力可独立启用。上述 HTTPS 地址是示例，设置为需要使用的确切来源，不带路径或尾部斜线。重启 Web 和 Worker 后直接描述目标。模型按需连接已配置的服务。普通 HTTP MCP 独立于本机工具。每个任务的执行阶段复用连接，退出即关闭并清理临时目录。重试时重新建立连接，不会恢复先前页面。

- Browser Use 使用项目锁定的 Playwright MCP，在 Windows 上启动隔离的无头 Edge，其他系统使用 Chrome。支持导航、读取结构、点击、表单和按键，未开放任意脚本、文件上传和登录配置复用。来源过滤不能替代操作系统网络隔离。
- Computer Use 复用 DeepSeek Harness 的 cua-mcp profile。仅需浏览器时不必安装 DSH。以下 PowerShell 命令单独安装 DSH，与 Web 项目依赖分离。

```powershell
# DSH 要求 Node ^24.22.3 或 >=26.13.1。Windows x64 可单独安装。
npm install --prefix "$env:LOCALAPPDATA/Future-Chat/dsh-runtime" --ignore-scripts --save-exact node-win-x64@24.22.3
$env:AGENT_DSH_NODE="$env:LOCALAPPDATA/Future-Chat/dsh-runtime/node_modules/node-win-x64/bin/node.exe"
npm install --prefix "$env:LOCALAPPDATA/Future-Chat/dsh-0.3" --ignore-scripts --save-exact @deepseek-ai/dsh@0.3.0-alpha.1
$env:AGENT_DSH_CLI="$env:LOCALAPPDATA/Future-Chat/dsh-0.3/node_modules/@deepseek-ai/dsh/lib/bin.js"
node --import tsx scripts/verify-local-mcp.ts
```

验证脚本列出工具并检查导航拒绝路径，不操作桌面。请将实际绝对路径写入本地环境配置。当前适配文本和可访问性树，图片块不会发送给模型。

除读取 CUA 帮助外，本机每次工具调用都要求在 Worker 终端核对参数并输入 YES，90 秒无响应则拒绝。DSH 还会单独询问是否允许当前任务访问指定应用，不接受永久授权。一次 cua_run_code 可能包含多步操作，批准前需检查整段代码。网页和桌面内容可能经模型服务处理，请避免在敏感页面或包含秘密的窗口使用。取消任务不能撤回已完成的操作。
