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

另开一个进程，在同一个项目根目录运行 `pnpm agent:worker`。生产环境使用进程管理器托管 worker，需要源码和 tsx、dotenv-cli 等依赖。单独启动 Next.js 时任务会停在排队状态。建议先部署单个 worker，每次取一个任务。数据库保存运行状态和检查点，关闭页面不会停止任务。

## 使用

1. 新建会话并填写任务、角色和技能。默认开启团队协作，至少调用四次模型，单人模式只执行一个角色。执行使用用户自己的密钥，缺失时回退到服务端密钥。部署到多人环境前请结合实际配额限制调用量。
2. 四个角色分别开启独立 Pi 循环，依次完成规划、执行、复核、交付。规划内容交给执行者，复核意见交给交付者。角色顺序固定，只有执行者能访问所选工具。每个角色最多五轮。所有角色默认使用同一模型。
3. 会话记忆由用户主动编辑，可清空。后续任务同时引用本会话最近三个成功任务的目标与最终产物，合计最多 6000 字符。清空记忆不会删除历史任务。切换会话可隔离上下文。界面展示最近 50 个会话，每个会话最多 20 个任务。
4. 每个角色结束后保存一次结果。取消会撤销执行权，worker 每 1.5 秒检查一次。单任务限时 15 分钟。心跳超过两分钟后，下次轮询将任务标记为中断。点击继续会从首个未保存角色重跑，可能重复调用该角色已使用的工具。取消不会撤回已发出的外部请求。
5. 删除会话会删除关联任务，需先取消正在排队或执行的任务。

## 扩展

- 内置报告、要点与清单三种技能。将 `AGENT_SKILLS_DIR` 指向管理员维护的绝对路径。每个子目录放一份 `SKILL.md`，目录名由英文字母、数字、下划线或短横线组成，最长 48 字符。可选 YAML 头会被跳过，正文上限 8000 字符。技能提供提示词，不运行附带脚本。Web 和 worker 必须能读取同一目录。
- 外部工具插件通过 MCP Streamable HTTP 连接。服务端配置 `AGENT_MCP_URL` 和逗号分隔的 `AGENT_MCP_READ_TOOLS`。当前支持单个可信 HTTPS 服务，只加载工具列表首页中明确标记为只读且在白名单内的工具。管理员需核实工具行为，元数据本身不能保证只读。未配置时默认关闭。不支持 OAuth 授权流程。
- 联网、私有知识库及 MCP 默认关闭。勾选外部工具可能将任务、记忆或检索结果交给相应服务，请根据数据权限选择。
- 运行时通过 `server/services/agent/events.ts` 统一生命周期和流式事件。原聊天仍由 SSEWriter 输出原有数据格式。工作空间按角色保存交付物与调用过的工具名称，不保存思考过程。

## 验证

`pnpm exec vitest run` 运行单元测试。使用 `node --env-file=.env --import tsx scripts/verify-agent.ts` 在本机 PostgreSQL 随机临时 schema 内验证迁移、四步协作、用户过滤和中断恢复，测试后清理自身 schema。默认模拟模型响应。附加 `--live` 会向 SiliconFlow 发送合成任务并产生 API 费用。
