// HTTP API 的说明页：列出可用接口、鉴权方式与调用约定，人和 AI 客户端都能从这里开始。
import { ALL_SCOPES, SCOPE_LABELS } from "@geo-platform/shared";
import { authenticate } from "@/lib/server/http";

export async function GET(request: Request) {
  const auth = await authenticate(request);
  if ("response" in auth) return auth.response;

  return Response.json({
    name: "GEO 智能营销中台 API",
    version: "v1",
    authentication: {
      browser: "使用登录会话 Cookie",
      bot: "在受控后台或“AI 接入”页签发令牌后，带上请求头 Authorization: Bearer geobot_…；令牌以签发它的员工身份行动",
    },
    conventions: {
      errors: "出错时返回 { error: { code, message, details? } }，HTTP 状态码由错误码决定",
      idempotency:
        "所有创建类接口都要求一个客户端生成的 UUID 字段 requestId。网络超时后用同一个 requestId 重试是安全的，不会重复创建",
      concurrency: "保存已有稿件时要带上读取时的 baseVersionId 和 baseRevision，过期会被拒绝（409）",
      humanGate: "发布只能由有发帖资格的员工确认；bot 令牌默认没有这个范围，经令牌新建的稿件一律进入“待确认”",
      time: "所有时间字段都是 ISO 8601 的 UTC 时间",
    },
    scopes: Object.fromEntries(ALL_SCOPES.map((scope) => [scope, SCOPE_LABELS[scope]])),
    endpoints: [
      { method: "GET", path: "/api/v1/me", description: "当前身份、权限范围与今日 AI 请求用量（quota）" },
      { method: "GET", path: "/api/v1/catalog", description: "当前生效的产品事实、关键词与企业知识（只读）" },
      { method: "GET", path: "/api/v1/assets", description: "可选素材：素材库预置的与本人上传的图片" },
      {
        method: "GET",
        path: "/api/v1/contents?tab=&display=&source=&q=&limit=&cursor=",
        description: "本人的内容列表与状态卡计数",
      },
      {
        method: "POST",
        path: "/api/v1/contents",
        description: "新建稿件（带 requestId）或保存已有稿件；经 bot 令牌新建的稿件进入“待确认”",
      },
      {
        method: "GET",
        path: "/api/v1/contents/{id}",
        description: "稿件详情：当前版本全文、版本历史、选题来源与创作想法",
      },
      {
        method: "POST",
        path: "/api/v1/generations/topics",
        description: "请求 Hydrogen / AI 推荐选题（支持图文或短视频形态，带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/drafts",
        description: "选定选题并生成英文图文稿或 9:16 短视频分镜稿（可选顺带用授权图合成 MP4，带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/idea-drafts",
        description:
          "按一句创作想法直接生成英文图文稿或 9:16 短视频分镜稿（可选顺带用授权图合成 MP4，带 requestId）；成稿是“待确认”的 AI 稿",
      },
      {
        method: "POST",
        path: "/api/v1/generations/idea-candidates",
        description: "为自己的稿件修改创作想法，只生成供预览的候选，不改动现有稿件（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/{id}/adopt",
        description: "采用一份已生成完成的候选：新建待确认版本接替当前版本，保留已选素材",
      },
      { method: "GET", path: "/api/v1/generations/{id}", description: "生成任务的进度与结果" },
      { method: "POST", path: "/api/v1/generations/{id}/retry", description: "重试失败的生成任务" },
      {
        method: "POST",
        path: "/api/v1/generations/viral-breakdowns",
        description:
          "用 Hydrogen 多模态观看爆款视频/图片并拆解文案结构，结合当前产品事实生成我方改编建议与 3 个原创切入角度（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/viral-comment-insights",
        description:
          "按运营指令让 Hydrogen 阅读爆款帖子的已同步真实评论，结合我方产品事实提炼核心结论、痛点顾虑、购买信号与 3 个评论衍生原创选题（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/content-advices",
        description:
          "用 Hydrogen 结合已选图片/视频、产品事实与目标版位诊断本人当前稿件，给出优化建议与可一键采用的润色文案/分镜（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/content-advices/adopt",
        description: "一键采用当前版本上的 Hydrogen 润色文案与分镜，新建待确认版本接替当前版本",
      },
      {
        method: "POST",
        path: "/api/v1/generations/asset-drafts",
        description:
          "用 Hydrogen 观看本人已选的授权视频或图片素材，自动撰写配套英文文案与 9:16 分镜脚本（支持直接新建稿件或生成现有稿件候选，带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/generations/synthesize-video",
        description:
          "根据稿件分镜脚本与已选授权产品图片一键合成 9:16（1080×1920）H.264 短视频入库并挂载新待确认版本，严格继承最短授权有效期（带 requestId）",
      },
      {
        method: "GET",
        path: "/api/v1/geo/evidence?scope=seo|geo[&id=]",
        description: "监测证据：带 id 返回那一条，不带时返回本人在该页签下的全部证据",
      },
      { method: "POST", path: "/api/v1/geo/seo-baselines", description: "登记一条搜索基线（带 requestId）" },
      {
        method: "POST",
        path: "/api/v1/geo/seo-rechecks",
        description: "搜索证据的同口径复查（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/geo/seo-deferrals",
        description: "搜索数据还没更新：记下原因和下次复查日期，标为待复测",
      },
      {
        method: "POST",
        path: "/api/v1/geo/baselines",
        description: "登记一条联网 AI 回答基线（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/geo/rechecks",
        description: "联网 AI 回答证据的同口径复查（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/geo/notes",
        description: "保存优化建议与实际执行证据（带 requestId）",
      },
      {
        method: "GET",
        path: "/api/v1/geo/citations?scope=&id=",
        description: "把一条监测证据整理成可以在新选题里引用的摘要",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/config",
        description: "App 推广的接入配置：App、活动、落地页与双店地址（登录后可读）",
      },
      {
        method: "PUT",
        path: "/api/v1/promotion/config",
        description: "保存接入配置；还没接入的地址传空字符串（需要管理范围）",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/bindings?contentId=",
        description: "稿件当前生效的 App 推广入口；普通内容返回 null",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/bindings",
        description:
          "设置稿件的发布目的（带 requestId）：entryType 为 none 是普通内容，会停用当前的推广入口；post / shared_home 绑定 App 推广入口",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/funnel?taskId=",
        description:
          "一条 App 推广任务的漏斗：过程数字、两端官方结果和分段验收；普通内容的任务返回 null（需要“确认发布计划”范围）",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/campaign-funnel?taskId=",
        description: "共用主页汇总：同一个活动的共用主页入口和活动级官方结果（需要“确认发布计划”范围）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/reports",
        description:
          "核对 / 导入官方商店数据（带 requestId）：pending 为 true 只记“待回传”，campaign 为 true 记到活动级",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/clicks?taskId=",
        description: "一条入口最近的跳转与到达记录，新的在前",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/campaign-clicks",
        description: "当前活动下全部入口的跳转与到达记录",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/overview?period=recent|day|week|month|year|custom&start=&end=&platform=&contentId=&account=&placement=&trafficType=&publishInstance=&coverageStatus=&mode=",
        description:
          "运营总览：V4.11.6 多周期四区推广效果看板（默认最近 7 个自然日，支持日/周/月/年/自定义区间、环比同比及账号/版位/自然付费/发布实例/覆盖状态筛选）",
      },
      {
        method: "GET",
        path: "/api/v1/tokens",
        description: "自己的 bot 令牌列表（不含明文；只能用登录会话调用）",
      },
      {
        method: "POST",
        path: "/api/v1/publish/confirm",
        description:
          "确认发布某个版本：发布前检查、锁定版本、建立计划与任务（带 requestId；需要“确认发布计划”范围）",
      },
      {
        method: "POST",
        path: "/api/v1/publish/confirm-batch",
        description:
          "多目标批量确认或提交人工审批：同一稿件版本一次锁定多个平台与版位目标，各目标独立审批、独立回执（带 requestId；需要“确认发布计划”范围）",
      },
      {
        method: "GET",
        path: "/api/v1/tasks?tab=&status=&platform=&startDate=&endDate=&limit=&cursor=",
        description:
          "本人的发布任务列表（支持按自定义上海自然日范围、任务状态与发布平台独立筛选，支持未来计划排期）",
      },
      { method: "GET", path: "/api/v1/tasks/{id}", description: "发布任务详情：状态、回执与状态流水" },
      {
        method: "POST",
        path: "/api/v1/tasks/{id}/actions",
        description: "办理发布任务：开始办理、登记回执、对账、取消、恢复、检查是否到期",
      },
      {
        method: "POST",
        path: "/api/v1/tasks/{id}/reschedule",
        description: "改期或切换发布方式：新计划和新任务替代还没开始的旧任务（带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/tasks/{id}/receipt/correction",
        description: "更正成功任务的回执：只改链接或时间，或撤销误记的成功",
      },
      {
        method: "POST",
        path: "/api/v1/tasks/{id}/phone-publish",
        description:
          "通过本机 instaHub 驱动已连接的 USB 手机发送已获人工确认的发布任务（带 requestId；mode=dry_run_stay 推到手机停在确认页，mode=publish 一键直发并按真实 permalink 自动回填回执；需要 publish:confirm 范围）",
      },
      {
        method: "POST",
        path: "/api/v1/tokens",
        description: "为自己的 AI 客户端签发令牌（只能用登录会话调用）",
      },
      { method: "DELETE", path: "/api/v1/tokens/{id}", description: "撤销令牌（只能用登录会话调用）" },
      {
        method: "GET",
        path: "/api/v1/viral/posts?scope=hot|video|all|archived&platform=&type=&hasComments=&q=&limit=&cursor=",
        description:
          "爆款库：采集工具导入的帖子、可查看的图片和视频、高赞与强相关精选评论、我的拆解及各范围计数。全公司共享，人人可看；帖子只作参考，不是可以发布的授权素材",
      },
      {
        method: "GET",
        path: "/api/v1/viral/posts/{id}",
        description:
          "一条爆款帖子的详情：文案、互动数、媒体、手机一键直达原帖采评指引（phoneDirect）、高赞与强相关精选评论（featuredComments / comments）、我的评论洞察（commentInsight）和我的拆解",
      },
      {
        method: "POST",
        path: "/api/v1/viral/posts/{id}/comments/collect",
        description:
          "页面点一下直接通过本机 instaHub 驱动已连接 USB 手机打开该条爆款原帖、自动展开并下滑评论区、执行回传并同步入库（带 requestId；需要 viral:write 范围）",
      },
      {
        method: "POST",
        path: "/api/v1/viral/posts/{id}/comments/sync",
        description:
          "只读同步单条爆款帖子在采集工具（instaHub）导出目录里回传的最新真实评论（带 requestId；需要 viral:write 范围）",
      },
      {
        method: "PUT",
        path: "/api/v1/viral/posts/{id}/breakdown",
        description: "保存我对这条帖子的拆解（每人一份，再保存是覆盖）",
      },
      {
        method: "GET",
        path: "/api/v1/viral/posts/{id}/idea-seed?angleIndex=&insightIdeaIndex=&commentId=&format=",
        description:
          "把一条爆款帖子（含本人/Hydrogen 拆解、指定推荐切入角度、评论区洞察衍生选题或某条真实用户痛点评论）整理成创作想法与推荐形态，可直接交给 generations/idea-drafts；成稿是“待确认”的 AI 稿",
      },
      {
        method: "POST",
        path: "/api/v1/viral/posts/{id}/archive",
        description: "归档或恢复一条帖子（需要管理范围）",
      },
      {
        method: "GET",
        path: "/api/v1/viral/source",
        description: "爆款库读取的数据来源目录（需要管理范围）",
      },
      {
        method: "PUT",
        path: "/api/v1/viral/source",
        description: "保存数据来源目录：instaHub 的 pc 目录的绝对路径（需要管理范围）",
      },
      {
        method: "POST",
        path: "/api/v1/viral/import",
        description: "从数据来源目录导入最新数据（带 requestId；需要管理范围）。只读取已经采集好的文件",
      },
      {
        method: "GET",
        path: "/api/v1/creators?status=&q=&owner=&limit=&cursor=",
        description: "达人库：各状态的达人数，以及我负责的、今天该跟进的",
      },
      {
        method: "POST",
        path: "/api/v1/creators",
        description: "手工登记一位达人（带 requestId）；登记的人就是负责人",
      },
      {
        method: "GET",
        path: "/api/v1/creators/{id}",
        description:
          "达人详情：资料、名下的爆款帖子、建联时间线（联系方式和建联经过只有负责人和管理员看得到）",
      },
      {
        method: "PATCH",
        path: "/api/v1/creators/{id}",
        description: "修改达人资料，只传要改的项（负责人和管理员）",
      },
      { method: "POST", path: "/api/v1/creators/{id}/claim", description: "认领一位还没人负责的达人" },
      {
        method: "POST",
        path: "/api/v1/creators/{id}/events",
        description:
          "登记一条建联记录（带 requestId）：邀约、回复、跟进、拒绝、备注。系统只记录员工实际做过的事，不代发消息",
      },
      {
        method: "GET",
        path: "/api/v1/settings/llm",
        description:
          "模型接入的当前配置：接口地址、模型、超时、推理强度，各项来自页面配置还是环境变量（不含密钥明文；需要管理范围）",
      },
      {
        method: "PUT",
        path: "/api/v1/settings/llm",
        description:
          "保存模型接入配置，只传要改的项；apiKey 省略表示不变，传空字符串表示清除（需要管理范围）",
      },
      {
        method: "POST",
        path: "/api/v1/settings/llm/test",
        description:
          "用提交的配置真的调用一次模型，验证连得上、也能按格式返回；什么都不传就测当前生效的配置。不改动已保存的配置（需要管理范围）",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/platforms",
        description: "推广平台字典（Instagram、TikTok 等），登录后可读",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/platforms",
        description: "新增自定义推广平台（带 requestId；需要管理范围）",
      },
      {
        method: "PATCH",
        path: "/api/v1/promotion/platforms/{id}",
        description: "修改推广平台的显示名称或启用状态（需要管理范围）",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/master-links?contentId=",
        description: "取本人某篇稿件对应的唯一智能主推广链接及全平台专属地址（content:read）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/master-links",
        description:
          "为本人稿件创建或复用唯一主推广链接并派生全平台 ?src= 专属地址（带 requestId 幂等；content:write）",
      },
      {
        method: "PUT",
        path: "/api/v1/promotion/master-links/{id}/targets",
        description: "修改主推广链接的双店目标与归因配置，生成新配置版本（带 requestId；content:write）",
      },
      {
        method: "PUT",
        path: "/api/v1/promotion/master-links/{id}/channel-targets",
        description: "设置或更新某个渠道的 iOS/Android 官方独立活动目标（带 requestId；content:write）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/master-links/{id}/verify",
        description: "登记发前双端试跳核验结果（带 requestId；publish:confirm）",
      },
      {
        method: "GET",
        path: "/api/v1/promotion/mappings?format=json|csv",
        description: "查询或导出推广编号、主链接、配置版本与各平台派生地址映射表（publish:confirm）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/reports/csv-preview",
        description:
          "预览并校验官方商店报表 CSV（按真实业务键识别新增、重复与更正，不落库；publish:confirm）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/reports/csv-import",
        description: "核验并幂等导入官方商店报表 CSV（带 requestId，更正保留旧版历史；publish:confirm）",
      },
      {
        method: "POST",
        path: "/api/v1/promotion/external-metrics",
        description:
          "登记或同步外部只读指标（Meta Ads 币种花费、社媒原生指标、App 内业务成功事件；带 requestId）",
      },
      {
        method: "POST",
        path: "/api/v1/viral/ingest-url",
        description:
          "粘贴单帖链接秒抓无水印原片/图片与真实评论树入库，并自动沉淀作者进达人候选池（带 requestId；viral:write）",
      },
      {
        method: "GET",
        path: "/api/v1/viral/funnel",
        description:
          "渠道与采集词入池转化漏斗统计（低粉爆款入池率、转化钩子命中率与零产出低效词淘汰预警；viral:read）",
      },
      {
        method: "POST",
        path: "/api/v1/creators/{id}/triage",
        description:
          "达人审核台一秒分流（approve 认领并保存破冰草稿 / decline 记录结构化拒因 / defer 待定；带 requestId；viral:write）",
      },
      {
        method: "GET",
        path: "/api/v1/asset-clips?role=&q=&limit=",
        description: "查询单镜头授权切片素材库（content:read）",
      },
      {
        method: "POST",
        path: "/api/v1/asset-clips",
        description: "登记一段 2~8 秒单镜头授权实拍切片（带 requestId；content:write）",
      },
      {
        method: "POST",
        path: "/api/v1/asset-clips/auto-slice",
        description:
          "用本机 FFmpeg 画面切分自动将一段已上传的长实拍视频拆成多条单镜头切片入库（带 requestId；content:write）",
      },
      {
        method: "GET",
        path: "/api/v1/shooting-orders?status=&viralPostId=&limit=&cursor=",
        description: "本人的剪同款拍摄单列表（content:read）",
      },
      {
        method: "POST",
        path: "/api/v1/shooting-orders",
        description:
          "从爆款视频（或空白立项）自动按秒级节奏拆出分镜拍摄单、道具清单与相似切片推荐（带 requestId；content:write）",
      },
      {
        method: "GET",
        path: "/api/v1/shooting-orders/{id}",
        description: "单张拍摄单详情（含原片区间循环信息、各镜头绑定状态与相似切片推荐；content:read）",
      },
      {
        method: "PATCH",
        path: "/api/v1/shooting-orders/{id}/shots/{shotId}",
        description: "修改单个分镜拍法/字幕，或绑定切片库镜头 / 手机扫码上传的实拍素材（content:write）",
      },
      {
        method: "POST",
        path: "/api/v1/shooting-orders/{id}/synthesize",
        description:
          "本机 FFmpeg 零 Token 一键合成双版成片（1:1 原款节奏复刻版 + Remix 混剪变体版），严格继承最短授权有效期（带 requestId；content:write）",
      },
      {
        method: "GET",
        path: "/api/v1/shooting-orders/{id}/jianying-draft",
        description: "导出标准剪映 / CapCut 桌面版草稿 JSON 包（content:read）",
      },
    ],
    // 推广链路上的三个动作由访客触发，不走鉴权，所以单独列出，也不做成 bot 工具。
    publicEndpoints: [
      {
        method: "GET",
        path: "/api/promotion/visit/{code}",
        description: "帖子里的推广入口：记一次入口访问，再转到带推广编号（trk）的落地页。不需要登录",
      },
      {
        method: "POST",
        path: "/api/promotion/arrival",
        description:
          "落地页真实加载后上报到达，请求体 { entryCode, sessionKey }；同一次访问只算一次。不需要登录，允许跨域",
      },
      {
        method: "GET",
        path: "/api/promotion/store/{code}/{ios|android}?a=动作编号",
        description:
          "落地页的下载按钮：记一次商店跳转，再转到已核验的商店地址；同一次点击的重试沿用同一个动作编号。不需要登录",
      },
    ],
    smartLinkEndpoints: [
      {
        method: "GET",
        path: "/r/{slug}?src=渠道&pub=发布实例&test=1",
        description:
          "智能推广短链：识别设备 → 若有渠道级目标则优先跳转，否则跳 iOS/Android 商店；无法识别设备时跳双店选择落地页。不需要登录",
      },
      {
        method: "GET",
        path: "/promo/{trackingId}",
        description: "双店选择落地页：设备无法自动识别时让访客手动选 iOS 或 Android。不需要登录",
      },
      {
        method: "GET",
        path: "/promo/{trackingId}/go?store=ios|android&vid=&src=&pub=",
        description:
          "双店选择页上的用户手动选店跳转：保留原始设备 OS，单独记录实际选择的目标商店。不需要登录",
      },
    ],
    mcp: {
      url: "/api/mcp",
      transport: "Streamable HTTP（无状态，每次请求独立）",
      note: "工具与上面的接口一一对应，适合接入 Grok、Claude 等支持 MCP 的 AI 客户端",
    },
  });
}
