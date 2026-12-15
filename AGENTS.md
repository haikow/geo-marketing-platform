# AGENTS.md

给在这个仓库里工作的 AI 助手。先读 [README.md](README.md) 了解系统是什么、怎么跑起来；`apps/web/AGENTS.md` 是 Next.js 自动生成的，写网页代码前照它的要求先看 `apps/web/node_modules/next/dist/docs/`。

## 不能破坏的规则

这几条是产品红线，改动前先确认自己不是在绕开它们：

- **业务规则只写在 `packages/core`。** 页面、`/api/v1`、`/api/mcp`、运维命令行都只是入口：做鉴权、解析参数、呈现结果，然后调用 core。不要在入口里另写一套判断，也不要在入口里直接查表。
- **发布必须由有发帖资格的员工确认**（PRD 2.1）。bot 令牌默认不含 `publish:confirm`；经令牌新建的稿件一律是“待确认”的 AI 稿。不要给 bot 默认加上 `publish:confirm` 或 `admin`。
- **所有创建类操作都带 `requestId`（UUID）做幂等。** 新增创建类接口时照做：重复提交返回同一条记录，不重复扣额度。
- **只能操作自己的记录。** 不属于本人的记录统一报 `NOT_FOUND`，不泄露它是否存在（见 `assertOwned`）。
- **发布前检查在服务端做，不能靠勾选豁免**（PRD：“确认前检查权限、事实、必要内容、素材许可/规格、时间、平台能力与风险清单”）。不要为了让流程跑通而放宽检查。
- **业务错误用 `DomainError(code, message, details?)`，判断用 `isDomainError`**，不要用 `instanceof`（打包后类可能有两份）。错误码在 `packages/shared/src/errors.ts`，新增错误码要同时补上 HTTP 状态码映射。
- **爆款库、达人库与真机插件（instaHub）坚守人工确认与合规边界：**
  - 中台自身不写外部平台 HTTP 爬虫，不自动获取联系方式，也不替员工给达人发消息（PRD GEO-AIG-007）；达人库只记录员工实际做过的建联。
  - 爆款库默认读取 `instaHub` 导出的数据；当运营在页面对单条帖子点“手机采集评论”时，可调用已配置的本机 `instaHub` 驱动 USB 手机打开该帖评论区采集并回传。爆款帖子只能当参考，不能当成可发布的素材，“参考它创作”出来的稿件照常是待确认的 AI 稿。
  - 真机发帖（`instaHub post`）**只能在有发帖资格的员工（`publish:confirm`）确认发布计划、通过服务端发前检查并生成锁定发布任务（且目标审批通过）之后**由任务页触发（支持 `--stay` 推到手机停在发布确认页，或 `--publish` 一键直发并按真实 `permalink` 回填回执）；严禁未经人工确认静默自动发布 AI 稿。
- **智能推广短链统一自研，官方归因严格按真实粒度展示（PRD 3.5.5 / 4.5.4）。** P0 不接第三方短链服务；同一 App、活动与内容唯一复用一条主链接并派生各平台 `?src=` 地址，不提供无尾缀裸链正式复制入口；商店目标必须校验 HTTPS 白名单防开放重定向，采集记账异常绝不阻断合法商店下载；官方下载、App 整体事件与多币种广告花费不得按点击比例分摊到子渠道，也绝不跨币种混加或把待回传补零。

## 依赖方向

`apps/*` → `@geo-platform/core` → `@geo-platform/db` / `@geo-platform/shared`。`shared` 放契约（zod schema）、枚举和错误码，不依赖别的包。core 不认识 Next.js，也不依赖具体的队列产品（只认 `Queue` 这个小接口）。

## 数据库

- 表结构在 `packages/db/src/schema`。改完结构执行 `pnpm db:generate` 生成迁移文件，迁移文件要和代码一起提交。
- 已经应用过的迁移不要改，要改就新增一个。
- `pnpm db:migrate` 可重复执行。应用代码里不要导入 `packages/db/src/migrations.ts`（它要读磁盘上的迁移目录），只有脚本和测试用。

## 测试

- 集成测试需要数据库：先 `docker compose up -d postgres`。没有数据库时测试直接失败，这是有意的，不要加跳过逻辑。
- 测试会连 `DATABASE_URL`，在目标库旁边自动建一个 `<库名>_test` 的库，每个用例前清空全部表。所有测试文件共用这一个库，所以文件之间是串行的；不要改成并行。
- 模型用假的（`packages/llm` 的 `FakeLlmGateway`），队列用数组记录（`createTestCore`）。测试不连真实模型。
- 新增或修改业务规则时补一个会失败的测试：先确认测试在旧代码上失败，再让它通过。
- `apps/web` 里只放不连数据库的入口测试（目前是 MCP 工具：用假的 core 走真正的 MCP 协议）。需要数据库的规则测试写在 `packages/core`。
- MCP 工具的入参直接用 `packages/shared` 的契约。契约带字段之间的约束（`superRefine`）时整份传给 `registerTool`，不要只取 `.shape`——拆成字段后这些约束就到不了入口，模型只能等到 core 才知道哪里填错。
- 交付前跑 `pnpm check`（静态检查 + 类型检查 + 测试）和 `pnpm build`。

## 代码风格

- Biome 负责格式和静态检查，行宽 110。`pnpm lint` 保持零错误、零告警；`pnpm lint:fix` 会自动修格式和能安全修复的检查项。README 这类 Markdown 也在它的范围内（表格会对齐），改完文档跑一次 `pnpm lint:fix`。
- 注释写中文，写“为什么这样做”而不是复述代码；对应 PRD 条款的地方标出来，如 `（PRD 5.1）`。
- 面向员工的文案用直白的中文，说清楚发生了什么、接下来该做什么，不要堆内部术语。稿件正文是英文。
- 不留没用的导出、文件和依赖。加依赖前先确认标准库或已有的包做不到。
- 时间：业务上按“上海自然日”算每日额度（`businessDayWindow`），发布排期按“账号所在地时间”算（`America/New_York`，`resolveZonedTime`）。夏令时切换造成的重复时刻要让用户选，不要默默替他决定。

## 模型接入

管理员可以在网页“AI 接入”页接入任何 OpenAI 兼容接口（本地 Ollama 或中转服务），规则在 `packages/core/src/llm-settings.ts`：

- **生效顺序：页面保存的值 > 环境变量 > 代码默认值。** worker 每次执行任务时现读配置，所以改完立即生效。不要在模块加载时把模型配置缓存起来，也不要在入口里另写一套。
- **API Key 只进不出。** 入库前用 `secrets.ts` 加密（密钥由 `BETTER_AUTH_SECRET` 派生，换了它，已保存的密钥就解不开，页面会提示重新填写）。接口、日志、审计里都不出现明文和密文，页面只显示末 4 位。
- **模型的超时时间带动三处**：worker 判定任务“失联”的门槛（超时 + 60 秒）、页面轮询时长、队列任务的租期（要大于超时上限）。改超时范围时三处一起看。队列策略在 `packages/jobs` 的 `ensureGenerationQueue`：`createQueue` 不会更新已存在的队列，所以后面还调了 `updateQueue` 并回读确认。
- **“测试连接”要真的调用一次模型**并校验它能按 JSON Schema 返回，因为选题与成稿都依赖这一点；它用页面上还没保存的值，且不改动已保存的配置。
- **请求里只发 OpenAI 兼容接口都认识的参数。** 推理强度的“不指定”表示不带 `reasoning_effort`：有的接口对不支持推理的模型会直接拒绝这个参数。新加参数前先想一下中转服务认不认。

## Next.js 16 的几个坑

这些都是实际踩过的，写代码前对一下：

- 新增路由后要重新生成类型：`pnpm typecheck` 已经包含 `next typegen`。页面 props 用全局类型 `PageProps<'/x'>`、`LayoutProps<'/'>`。
- shadcn（Base UI 版）的 `Button` 没有 `asChild`。渲染成链接要写 `<Button render={<Link href="…" />} nativeButton={false}>`。
- `DropdownMenuLabel` 必须放在 `DropdownMenuGroup` 里，否则打开菜单时会崩溃。
- `Toaster` 要放在 `<body>` 里面，否则通知不显示、还会有水合告警。
- 路由处理器用 `apiRoute` 包装，顺序固定：鉴权 → 同源校验 → 业务函数。带 Cookie 的写请求靠它防跨站伪造，不要绕开。
- 浏览器拿到的 JSON 里日期是字符串。客户端组件的类型用 `Jsonified<T>`，不要对它调用 `Date` 的方法。
- 入口处的跳转写在 `src/proxy.ts`，不是 `middleware.ts`。规则本身在 `packages/shared/src/entry.ts`（`entryRedirect`）并有测试，`proxy.ts` 只是薄壳。
- **入口层只知道会话 Cookie 在不在，不知道它是否有效。** 所以 `/login` 永远不在入口层跳转：按“有 Cookie 就算已登录”把访客弹回首页，首页校验失败又会弹回来，浏览器直接报错。已登录者由登录页自己校验后跳走。
- **改了 `packages/*` 的代码后，正在运行的 `next dev` 可能还在用旧代码。** 做运行时验证之前先重启 `pnpm dev`，否则会验证到旧逻辑（worker 是 `tsx watch`，会自己重启；网页不一定）。
- 用命令行验证登录相关页面时，除了不带 Cookie 和带有效 Cookie，再试一次**带着失效的 Cookie**（重置过数据库后，用户浏览器里留下来的就是这种）。这个状态暴露过上面那个死循环。
- **保存后既要换地址又要刷新页面时，只调跳转，不要连着调刷新。** `router.push` / `router.replace` 后面紧跟 `router.refresh()`，两个请求会抢着提交，地址会退回原来那个。换成新地址的跳转本身就会让服务端重新读一遍；地址不变时才调 `router.refresh()`。
- **重启 `next dev` 后，开着的页面大约每秒自己刷新一次**，是开发服务器的磁盘缓存坏了：热更新通道在每次请求后都让页面重启（连 `ws://…/_next/hmr` 能看到一条接一条的 `restart`），和业务代码无关。停掉服务，删掉 `apps/web/.next/dev`，再启动。

## 本地环境

- 环境变量在仓库根目录的 `.env`（不入库，模板是 `.env.example`），所有包共用这一份。
- **turbo 任务不继承 shell 的环境变量**（turbo 2 默认严格模式，本地靠 config 读 `.env` 兜底，CI 里没有 `.env`）。CI 或脚本要传给 `pnpm test` / `pnpm build` 的变量，先加进 `turbo.json` 的 `globalEnv`（现在是 `DATABASE_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`、`TRUSTED_ORIGINS`，和 CI 工作流里注入的保持一致）。
- **测试依赖的外部程序要在 CI 工作流里装好。** 现在有两个：PostgreSQL（服务容器）和 FFmpeg（用 `apt-get` 装，短视频合成与剪同款的测试要真实产出视频）。新增这类依赖时同步改 `.github/workflows/ci.yml`，不要改成“没装就跳过”。本地 `pnpm check` 可能全是 turbo 缓存命中，看不出 CI 缺东西。
- 端口：PostgreSQL `5433`（避开本机已有的 5432）、网页 `3000`、Ollama `11434`。
- 默认模型是本机 Ollama 的 `qwen3.8:27b-mlx`（约 18 GB），很吃内存、跑得慢，所以默认超时是 10 分钟。实测数据见 README 的“模型接入”。
- **量模型耗时或验证生成时不要改 `packages/*`。** worker 是 `tsx watch`，文件一变就重启，进行中的任务会被打断，要等失联门槛过了才恢复。
- `pnpm dev` 同时启动网页和 worker。AI 生成由 worker 执行，只起网页时任务会一直排队（一分钟后由 worker 的兜底扫描处理，没有 worker 就永远不动）。
- 运维命令：`pnpm admin <命令> [参数]`，命令名后面直接跟参数，不要加 `--`（pnpm 12 会把它原样传给脚本）。输出 JSON。清空开发库的步骤见 README。

## 不要做的事

- 不要提交 `.env`、令牌明文、真实素材或真实的产品资料。
- 不要在没有被要求时执行 `git commit` 或 `git push`。
- 不要为了让测试通过而删断言、加跳过，或把检查改成恒真。
- 不要新建说明、计划、总结类的文档，除非被明确要求；需要持久化的约定写进本文件或 README。
