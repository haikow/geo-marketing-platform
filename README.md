# GEO 智能营销中台

公司内部使用的 GEO（生成式引擎优化）内容与发布管理系统，AIGUTTA 首发。第一版（P0）打通一条完整链路：

**产品资料 → AI 推荐选题 → AI 成稿 → 员工确认 → 发布计划与任务 → 人工发帖 → 回执登记**

另外两条 P0 链路围绕这条主线：**监测证据**（登记真实的搜索结果和联网 AI 回答 → 同口径复查 → 优化与执行证据 → 带进选题）和 **App 推广**（选择发布目的 → 推广入口 → 落地页到达 → 商店跳转 → 官方下载结果 → 分段验收）。详见下文“监测证据”和“App 推广”。

## 一个核心，多个入口

业务规则只写一份，在 `packages/core`。页面、HTTP API、MCP 和运维命令行都是薄薄一层入口，调用同一套规则，审计记录也都落在同一处。

| 入口       | 给谁用                               | 在哪里                                 |
| ---------- | ------------------------------------ | -------------------------------------- |
| 网页       | 员工日常操作                         | http://localhost:3000                  |
| HTTP API   | 脚本、AI 客户端                      | `/api/v1`（接口说明见 `/api/v1` 本身） |
| MCP        | Grok、Claude 等支持 MCP 的 AI 客户端 | `/api/mcp`                             |
| 运维命令行 | 管理员（P0 不做管理界面）            | `pnpm admin <命令>`                    |

AI 可以替员工做大部分操作，但有一条不让步：**发布必须由有发帖资格的员工确认**。bot 令牌默认没有“确认发布”的权限，经令牌新建的稿件一律进入“待确认”。

## 技术栈

| 层           | 选型                                                                              |
| ------------ | --------------------------------------------------------------------------------- |
| 语言与运行时 | TypeScript 7、Node.js 26、pnpm 12、Turborepo                                      |
| 网页         | Next.js 16（App Router）、React 19、Tailwind CSS 4、shadcn（Base UI）             |
| 服务端       | Next.js Route Handlers、Better Auth（账号与会话）、MCP TypeScript SDK             |
| 数据         | PostgreSQL 19、Drizzle ORM（迁移文件入库）                                        |
| 队列         | pg-boss：数据存在 Postgres 里，由独立的 worker 进程消费                           |
| 模型         | Vercel AI SDK，连接任何 OpenAI 兼容接口（本地 Ollama 或中转服务），可在网页上配置 |
| 质量检查     | Biome（格式与静态检查）、Vitest（对着真实的 PostgreSQL 跑）                       |

## 目录结构

```
apps/
  web/        页面、/api/v1、/api/mcp、登录
  worker/     消费 AI 生成任务的后台进程
packages/
  shared/     契约（zod）、枚举、错误码、权限范围
  config/     环境变量的读取与校验（所有包共用仓库根目录的一份 .env）
  db/         表结构（Drizzle）与迁移文件
  core/       全部业务规则；种子数据和运维命令行也在这里
  jobs/       队列定义
  llm/        模型调用
```

## 快速开始

需要 Node.js 26、pnpm 12 和 Docker（用来跑数据库）；没装 pnpm 的话先 `npm install -g pnpm@12`。AI 功能另外需要一个 OpenAI 兼容的模型接口，默认用本机 Ollama。

```bash
docker compose up -d postgres
cp .env.example .env            # 本地用默认值即可运行；BETTER_AUTH_SECRET 记得换成自己的
pnpm install
pnpm db:migrate
pnpm db:seed
ollama pull qwen3.8:27b-mlx     # 可选：没有模型时人工流程照常可用，AI 生成会记为失败
pnpm dev
```

默认模型 `qwen3.8:27b-mlx` 约 18 GB，对内存要求高，跑得也慢（实测数据见“模型接入”）。机器吃紧的话换成小一些的模型：例如先 `ollama pull qwen3.5:9b`，再用 `admin` 登录，在“AI 接入”页把模型改掉。

打开 http://localhost:3000 ，用种子里的演示账号登录（密码都是 `geo-dev-pass`，仅限本地）：

| 账号    | 身份               | 能做什么                                                                                                     |
| ------- | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `ops_a` | 员工，有发帖资格   | 走通全流程：写稿、AI 成稿、登记监测证据、确认发布（含 App 推广）、办理任务、查看运营总览                     |
| `ops_b` | 员工，无发帖资格   | 写稿、AI 成稿、登记监测证据；不能确认发布，也不能看推广漏斗、登记商店数据和运营总览                          |
| `admin` | 管理员，无发帖资格 | 页面能力与 `ops_b` 相同，另可在“AI 接入”页配置模型；开通账号、停用、限额、App 推广接入配置等管理操作走命令行 |

演示数据是虚构的：品牌 AIGUTTA，产品“AIGUTTA 吊坠”，一个 Instagram 账号 `@aigutta.demo`（接口未接入，只能人工发帖，时区 America/New_York）。上线前整体替换。

三个账号都能使用爆款库和达人库（写拆解、认领达人、登记建联）；保存采集目录、导入和归档只有 `admin` 可以，见“爆款库与达人库”。

AI 生成在首页的“AI 创建”弹窗里完成：可以让 AI 推荐选题、确认后再成稿，也可以写一句创作想法直接成稿。成稿都是“待确认”的 AI 稿，进入编辑页后还能点“修改想法”，预览新草稿后再决定是否采用。

## 常用命令

| 命令                          | 作用                                                 |
| ----------------------------- | ---------------------------------------------------- |
| `pnpm dev`                    | 同时启动网页（3000 端口）和 worker                   |
| `pnpm check`                  | 静态检查 + 类型检查 + 全部测试                       |
| `pnpm lint` / `pnpm lint:fix` | Biome 检查 / 自动修格式和能安全修复的问题            |
| `pnpm test`                   | 全部测试。需要数据库，没有数据库时直接失败，不会跳过 |
| `pnpm build`                  | 生产构建                                             |
| `pnpm db:migrate`             | 把数据库迁移到最新版本，可重复执行                   |
| `pnpm db:generate`            | 改了 `packages/db/src/schema` 之后生成迁移文件       |
| `pnpm db:seed`                | 写入演示数据，可重复执行（已存在的账号会跳过）       |
| `pnpm db:studio`              | 打开 Drizzle Studio 查看数据                         |
| `pnpm admin help`             | 运维命令行                                           |
| `pnpm viral:import`           | 从采集工具（instaHub）导入爆款库，可重复执行         |

## 模型接入

AI 选题与成稿走 OpenAI 兼容接口，本地的 Ollama 和各类中转服务都能接。只有管理员能配置。

| 想做什么                 | 在哪里                                                            |
| ------------------------ | ----------------------------------------------------------------- |
| 看当前用的模型，或换一个 | 用 `admin` 登录，打开 http://localhost:3000/settings 的“模型接入” |
| 用环境变量而不是页面     | 改 `.env` 里的 `LLM_*`（说明见 `.env.example`），重启 `pnpm dev`  |
| 用命令行                 | `pnpm admin llm-get`、`llm-set`、`llm-ping`（见“受控后台”）       |

生效顺序是 **页面保存的值 > 环境变量 > 代码默认值**。worker 每次执行任务时现读配置，保存后对接下来发起的生成立即生效，不用重启。页面上每一项都标着当前来自“页面配置”还是“环境变量默认”。

| 字段           | 本地 Ollama                                  | 中转服务                            |
| -------------- | -------------------------------------------- | ----------------------------------- |
| 接口地址       | `http://127.0.0.1:11434/v1`                  | 服务提供的地址，一般填到 `/v1` 为止 |
| API Key        | 随便填一个，例如 `ollama`                    | 服务提供的密钥                      |
| 模型           | `ollama list` 里的名字，如 `qwen3.8:27b-mlx` | 服务提供的模型名                    |
| 超时时间（秒） | 一次调用最多等多久，10 秒到 30 分钟          | 同左                                |
| 推理强度       | 思考型模型选“关闭”，否则时间都花在思考上     | 不支持推理参数的模型选“不指定”      |

- **先“测试连接”再保存。** 它用表单里的值（没保存也行）真的调用一次模型，验证连得上，也验证模型能按系统要求的 JSON 格式返回。它不改动已保存的配置。
- **密钥加密入库**，页面上只显示末 4 位。输入框留空表示不修改；勾选“清除已保存的密钥”回到环境变量里的密钥。接口、日志、审计里都不会出现密钥。
- **本地大模型慢是正常的。** 默认的 27B 模型在 24 GB 内存的 MacBook 上实测（2026 年 12 月）：

  | 场景                                 | 耗时       |
  | ------------------------------------ | ---------- |
  | “测试连接”，模型已在内存里           | 约 3–23 秒 |
  | “测试连接”，模型没加载               | 约 145 秒  |
  | 推荐选题（约 300 个 token），已加载  | 约 40 秒   |
  | 成稿（约 450 个 token），已加载      | 约 3 分钟  |
  | 隔了一会儿再用的第一次选题（含加载） | 约 4 分钟  |

  Ollama 默认空闲 5 分钟就卸载模型，隔一会儿再用的第一次请求要先花两分钟左右把它加载回来，这两分钟里机器负载很高。默认超时是 10 分钟，留有余量。赶时间可以关掉其他占内存的程序，或者换成小模型、中转的模型。

管理员也可以用登录会话直接调接口：`GET` / `PUT` `/api/v1/settings/llm` 读取和保存，`POST` `/api/v1/settings/llm/test` 测试连接。

## 授权图片

稿件编辑页的“选择或上传授权图片”是同一个弹窗里的两步（交互原型 02.02、03）：“图片来源”选“选用素材库图片”，就从素材库和本人上传过的图里挑；选“上传已获授权的图片”，就上传本地的图（PRD 3.4.3）。

- **登记许可**：上传必须写明许可来源，并在“长期许可”和“许可用到哪一天”里选一项，有效期已经过去的不能传。用途在 P0 固定登记为“社媒图文”。
- **文件检查**：只收 JPG、PNG、WebP，单张不超过 8 MB。看的是文件内容而不只是扩展名，对不上会拒绝。
- **失败不丢内容**：没填有效期或有效期过期时，弹窗换成“图片许可校验失败”，点“修改上传信息”回来接着改，已选的文件和填写的许可来源都在；格式、大小、网络等问题直接在表单里说明。上传过程中已填写的正文和发布设置不受影响。
- **归属**：上传的图只有本人能选、能看，素材库预置的图人人可用。规则在 core（`uploadAsset`），页面和 `POST /api/v1/assets` 只是入口；同一个 `requestId` 重复提交只存一份。
- **发布前再核对**：确认发布和实际执行前都会检查所用图片的许可是否还有效，没有许可、已过期或不适用的会被拦下。

上传的文件存在 `ASSET_DIR`，部署时要注意（见“部署”）。

## 监测证据

导航里的“GEO 监测优化”（http://localhost:3000/geo ）分“搜索”和“联网 AI”两个页签。P0 不做自动抓取：员工把自己**真实做过**的搜索或采样登记进来，系统负责同口径复查、待复测安排和优化执行记录，并能把一条证据作为引用带给 AI 推荐选题。

- **搜索基线**：一个重点查询、一个官网地址和一条真实看到的搜索结果或页面证据。人工观察就选“搜索结果记录”，不能写成站长数据。
- **同口径复查**：沿用基线的查询、地址、来源和类型，只登记新的观察时间和结果。搜索数据还没更新时用“数据未更新 / 待复测”，写明原因和下次复查日期，不要把“没更新”当成“没变化”。
- **联网 AI 回答基线**：一个非品牌问题在一个联网入口（例如某个 AI 的联网搜索）上的一条真实回答。有效回答必须附上原文，并判断是否提及品牌；失败、未触发、未执行分开记录，不猜有没有提及。
- **优化与执行证据**：给一条证据写优化建议；执行之后登记实际做了什么，可以关联自己已发布的稿件。
- **在新选题中引用**：把证据整理成摘要带进首页的“AI 创建”，推荐选题时会参考它。带了证据就必须有人核对过来源，这一条由服务端检查，勾选不能跳过。

每个人只能看到和登记自己的证据。登录的员工默认就能登记；bot 令牌需要 `geo:read` / `geo:write` 范围。

## App 推广

发帖子给 App 引流时，稿件可以带上推广入口。系统按入口统计“入口访问 → 落地页到达 → 商店跳转”，再登记官方后台的下载结果，分段验收。整个过程发布仍然要由有发帖资格的员工确认。

1. **接入配置**：App 名称、活动编号、App Store / Google Play 的活动地址、落地页地址和接入状态，由管理员用命令行维护（`pnpm admin app-promotion-get` / `app-promotion-set`），页面上只读。
2. **选择发布目的**：在稿件编辑页右侧选“普通内容”或“App 推广”。App 推广有两种入口：独立帖子入口（每篇帖子一个推广编号 `TRK-…`）和共用主页入口（用活动编号）。选“普通内容”会立刻停用这篇稿件已有的入口。稿件要先保存；没有配置落地页时不能选 App 推广。
3. **落地页接入**：帖子里的推广链接和落地页上的按钮指向下面三个公开接口，访客不用登录。绑定弹窗里的“查看按钮与联调记录”列着真实的接入地址；接入状态（未接入 / 待核验 / 已核验）由管理员维护，不是“已核验”时确认发布的弹窗会提醒先完成核验，但不会拦住发布。

   | 接口                                                   | 作用                                                                                                                                |
   | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
   | `GET /api/promotion/visit/{入口编号}`                  | 帖子里的推广链接。记一次入口访问，然后 302 转到落地页，地址里带上 `trk=入口编号`                                                    |
   | `POST /api/promotion/arrival`                          | 落地页真实加载后上报到达，请求体 `{ entryCode, sessionKey }`。`sessionKey` 由落地页生成，同一次访问只算一次；允许跨域               |
   | `GET /api/promotion/store/{入口编号}/ios\|android?a=…` | 落地页的下载按钮。记一次商店跳转，然后 302 转到商店地址。每次点击生成一个新的动作编号 `a`，同一次点击的重试沿用同一个编号，只计一次 |

4. **核对官方数据**：在“推广漏斗”页点“核对 / 导入商店数据”，照 App Store Connect / Play Console 的报告填写统计窗口、时区和指标。同一活动、同一平台、同一归属层级和入口、同一统计窗口只保留最新一份有效报告，旧报告停用留档；不同窗口的报告**不会相加**。未核验的报告不能盖掉已有已核验报告覆盖的日期，要更正请重新导入并核验。官方还没回传时选“保留下载归因待验”，指标留空，不要填估计值。
5. **看结果**：发布任务详情里的“查看推广漏斗”看单条入口；共用主页入口可以切到“共用主页汇总”；导航里的“运营总览”按上海自然日看当前活动的整体数字，也可以看平台跳转记录。

只有有发帖资格的员工能看漏斗、登记商店数据和运营总览（接口和 MCP 里对应 `publish:confirm` 范围）。跳转段要同时有落地页到达和商店跳转才算已验收；下载归因要两端的官方报告都已核验。

## 爆款库与达人库

导航里的“爆款库”（http://localhost:3000/viral ）和“达人库”（http://localhost:3000/creators ）把采集工具采到的爆款内容变成能用的参考：看视频、读文案、写拆解，带着参考去创作；帖子的作者自动进达人库，由员工认领后登记建联。

这一版只做两件事：**读取采集工具已经导出、下载好的文件**，和**记录员工实际做过的建联**。系统不去平台上抓取或下载，也不替员工给达人发消息、不自动获取联系方式（PRD GEO-AIG-007）。

### 数据从哪里来

数据来源是采集工具 instaHub。导入读它 `pc` 目录里的这些文件：

| 位置                    | 读到什么                               |
| ----------------------- | -------------------------------------- |
| `out/rank.json`         | 最近一次排榜的结果：名次和互动数       |
| `out/hot_manifest.json` | 最近一次下载的清单：哪些帖子下载了文件 |
| `out/posts.jsonl`       | 导出的帖子资料：作者、文案、发布时间   |
| `media/`                | 下载好的图片和视频                     |

导入只读取这些文件，图片和视频会复制一份到 `ASSET_DIR` 下（`viral/<帖子编号>/…`），之后采集工具那边删了也不影响。导入不改动采集工具的任何文件。

### 怎么导入

两种方式效果相同，都是把上面这些文件全量读一遍：

- 页面：用 `admin` 登录，打开“爆款库”，在页面底部的“数据来源与导入”里填 instaHub 的 `pc` 目录（绝对路径），点“保存目录”，再点“从 instaHub 导入”。
- 命令行：`pnpm admin viral-source-set --dir /路径/instahub/pc` 保存一次目录，之后每次运行 `pnpm viral:import`（临时换目录用 `pnpm viral:import --dir /路径/instahub/pc`）。也可以用环境变量 `INSTAHUB_DIR` 指定目录，页面或命令行保存的值优先于它。

几点约定：

- **可以反复导入。** 同一条帖子、同一位达人不会重复出现，也不会重复复制文件；员工改过的达人资料、写过的拆解和建联记录都保留。
- **名次只认最近的一份榜单。** 排榜结果和下载清单哪个采集得晚就以它为准；上一版榜单上有、这次两份清单里都没有的帖子不再算爆款，帖子和拆解都保留。
- **视频要先在采集工具里下载。** 只排了榜、还没下载的帖子，在爆款库里只能看到文案和互动数。在 instaHub 里对榜单执行下载，再导入一次，视频就会出现。
- **只有文件、没有资料的帖子**（采集工具重置过数据）也会进来，作者显示“未知”，照样能看视频。

### 在爆款库里能做什么

- **看内容**：点开一条帖子，图片和视频直接播放（视频按字节区间读取，可以拖进度条），旁边是文案、采集时间和互动数。
- **写拆解**：从开头钩子、内容结构、文案节奏、画面风格、配乐、可用之处六个方面记下自己的理解。拆解各记各的，只有本人看得到。
- **参考它创作**：把这条帖子的选题角度（和本人写的拆解）带进首页的“AI 创建”。它只是题材，不是素材：不要照搬原文，也不要把这里的图片、视频当成可发布的素材；生成的稿件照常是“待确认”的 AI 稿，要由员工确认后才会发布。
- **归档**：与业务无关的帖子，管理员可以归档。归档后只在“已归档”范围里出现，可以恢复。

### 在达人库里能做什么

爆款帖子的作者自动进达人库，主档全公司共享；联系方式和建联经过只有负责人和管理员看得到。

- **认领**：还没人负责的达人，员工点“认领，由我负责建联”后由自己负责。采集工具里还没有的达人可以手工登记，登记的人就是负责人。
- **登记建联**：邀约、对方的回复、跟进、拒绝和备注都记在这里，可以顺带约一个下次跟进的日期。登记邀约或跟进后，原先约好的日期视为已办，要继续跟就填一个新的日期。对方拒绝后不再登记邀约和跟进。
- **今日待跟进**：名单上方列出我负责的、今天该跟进的达人，点“去登记跟进”直接进到表单。

系统不替员工给达人发消息。联系方式只能填员工实际拿到的，不要填猜测来的。

登录的员工默认就能看爆款库、写拆解、认领达人和登记建联；保存采集目录、导入和归档只有管理员可以。bot 令牌需要 `viral:read` / `viral:write` 范围（见“权限范围”）。

还没有做的：用 AI 自动写拆解、用 AI 起草邀约话术、导入评论、标出“低粉爆款”。

## 接入 AI 客户端

AI 客户端用**令牌**访问，令牌以签发它的那位员工的身份行动：能看什么、能做什么都由这个员工决定，操作记在这名员工名下，审计里会标明“经 bot 操作”。

### 1. 签发令牌

两种方式任选：

- 页面：登录后打开 http://localhost:3000/settings ，在“AI 接入”页的“Bot 令牌”里新建令牌；
- 命令行：`pnpm admin token-create --username ops_a --name grok`。

令牌明文（`geobot_…`）只显示这一次。默认权限是“查看内容、保存草稿、发起 AI 生成”，不含确认发布。

### 2. HTTP API

```bash
curl http://localhost:3000/api/v1 -H "Authorization: Bearer geobot_…"   # 接口说明
curl http://localhost:3000/api/v1/me -H "Authorization: Bearer geobot_…" # 当前身份与今日用量
```

### 3. MCP

- 地址：`http://<主机>:3000/api/mcp`
- 传输：Streamable HTTP，无状态。每个请求独立处理，不需要先握手
- 请求头：`Authorization: Bearer geobot_…`

以 Claude Code 为例：

```bash
claude mcp add --transport http geo http://localhost:3000/api/mcp --header "Authorization: Bearer geobot_…"
```

其他客户端填同样的地址和请求头即可。可用 50 个工具：

| 工具                                                                        | 作用                                                       |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `who_am_i`                                                                  | 当前以谁的身份行动、有哪些权限、今日 AI 请求用量           |
| `get_catalog`                                                               | 当前生效的产品事实、关键词与企业知识（写稿只能依据这里）   |
| `list_contents` / `get_content`                                             | 稿件列表 / 稿件详情                                        |
| `save_draft`                                                                | 新建或保存稿件（经令牌新建的是“待确认”的 AI 稿）           |
| `request_topics` / `accept_topic`                                           | 推荐选题 / 选定选题并成稿                                  |
| `request_idea_draft`                                                        | 按一句创作想法直接成稿                                     |
| `request_idea_candidate` / `adopt_idea_candidate`                           | 修改想法后只生成供预览的候选 / 采用候选为新版本            |
| `get_generation_job` / `retry_generation`                                   | 查询生成进度 / 重试失败的生成                              |
| `list_today_generation_jobs`                                                | 当天还没处理完的生成任务；发起生成之前先查它，免得重复请求 |
| `list_assets`                                                               | 可用于稿件的图片                                           |
| `list_evidence` / `get_evidence`                                            | 监测证据列表 / 详情（搜索证据与联网 AI 回答证据）          |
| `register_seo_baseline` / `recheck_seo` / `defer_seo_recheck`               | 登记搜索基线 / 同口径复查 / 数据未更新时标记待复测         |
| `register_geo_baseline` / `recheck_geo`                                     | 登记联网 AI 回答基线 / 同口径复查                          |
| `save_evidence_note` / `get_evidence_citation`                              | 保存优化建议与执行证据 / 取供选题引用的证据摘要            |
| `get_promotion_config` / `get_promotion_binding`                            | App 推广的接入配置 / 稿件当前的推广入口                    |
| `bind_promotion`                                                            | 设置稿件的发布目的（普通内容或 App 推广入口）              |
| `get_promotion_funnel` / `get_campaign_funnel`                              | 推广漏斗 / 共用主页汇总                                    |
| `save_store_report`                                                         | 核对 / 导入官方商店数据                                    |
| `list_promotion_clicks` / `list_campaign_clicks` / `get_promotion_overview` | 一条入口的跳转记录 / 活动下全部入口的记录 / 运营总览       |
| `confirm_publish`                                                           | 确认发布（需要令牌带“确认发布”范围，且员工有发帖资格）     |
| `list_publish_tasks` / `get_publish_task` / `operate_publish_task`          | 发布任务的列表 / 详情 / 办理                               |
| `reschedule_publish_task` / `correct_publish_receipt`                       | 改期或切换发布方式 / 更正成功任务的回执                    |
| `list_viral_posts` / `get_viral_post`                                       | 爆款帖子列表 / 详情（含下载好的图片和视频地址）            |
| `save_viral_breakdown`                                                      | 保存本人对一条帖子的拆解（各记各的）                       |
| `get_viral_idea_seed`                                                       | 取一条帖子供“按想法成稿”参考的题材摘要                     |
| `archive_viral_post`                                                        | 归档或恢复帖子（需要令牌带 `admin` 范围）                  |
| `import_viral_posts`                                                        | 从采集工具的目录导入爆款库（需要令牌带 `admin` 范围）      |
| `list_creators` / `get_creator`                                             | 达人列表 / 详情                                            |
| `add_creator` / `claim_creator`                                             | 手工登记达人 / 认领达人                                    |
| `update_creator`                                                            | 修改达人资料和建联状态                                     |
| `log_creator_event`                                                         | 登记邀约、回复、跟进、拒绝或备注                           |

推广漏斗、共用主页汇总、商店数据、跳转记录和运营总览都要求令牌带 `publish:confirm` 范围，并且签发令牌的员工本人有发帖资格；访客触发的三个推广动作不需要登录，不做成工具。

爆款库和达人库的工具要求令牌带 `viral:read` / `viral:write` 范围，导入和归档还要 `admin`（见“爆款库与达人库”）。爆款帖子是别人发布的内容，只作选题与仿写的参考，不能当成可发布的素材；达人库只记录员工实际做过的建联，系统不替员工给达人发消息。

直接发请求也可以：

```bash
curl http://localhost:3000/api/mcp \
  -H "Authorization: Bearer geobot_…" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"who_am_i","arguments":{}}}'
```

### 调用约定

- **幂等**：所有创建类请求都带一个客户端生成的 UUID 字段 `requestId`。超时后用同一个 `requestId` 重试是安全的，不会重复创建，也不会重复扣当日额度。
- **并发**：保存已有稿件时带上读取时的 `baseVersionId` 和 `baseRevision`，版本过期返回 409。
- **错误**：返回 `{ error: { code, message, details? } }`；MCP 工具以 `isError` 加同样的错误体返回。
- **时间**：接口里的时间都是 UTC 的 ISO 8601；排期填写的是发布账号所在地（America/New_York）的当地时间。
- **额度**：每人每日 AI 请求有上限（按上海自然日），`who_am_i` 和 `/api/v1/me` 返回已用与剩余；用完后返回 `QUOTA_EXCEEDED`。

### 权限范围

| 范围                         | 含义                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `content:read`               | 查看本人内容                                                                       |
| `content:write`              | 新建和保存草稿                                                                     |
| `generation:request`         | 发起 AI 选题与成稿                                                                 |
| `publish:confirm`            | 确认发布计划（需要员工本人有发帖资格）；查看推广漏斗、登记商店数据和运营总览也要它 |
| `geo:read` / `geo:write`     | 查看本人 / 登记本人的监测证据                                                      |
| `viral:read` / `viral:write` | 查看爆款库与达人库 / 写拆解、认领达人、登记建联                                    |
| `admin`                      | 受控后台管理（含 App 推广接入配置、爆款库的数据来源目录、导入和归档）              |

## 受控后台（命令行）

P0 没有管理界面，开通账号、停用、发帖资格、限额都在命令行办理，全部经 core 执行并留痕。只在服务端或运维机上运行，不要暴露到公网。

```bash
pnpm admin help
pnpm admin user-create --username zhang --name 张三 --posting-eligible
pnpm admin user-list
pnpm admin user-disable --username zhang --reason "已离职"
pnpm admin user-enable --username zhang
pnpm admin user-reset-password --username zhang
pnpm admin user-posting --username zhang --on      # 不带 --on 表示取消发帖资格
pnpm admin token-create --username zhang --name grok [--scopes a,b] [--expires-days 30]
pnpm admin token-list --username zhang
pnpm admin token-revoke --token-id <令牌ID>
pnpm admin limit-get
pnpm admin limit-set --per-owner 20
pnpm admin llm-get                                 # 模型接入的当前配置（不含密钥明文）
pnpm admin llm-set --model qwen3.5:9b              # 只改要改的项：--base-url、--model、--api-key、--timeout-seconds、--reasoning
pnpm admin llm-ping                                # 用当前生效的配置检查模型接口是否可用
pnpm admin viral-source-get                        # 爆款库从哪个目录读取采集工具的导出
pnpm admin viral-source-set --dir /路径/instahub/pc # 保存这个目录，之后用 pnpm viral:import 导入
pnpm admin app-promotion-get                       # App 推广的接入配置
pnpm admin app-promotion-set --app-name "AIGUTTA Pendant App" --campaign-code CAMP-APP-US \
  --ios-store-url "https://apps.apple.com/…" --android-store-url "https://play.google.com/…" \
  --landing-url "https://…/app" --integration-status pending --note "待联调"
pnpm admin shlink-get                              # Shlink 短链服务的当前配置（不含密钥明文）
pnpm admin shlink-set --base-url http://127.0.0.1:8080 --api-key <key>  # 只改要改的项
pnpm admin shlink-ping                             # 用当前生效的配置检查 Shlink 连通
```

命令名后面直接跟参数，不要加 `--`。结果是 JSON；经 pnpm 运行时第一行是 pnpm 回显的命令本身，要拿纯 JSON 给程序读的话加 `--silent`，例如 `pnpm --silent admin user-list`。出错时退出码非零，错误写在标准错误里。密码和令牌明文只在创建时显示这一次。

## 重置开发库

把数据清空、回到刚种子完的状态：

```bash
docker exec geo-platform-pg psql -U geo -d geo_platform -c "drop schema if exists public cascade"
docker exec geo-platform-pg psql -U geo -d geo_platform -c "drop schema if exists drizzle cascade"
docker exec geo-platform-pg psql -U geo -d geo_platform -c "drop schema if exists pgboss cascade"
docker exec geo-platform-pg psql -U geo -d geo_platform -c "create schema public authorization geo"
pnpm db:migrate && pnpm db:seed
```

重置后之前签发的 bot 令牌全部失效。

## 部署

网页和 worker 是两个进程，共用一个 PostgreSQL。

```bash
pnpm db:migrate          # 先迁移数据库
pnpm build
# standalone 产物不包含静态文件，拷进去（这两行可以重复执行）
cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/
cp -r apps/web/public apps/web/.next/standalone/apps/web/
PORT=3000 node apps/web/.next/standalone/apps/web/server.js   # 网页
pnpm --filter @geo-platform/worker start                      # worker，在仓库目录里运行
```

环境变量见 `.env.example`，部署时至少要改这几项：

- `DATABASE_URL`：正式数据库。
- `BETTER_AUTH_SECRET`：随机密钥，`openssl rand -base64 32`。页面上保存的模型密钥用它加密，之后更换它，已保存的密钥就解不开，需要在“AI 接入”页重新填写。
- `BETTER_AUTH_URL`：员工实际访问的地址。决定会话 Cookie 的属性，必须与浏览器地址栏一致。
- `TRUSTED_PROXIES`：应用前面有 nginx 等反向代理时保持默认值，并让代理透传 `X-Forwarded-For`；应用直接暴露公网时设为空。登录限频按客户端 IP 计算，取决于是否信任代理传来的地址。
- `LLM_BASE_URL` / `LLM_MODEL` 等：换成正式环境的模型接口。也可以部署后用 `admin` 在“AI 接入”页配置，页面保存的值优先于环境变量。
- 反向代理的读超时：本地大模型一次调用可能要好几分钟。“测试连接”要等模型返回才响应，代理的超时时间要大于模型的超时时间（默认 10 分钟），否则页面会先收到 504。生成本身是后台执行的，不受影响。
- 反向代理的请求体上限：上传图片时文件转成 base64 放在请求体里，最大约 11 MB（8 MB 的图）。nginx 的 `client_max_body_size` 要大于它，否则大图会传不上去。
- `ASSET_DIR`：文件的存放目录，默认是工作目录下的 `.data/assets`。员工上传的授权图片和爆款库导入的图片、视频都放在这里，正式环境要指向持久化的目录，否则重新部署后这些文件会丢（爆款库的文件在采集工具目录还在时可以重新导入）。上传的图通过 `/files/assets/…` 读取，只有上传者本人能看自己传的图；爆款库的文件通过 `/files/viral/…` 读取，登录的员工都能看。
- `INSTAHUB_DIR`：可选。爆款库从哪个目录读取采集工具（instaHub）的导出；管理员在“爆款库”页面保存的目录优先于它。

## 测试

```bash
pnpm test
```

集成测试会连上 `DATABASE_URL`，在目标库旁边自动建一个 `geo_platform_test` 库，跑真实迁移，每个用例前清空全部表。状态机、权限和幂等只有对着真实数据库才算验证过，所以没有数据库时测试会直接失败，也没有跳过开关。

`apps/web` 里另有不连数据库的测试：MCP 工具用假的 core 走真正的 MCP 协议；弹窗里“停在哪一步、什么时候提示”这类判断抽成了不依赖页面的模块（如 `generation-flow.ts`、`asset-upload-flow.ts`），直接测。

CI（`.github/workflows/ci.yml`）在 GitHub Actions 里起一个 PostgreSQL 容器，依次跑静态检查、类型检查、测试、迁移、种子和构建。

## 已知限制与下一步

- **素材**：只支持图片（JPG、PNG、WebP，单张不超过 8 MB）。视频上传、自动匹配和 AI 生图按 PRD 属于 P1。上传的文件存在本机目录（`ASSET_DIR`），多实例部署前要换成对象存储（core 只认 `AssetStore` 这一个小接口）。
- **Instagram 接口发帖**：没有接入 Meta 的接口。演示账号的接口状态是“待接入”，选择自动发帖会被拒绝；目前只支持人工发帖，由员工发完后登记原帖链接。
- **平台图片规格校验**：发布前检查会核对素材授权和有效期，但不检查平台对图片尺寸与格式的最新要求。
- **监测证据**：P0 全部由员工手工登记真实证据，没有自动抓取搜索结果或联网 AI 回答。
- **爆款库与达人库**：只读取采集工具（instaHub）已经导出、下载好的文件，不做全网抓取，也不使用采集工具的发帖功能；排了榜但没下载的帖子看不到视频。达人库不自动获取联系方式、不替员工发消息；AI 拆解、AI 邀约话术、评论导入和“低粉爆款”标记还没有做。
- **App 推广**：商店数据靠员工从官方后台导出后登记，没有对接 App Store Connect / Play Console；接入状态由管理员维护，系统不自动核验。运营总览里的经营管理部分（P1/P2）是占位。
- **登录限频**：计数存在进程内存里，多实例部署时各算各的；多实例前需要换成共享存储。
- **管理功能**：只有命令行，没有界面。
- **模型**：默认的 27B 本地模型跑得慢（实测数据见“模型接入”），且不一定完全遵守提示词里的约束；正式使用可以在“AI 接入”页换成更强的模型或中转服务。

给 AI 助手的仓库约定见 [AGENTS.md](AGENTS.md)。
