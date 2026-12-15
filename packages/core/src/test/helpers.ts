// 集成测试的公共工具：建号、发布任务夹具、记录入队的假队列、固定输出的假模型。
import { randomUUID } from "node:crypto";
import {
  assetTable,
  brandTable,
  channelAccountTable,
  confirmationTable,
  contentAssetTable,
  contentTable,
  contentVersionTable,
  type Db,
  type EmployeeRole,
  productTable,
  publishPlanTable,
  publishTaskTable,
} from "@geo-platform/db";
import { FakeLlmGateway, type LlmGateway } from "@geo-platform/llm";
import {
  DomainError,
  type PublishMode,
  type SourceType,
  type TaskEvent,
  type TaskEvidence,
  type VersionStatus,
} from "@geo-platform/shared";
import { sql } from "drizzle-orm";
import { type Actor, sessionActor } from "../actor.ts";
import { refreshContentDisplay } from "../content/display.ts";
import {
  type AssetStore,
  type Core,
  createCore,
  type DualVideoSynthesizer,
  type EmployeeView,
  type PhonePublisher,
  type Queue,
  type VideoSynthesizer,
  type ViralPhoneCollector,
  type ViralUrlIngestor,
} from "../index.ts";
import { seedCatalog } from "../scripts/seed-data.ts";
import { applyTaskEvent } from "../tasks.ts";

export async function truncateAllTables(db: Db): Promise<void> {
  const tables = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = tables.rows.map((row) => (row as { tablename: string }).tablename);
  if (names.length === 0) return;
  await db.execute(
    sql.raw(`truncate table ${names.map((name) => `"${name}"`).join(", ")} restart identity cascade`),
  );
}

export const TEST_PASSWORD = "password-123";

/** 固定输出的假模型：按提示内容区分选题与成稿。 */
export const TOPIC_OUTPUT = {
  candidates: [
    {
      topic: "Three ways to wear the AIGUTTA Pendant",
      reason: "Builds on the wearing-style fact.",
      keywords: ["wearable pendant"],
    },
    {
      topic: "Packing light: one pendant for the whole trip",
      reason: "Builds on the traveler keyword.",
      keywords: ["gift for travelers"],
    },
    {
      topic: "Phone-friendly by design",
      reason: "Builds on the compatibility fact.",
      keywords: ["hands-free wearable"],
    },
  ],
};

export const DRAFT_OUTPUT = {
  title: "One pendant, every day",
  body: "Meet the AIGUTTA Pendant. A demo caption body for tests.",
  hashtags: ["#AIGUTTA", "#WearablePendant"],
  factRefs: [{ fact: "Wearing style: lightweight pendant for everyday wear", usedAs: "opening line" }],
  toVerify: ["Confirm the compatibility claim before publishing"],
};

export const VIDEO_DRAFT_OUTPUT = {
  ...DRAFT_OUTPUT,
  videoScript: {
    hookLine: "Hands-free capture in 3 seconds",
    bgmStyle: "轻快现代电子节拍",
    ctaLine: "Tap link to get the official app",
    scenes: [
      {
        index: 1,
        durationSec: 3,
        shotDescription: "产品近景特写开场",
        overlayText: "Hands-free capture, anywhere",
        voiceover: "Meet the lightweight AIGUTTA Pendant.",
      },
      {
        index: 2,
        durationSec: 4,
        shotDescription: "旅行与通勤佩戴场景",
        overlayText: "Works with mainstream smartphones",
        voiceover: "Built for everyday moments on the move.",
      },
    ],
  },
};

export const VIRAL_BREAKDOWN_OUTPUT = {
  hook: "前 3 秒直接抛出双手被占满的旅行痛点画面",
  structure: "痛点反差 → 随身佩戴解法 → 结尾引导主页链接",
  rhythm: "每 2.5 秒一次切镜，短句高信息密度",
  visual: "自然光第一视角 + 居中高对比英文大字",
  bgm: "中快节奏轻电子鼓点",
  note: "第一视角场景切入比纯棚拍参数更有代入感",
  suggestion:
    "结合我方 AIGUTTA 吊坠轻量日常佩戴与主流手机兼容事实，拍通勤解放双手场景，不编造未核实续航参数。",
  suggestedAngles: [
    "美国旅行通勤第一视角：单手拖行李时轻触吊坠记录灵感",
    "3 种日常穿搭下的无感轻便智能吊坠佩戴方式",
    "开箱到连手机只需一步：极简随身智能配饰",
  ],
};

export const VIRAL_COMMENT_INSIGHT_OUTPUT = {
  answer:
    "评论区观众最核心关注的是真实通勤环境下的免手持收音/转写可靠度与日常佩戴隐蔽轻便性，同时有明显的价格与 iOS/Android 手机配套兼容追问。",
  painPoints: [
    "用户担心穿戴设备外观突兀或频繁掏手机操作来不及记录突发灵感",
    "观众更看重实际连接主流手机的顺畅度，而非花哨噱头",
  ],
  buyingSignals: ["高频询问售价区间与官方购买渠道链接", "追问 iPhone 与 Android 手机兼容情况"],
  contentIdeas: [
    "正面回应评论区兼容顾虑：实拍 AIGUTTA 吊坠轻量日常佩戴并与主流智能手机协同",
    "通勤双手占满场景：不用掏手机即可随身佩戴的极简智能吊坠穿搭",
  ],
};

export const CONTENT_ADVICE_OUTPUT = {
  overallSummary: "整体事实合规，但首行钩子偏平铺直叙，建议强化通勤/旅行场景代入并补上点击链接引导。",
  strengths: ["严格基于生效产品事实，没有越界承诺"],
  improvements: ["首句直接切入 hands-free 使用痛点", "结尾增加引导点击短链或 Story 贴纸的 CTA"],
  complianceChecks: ["已核对兼容主流手机描述，未发现违规绝对化用语"],
  rewrittenTitle: "Hands-Free Everyday: Meet AIGUTTA Pendant",
  rewrittenBody:
    "Tired of juggling your phone on the move? Meet the lightweight AIGUTTA Pendant—designed for everyday wear and compatible with mainstream smartphones. Tap the link to explore.",
  suggestedHashtags: ["#AIGUTTA", "#WearablePendant", "#HandsFreeLife"],
  suggestedVideoScript: VIDEO_DRAFT_OUTPUT.videoScript,
};

export function scriptedGateway(): FakeLlmGateway {
  return new FakeLlmGateway((prompt) => {
    if (prompt.includes("Analyze the viewer comments for this viral post")) {
      return VIRAL_COMMENT_INSIGHT_OUTPUT;
    }
    if (prompt.includes("Deconstruct this viral post")) return VIRAL_BREAKDOWN_OUTPUT;
    if (prompt.includes("Diagnose this draft")) return CONTENT_ADVICE_OUTPUT;
    if (prompt.includes("Write the caption.")) {
      return prompt.includes("Vertical short video") || prompt.includes("reels") || prompt.includes("story")
        ? VIDEO_DRAFT_OUTPUT
        : DRAFT_OUTPUT;
    }
    return TOPIC_OUTPUT;
  });
}

export interface EnqueuedJob {
  name: string;
  payload: unknown;
}

/** 不连真实队列和模型：入队的任务留在数组里，由测试决定何时执行。 */
export function createTestCore(
  llm: LlmGateway = scriptedGateway(),
  overrides: {
    assetStore?: AssetStore | null;
    videoSynthesizer?: VideoSynthesizer | null;
    dualVideoSynthesizer?: DualVideoSynthesizer | null;
    viralPhoneCollector?: ViralPhoneCollector | null;
    viralUrlIngestor?: ViralUrlIngestor | null;
    phonePublisher?: PhonePublisher | null;
  } = {},
): { core: Core; enqueued: EnqueuedJob[] } {
  const enqueued: EnqueuedJob[] = [];
  const queue: Queue = {
    enqueue: async (name, payload) => {
      enqueued.push({ name, payload });
    },
  };
  return {
    core: createCore({ llm, queue, ...overrides }),
    enqueued,
  };
}

export async function seedCatalogForTest(): Promise<void> {
  await seedCatalog();
}

export async function createEmployee(
  core: Core,
  overrides: Partial<{
    username: string;
    name: string;
    password: string;
    postingEligible: boolean;
    role: EmployeeRole;
  }> = {},
): Promise<EmployeeView> {
  const username = overrides.username ?? `user_${randomUUID().slice(0, 8)}`;
  return core.identity.createEmployee({
    name: username,
    password: TEST_PASSWORD,
    postingEligible: false,
    ...overrides,
    username,
  });
}

/** 往素材库里放一张长期授权的占位图，返回它的 ID。 */
export async function createAssetFixture(
  db: Db,
  overrides: Partial<{ ownerId: string | null }> = {},
): Promise<string> {
  const [brand] = await db.select({ id: brandTable.id }).from(brandTable).limit(1);
  if (!brand) throw new Error("测试需要先执行 seedCatalogForTest()");
  const [asset] = await db
    .insert(assetTable)
    .values({
      brandId: brand.id,
      ownerId: overrides.ownerId ?? null,
      storageKey: "test/placeholder.png",
      url: "/assets/test/placeholder.png",
      mimeType: "image/png",
      bytes: 1024,
      width: 1080,
      height: 1080,
      licenseSource: "测试占位图",
      licenseType: "long_term",
      createdBy: "test",
    })
    .returning({ id: assetTable.id });
  if (!asset) throw new Error("素材写入失败");
  return asset.id;
}

/** 四项都核验过的确认清单。 */
export const FULL_CHECKLIST = {
  copyReviewed: true,
  factsReviewed: true,
  assetsReviewed: true,
  riskReviewed: true,
} as const;

/** 建一篇带一张图片的稿件；确认发布至少要有一张图。 */
export async function draftWithImage(core: Core, db: Db, actor: Actor, title: string, assetId: string) {
  const detail = await core.content.saveDraft(actor, { title, body: "A caption with an image." });
  const version = detail.currentVersion;
  if (!version) throw new Error("应有当前版本");
  await db.insert(contentAssetTable).values({ versionId: version.id, assetId, sortOrder: 0 });
  return { detail, versionId: version.id };
}

/** 确认发布的请求体；extra 可以覆盖发布方式、时间和幂等键。 */
export function confirmInput(versionId: string, extra: Record<string, unknown> = {}) {
  return {
    requestId: randomUUID(),
    versionId,
    publishMode: "manual",
    schedule: { type: "now" },
    checklist: FULL_CHECKLIST,
    ...extra,
  };
}

/** 登记原帖回执的请求体；不传时间按“一分钟前发布”算。 */
export function receiptInput(postUrl: string, extra: Record<string, unknown> = {}) {
  return {
    action: "record_receipt",
    postUrl,
    actualAt: new Date(Date.now() - 60_000).toISOString(),
    ...extra,
  };
}

/** 等同于这名员工在浏览器登录后得到的操作者。 */
export function actorOf(employee: EmployeeView) {
  return sessionActor(employee);
}

/** 预置资料里的产品和渠道账号；测试从种子数据取得。 */
async function seededProductAndAccount(db: Db) {
  const [product] = await db.select().from(productTable).limit(1);
  const [account] = await db.select().from(channelAccountTable).limit(1);
  if (!product || !account) throw new Error("测试需要先执行 seedCatalogForTest()");
  return { product, account };
}

export interface TaskFixture {
  contentId: string;
  versionId: string;
  planId: string | null;
  taskId: string | null;
  accountId: string;
}

/**
 * 直接落库一篇稿件；默认再建一个已确认计划下的单账号任务，用来测任务状态机与列表状态。
 * skipTask 为真时只建稿件与版本（例如尚未确认的 AI 稿）。
 */
export async function createTaskFixture(
  db: Db,
  input: {
    ownerId: string;
    sourceType?: SourceType;
    versionStatus?: VersionStatus;
    publishMode?: PublishMode;
    scheduledAt?: Date | null;
    skipTask?: boolean;
  },
): Promise<TaskFixture> {
  const { product, account } = await seededProductAndAccount(db);
  const sourceType = input.sourceType ?? "manual";
  const publishMode = input.publishMode ?? "manual";
  const scheduledAt = input.scheduledAt ?? null;
  const contentId = randomUUID();
  const versionId = randomUUID();
  const planId = randomUUID();
  const taskId = randomUUID();

  await db.transaction(async (tx) => {
    await tx.insert(contentTable).values({
      id: contentId,
      brandId: product.brandId,
      productId: product.id,
      ownerId: input.ownerId,
      createdBy: input.ownerId,
      sourceType,
      currentVersionId: versionId,
    });
    await tx.insert(contentVersionTable).values({
      id: versionId,
      contentId,
      versionNo: 1,
      status: input.versionStatus ?? "confirmed",
      sourceType,
      topic: "Fixture topic",
      title: "Fixture title",
      body: "Fixture body",
      createdBy: input.ownerId,
    });
    if (!input.skipTask) {
      const [confirmation] = await tx
        .insert(confirmationTable)
        .values({
          objectType: "plan",
          objectId: planId,
          versionId,
          snapshot: {},
          checklist: {},
          result: "passed",
          operatorId: input.ownerId,
        })
        .returning({ id: confirmationTable.id });
      if (!confirmation) throw new Error("确认记录写入失败");
      await tx.insert(publishPlanTable).values({
        id: planId,
        contentId,
        versionId,
        accountId: account.id,
        publishMode,
        scheduleType: scheduledAt ? "at" : "now",
        timezone: "America/New_York",
        scheduledAt,
        confirmationId: confirmation.id,
        createdBy: input.ownerId,
      });
      await tx.insert(publishTaskTable).values({
        id: taskId,
        planId,
        contentId,
        versionId,
        accountId: account.id,
        publishMode,
        scheduledAt,
        createdBy: input.ownerId,
      });
    }
    await refreshContentDisplay(tx, contentId);
  });

  return {
    contentId,
    versionId,
    planId: input.skipTask ? null : planId,
    taskId: input.skipTask ? null : taskId,
    accountId: account.id,
  };
}

/** 取夹具的任务 ID；没有任务的夹具调用它会直接报错。 */
export function taskIdOf(fixture: TaskFixture): string {
  if (!fixture.taskId) throw new Error("该夹具没有任务");
  return fixture.taskId;
}

export function applyTask(
  db: Db,
  fixture: TaskFixture,
  event: TaskEvent,
  evidence: TaskEvidence = {},
): Promise<{ from: string; to: string }> {
  const taskId = taskIdOf(fixture);
  return db.transaction((tx) => applyTaskEvent(tx, { taskId, event, evidence, actor: null }));
}

/** 断言操作会以领域错误失败，并返回该错误。 */
export async function errorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error("预期操作失败，但它成功了");
}
