// AI 生成与 Hydrogen 智能工作流：
// 1. 推荐选题 → 选定选题 → 单篇成稿（支持图文帖与 9:16 短视频文案+分镜脚本）；
// 2. 按创作想法直接成稿、修改想法生成预览候选再采用；
// 3. 爆款库 Hydrogen 多模态视频/文案拆解与我方改编建议；
// 4. 编辑器内 Hydrogen 看素材写稿、稿件诊断改稿建议与一键采用；
// 5. 基于授权产品图与分镜脚本一键合成 9:16 竖屏推广短视频（MP4）并继承授权入库。
// 幂等靠业务请求 ID；每日配额按上海自然日；任务由后台进程认领执行。
import { randomUUID } from "node:crypto";
import { llmConfig } from "@geo-platform/config";
import {
  assetTable,
  contentAssetTable,
  contentTable,
  contentVersionTable,
  type Db,
  generationJobTable,
  llmUsageTable,
  productTable,
  type Tx,
  topicCandidateTable,
  viralBreakdownTable,
  viralCommentTable,
  viralMediaTable,
  viralPostTable,
} from "@geo-platform/db";
import {
  createLlmGateway,
  LlmError,
  type LlmGateway,
  type LlmMediaInput,
  type LlmResult,
} from "@geo-platform/llm";
import {
  ASSET_PURPOSE,
  acceptTopicInput,
  adoptContentAdviceInput,
  adoptIdeaCandidateInput,
  businessDayWindow,
  type CandidateStatus,
  type ContentAdviceOutput,
  type ContentFormat,
  contentAdviceSchema,
  DomainError,
  type DraftOutput,
  draftOutput,
  formatCode,
  type GenerationStatus,
  type GenerationType,
  type PublishPlacement,
  requestAssetDraftInput,
  requestContentAdviceInput,
  requestIdeaCandidateInput,
  requestIdeaDraftInput,
  requestTopicGenerationInput,
  requestViralBreakdownInput,
  requestViralCommentInsightInput,
  synthesizeVideoInput,
  type TopicCandidatesOutput,
  topicCandidatesOutput,
  type VideoScript,
  type ViralBreakdownAiOutput,
  type ViralCommentInsightOutput,
  type ViralPlatform,
  videoScriptSchema,
  viralBreakdownAiOutput,
  viralCommentInsightSchema,
} from "@geo-platform/shared";
import { and, asc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import type { Actor } from "../actor.ts";
import { requireScope, workerActor } from "../actor.ts";
import { type AuditEntry, writeAudit } from "../audit.ts";
import {
  type AssetStore,
  type EffectiveCatalog,
  getEffectiveCatalog,
  getSetting,
  SETTING_KEYS,
  type UploadedAsset,
} from "../catalog.ts";
import { refreshContentDisplay } from "../content/display.ts";
import {
  assertAssetsUsable,
  type ContentDetail,
  getContentDetail,
  loadVersionAssets,
} from "../content/service.ts";
import { matchesVideoMime } from "../images.ts";
import { resolveLlmConfig } from "../llm-settings.ts";
import { lockOwner } from "../owner-lock.ts";
import { pauseUnpublishedTasksForVersion } from "../tasks.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import { engagementRateOf, rankAndTagComments } from "../viral/service.ts";
import {
  ASSET_DRAFT_PROMPT_VERSION,
  buildAssetDraftPrompt,
  buildContentAdvicePrompt,
  buildDraftPrompt,
  buildIdeaPrompt,
  buildTopicPrompt,
  buildViralBreakdownPrompt,
  buildViralCommentInsightPrompt,
  CONTENT_ADVICE_PROMPT_VERSION,
  DRAFT_PROMPT_VERSION,
  IDEA_PROMPT_VERSION,
  TOPIC_PROMPT_VERSION,
  VIRAL_BREAKDOWN_PROMPT_VERSION,
  VIRAL_COMMENT_INSIGHT_PROMPT_VERSION,
} from "./prompts.ts";
import { defaultVideoSynthesizer, type VideoSynthesizer } from "./video-synthesizer.ts";

export interface Queue {
  enqueue(jobName: string, payload: unknown): Promise<void>;
}

export const GENERATION_JOB_NAME = "generation.run";
export const TOPIC_CANDIDATE_COUNT = 3;
/** 模型调用超时之后，再留这么久让失败状态落库；过了这个点还在“生成中”，就是执行进程失联了。 */
const STALE_GRACE_MS = 60_000;
/** 送入多模态网关的单个视频与图片大小上限，避免超大原片撑满内存。 */
const MAX_MULTIMODAL_VIDEO_BYTES = 32 * 1024 * 1024;
const MAX_MULTIMODAL_IMAGE_BYTES = 8 * 1024 * 1024;

export interface TopicCandidateView {
  id: string;
  topic: string;
  reason: string;
  keywords: string[];
  status: CandidateStatus;
  createdAt: Date;
}

export interface IdeaPreview {
  title: string;
  body: string;
  hashtags: string[];
  contentFormat: ContentFormat;
  videoScript: VideoScript | null;
}

export interface GenerationJobView {
  id: string;
  code: string;
  type: GenerationType;
  status: GenerationStatus;
  attempt: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  model: string | null;
  error: { code: string; message: string } | null;
  /** 成稿任务成功后建立的稿件 */
  contentId: string | null;
  /** 本次请求的创作形态 */
  contentFormat: ContentFormat;
  /** 选题任务成功后的候选 */
  candidates: TopicCandidateView[];
  /** 请求时填的补充关键词（产品自带的不算） */
  extraKeywords: string[];
  /** “修改想法”或“看素材写候选”成功后的预览 */
  preview: IdeaPreview | null;
  /** 爆款拆解任务成功后的结果 */
  viralBreakdown: ViralBreakdownAiOutput | null;
  /** 爆款评论区洞察任务成功后的结果 */
  viralCommentInsight:
    | (ViralCommentInsightOutput & { instruction: string; model: string; analyzedAt: string })
    | null;
  /** 稿件诊断建议任务成功后的结果 */
  contentAdvice: (ContentAdviceOutput & { model: string; analyzedAt: string }) | null;
}

export interface GenerationDeps {
  db: Db;
  /**
   * 模型网关。测试里注入假的；为空时按“模型接入”里当前生效的配置在每次调用时现建一个，
   * 所以管理员改了模型后，下一个任务就用新的。
   */
  llm: LlmGateway | null;
  queue: Queue | null;
  now: () => Date;
  /** 上传与爆款媒体文件的存放处；见 catalog.ts 的 AssetStore */
  assetStore: AssetStore | null;
  /** 短视频合成器；测试可注入假实现，默认走 FFmpeg + 透明排版图层 */
  videoSynthesizer?: VideoSynthesizer | null;
}

type StoredMediaRef = {
  kind: "image" | "video";
  mimeType: string;
  storageKey: string;
};

/**
 * 随任务保存的实际输入，重试时原样复用。
 * 用类型别名而不是接口：接口没有隐式索引签名，不能直接写进 jsonb 列。
 */
type JobInput = {
  snapshot: {
    productId: string;
    factVersionId: string;
    topic?: string;
    idea?: string;
    contentId?: string;
    baseVersionId?: string;
    postId?: string;
    contentFormat?: ContentFormat;
    targetPlacement?: PublishPlacement;
    initialAssetIds?: string[];
    synthesizeWithAssetIds?: string[];
    mediaRefs?: StoredMediaRef[];
    extraKeywords?: string[];
    evidence: { kind: string; url: string | null; summary: string; verifiedBy: string }[];
    [key: string]: unknown;
  };
  instructions: string;
  prompt: string;
};

const candidateColumns = {
  id: topicCandidateTable.id,
  topic: topicCandidateTable.topic,
  reason: topicCandidateTable.reason,
  keywords: topicCandidateTable.keywords,
  status: topicCandidateTable.status,
  createdAt: topicCandidateTable.createdAt,
};

type JobRow = typeof generationJobTable.$inferSelect;

function isJobInput(value: unknown): value is JobInput {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as JobInput).instructions === "string" &&
    typeof (value as JobInput).prompt === "string" &&
    typeof (value as JobInput).snapshot === "object" &&
    (value as JobInput).snapshot !== null
  );
}

function extraKeywordsOf(job: JobRow): string[] {
  const value = isJobInput(job.input) ? job.input.snapshot.extraKeywords : undefined;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function contentFormatOf(job: JobRow): ContentFormat {
  const raw = isJobInput(job.input) ? job.input.snapshot.contentFormat : undefined;
  return raw === "short_video" ? "short_video" : "image_post";
}

function previewOf(job: JobRow): IdeaPreview | null {
  const isCandidateType =
    job.type === "idea_candidate" ||
    (job.type === "asset_draft" && isJobInput(job.input) && Boolean(job.input.snapshot.contentId));
  if (!isCandidateType || job.status !== "succeeded" || !job.result) return null;
  const { title, body, hashtags, videoScript } = job.result;
  if (typeof title !== "string" || typeof body !== "string" || !Array.isArray(hashtags)) return null;
  if (!hashtags.every((item) => typeof item === "string")) return null;
  const parsedScript = videoScript ? videoScriptSchema.safeParse(videoScript) : null;
  const resolvedScript = parsedScript?.success ? parsedScript.data : null;
  return {
    title,
    body,
    hashtags,
    contentFormat: resolvedScript ? "short_video" : contentFormatOf(job),
    videoScript: resolvedScript,
  };
}

function viralBreakdownOf(job: JobRow): ViralBreakdownAiOutput | null {
  if (job.type !== "viral_breakdown" || job.status !== "succeeded" || !job.result) return null;
  const parsed = viralBreakdownAiOutput.safeParse(job.result);
  return parsed.success ? parsed.data : null;
}

function viralCommentInsightOf(
  job: JobRow,
): (ViralCommentInsightOutput & { instruction: string; model: string; analyzedAt: string }) | null {
  if (job.type !== "viral_comment_insight" || job.status !== "succeeded" || !job.result) return null;
  const parsed = viralCommentInsightSchema.safeParse(job.result);
  if (!parsed.success) return null;
  const instruction = typeof job.result.instruction === "string" ? job.result.instruction : "";
  const model = typeof job.result.model === "string" ? job.result.model : (job.model ?? "hydrogen");
  const analyzedAt =
    typeof job.result.analyzedAt === "string"
      ? job.result.analyzedAt
      : (job.finishedAt ?? job.updatedAt).toISOString();
  return { ...parsed.data, instruction, model, analyzedAt };
}

function contentAdviceOf(job: JobRow): (ContentAdviceOutput & { model: string; analyzedAt: string }) | null {
  if (job.type !== "content_advice" || job.status !== "succeeded" || !job.result) return null;
  const parsed = contentAdviceSchema.safeParse(job.result);
  if (!parsed.success) return null;
  const model = typeof job.result.model === "string" ? job.result.model : (job.model ?? "hydrogen");
  const analyzedAt =
    typeof job.result.analyzedAt === "string"
      ? job.result.analyzedAt
      : (job.finishedAt ?? job.updatedAt).toISOString();
  return { ...parsed.data, model, analyzedAt };
}

async function toView(db: Db, job: JobRow): Promise<GenerationJobView> {
  const candidates =
    job.type === "topic"
      ? await db
          .select(candidateColumns)
          .from(topicCandidateTable)
          .where(eq(topicCandidateTable.generationJobId, job.id))
          .orderBy(asc(topicCandidateTable.serial))
      : [];
  return {
    id: job.id,
    code: formatCode("GEN", job.serial),
    type: job.type,
    status: job.status,
    attempt: job.attempt,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    model: job.model,
    error: job.error,
    contentId: job.contentId,
    contentFormat: contentFormatOf(job),
    candidates,
    extraKeywords: extraKeywordsOf(job),
    preview: previewOf(job),
    viralBreakdown: viralBreakdownOf(job),
    viralCommentInsight: viralCommentInsightOf(job),
    contentAdvice: contentAdviceOf(job),
  };
}

async function gatewayFor(deps: GenerationDeps): Promise<LlmGateway> {
  if (deps.llm) return deps.llm;
  return createLlmGateway(await deps.db.transaction((tx) => resolveLlmConfig(tx)));
}

async function plannedModel(deps: GenerationDeps, tx: Tx): Promise<string> {
  return deps.llm?.model ?? (await resolveLlmConfig(tx)).LLM_MODEL;
}

async function findJob(
  db: Pick<Db, "select">,
  type: GenerationType,
  requestId: string,
): Promise<JobRow | null> {
  const [job] = await db
    .select()
    .from(generationJobTable)
    .where(and(eq(generationJobTable.type, type), eq(generationJobTable.requestId, requestId)));
  return job ?? null;
}

async function staleAfterMs(db: Db): Promise<number> {
  return (await db.transaction((tx) => resolveLlmConfig(tx))).LLM_TIMEOUT_MS + STALE_GRACE_MS;
}

async function reapStaleJob(db: Db, job: JobRow, now: Date): Promise<JobRow> {
  if (
    job.status !== "running" ||
    !job.startedAt ||
    now.getTime() - job.startedAt.getTime() < (await staleAfterMs(db))
  ) {
    return job;
  }
  const error = { code: "LLM_TIMEOUT", message: "生成超时结束，可以重试" };
  await db
    .update(generationJobTable)
    .set({ status: "failed", finishedAt: now, error })
    .where(and(eq(generationJobTable.id, job.id), eq(generationJobTable.status, "running")));
  return { ...job, status: "failed", finishedAt: now, error };
}

export async function resolveDailyLimit(tx: Tx): Promise<number> {
  const override = await getSetting<number>(tx, SETTING_KEYS.dailyLimitPerOwner);
  return typeof override === "number" && Number.isInteger(override) && override >= 0
    ? override
    : llmConfig().AI_DAILY_LIMIT_PER_OWNER;
}

export interface QuotaView {
  day: string;
  used: number;
  limit: number;
  remaining: number;
}

async function countTodayJobs(tx: Tx, ownerId: string, now: Date): Promise<{ day: string; used: number }> {
  const window = businessDayWindow(now);
  const used = await tx.$count(
    generationJobTable,
    and(
      eq(generationJobTable.ownerId, ownerId),
      gte(generationJobTable.createdAt, window.start),
      lt(generationJobTable.createdAt, window.end),
    ),
  );
  return { day: window.day, used };
}

export async function getQuota(deps: GenerationDeps, actor: Actor): Promise<QuotaView> {
  return deps.db.transaction(async (tx) => {
    const limit = await resolveDailyLimit(tx);
    const { day, used } = await countTodayJobs(tx, actor.userId, deps.now());
    return { day, used, limit, remaining: Math.max(limit - used, 0) };
  });
}

async function assertQuota(tx: Tx, ownerId: string, now: Date): Promise<{ used: number; limit: number }> {
  await lockOwner(tx, ownerId);
  const limit = await resolveDailyLimit(tx);
  const { day, used } = await countTodayJobs(tx, ownerId, now);
  if (used >= limit) {
    throw new DomainError(
      "QUOTA_EXCEEDED",
      `今日（${day}）的 AI 请求已达上限 ${limit} 次，请明天再试或联系管理员调整`,
      { used, limit, day },
    );
  }
  return { used, limit };
}

async function enqueue(deps: GenerationDeps, jobId: string): Promise<void> {
  if (!deps.queue) return;
  try {
    await deps.queue.enqueue(GENERATION_JOB_NAME, { jobId });
  } catch (error) {
    console.error(`[生成任务] ${jobId} 入队失败，等待兜底扫描`, error);
  }
}

export async function runStaleQueuedJobs(deps: GenerationDeps, olderThan: Date, limit = 5): Promise<number> {
  const stale = await deps.db
    .select({ id: generationJobTable.id })
    .from(generationJobTable)
    .where(and(eq(generationJobTable.status, "queued"), lt(generationJobTable.updatedAt, olderThan)))
    .orderBy(asc(generationJobTable.createdAt))
    .limit(limit);
  for (const job of stale) {
    await runGenerationJob(deps, job.id);
  }
  return stale.length;
}

function assertEvidenceVerified(evidence: unknown[], verified: boolean): void {
  if (evidence.length > 0 && !verified) {
    throw new DomainError("VALIDATION", "引用证据前请先人工核对来源，再勾选确认");
  }
}

function evidenceOf(input: { evidence: { kind: string; url?: string; summary: string }[] }, actor: Actor) {
  return input.evidence.map((item) => ({
    kind: item.kind,
    url: item.url ?? null,
    summary: item.summary,
    verifiedBy: actor.userId,
  }));
}

interface JobPlan {
  input: JobInput;
  promptVersion: string;
  topicCandidateId?: string;
  audit: Pick<AuditEntry, "action" | "fromStatus" | "toStatus" | "metadata">;
  afterInsert?: () => Promise<void>;
}

async function replayJob(
  db: Db,
  type: GenerationType,
  requestId: string,
  actor: Actor,
  now: Date,
): Promise<GenerationJobView | null> {
  const existing = await findJob(db, type, requestId);
  if (!existing) return null;
  if (existing.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
  return toView(db, await reapStaleJob(db, existing, now));
}

async function createJob(
  deps: GenerationDeps,
  actor: Actor,
  request: { type: GenerationType; requestId: string },
  plan: (tx: Tx) => Promise<JobPlan>,
): Promise<GenerationJobView> {
  const { db, now } = deps;

  const replayed = await replayJob(db, request.type, request.requestId, actor, now());
  if (replayed) return replayed;

  let outcome: { jobId: string; created: boolean };
  try {
    outcome = await db.transaction(async (tx) => {
      await lockOwner(tx, actor.userId);
      const committed = await findJob(tx, request.type, request.requestId);
      if (committed) {
        if (committed.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
        return { jobId: committed.id, created: false };
      }
      const { audit, afterInsert, ...fields } = await plan(tx);
      await assertQuota(tx, actor.userId, now());
      const [job] = await tx
        .insert(generationJobTable)
        .values({
          id: randomUUID(),
          type: request.type,
          status: "queued",
          ownerId: actor.userId,
          requestId: request.requestId,
          input: fields.input,
          model: await plannedModel(deps, tx),
          promptVersion: fields.promptVersion,
          topicCandidateId: fields.topicCandidateId ?? null,
        })
        .returning({ id: generationJobTable.id });
      if (!job) throw new DomainError("INTERNAL", "生成任务创建失败");
      await afterInsert?.();
      await writeAudit(tx, {
        actor,
        objectType: "generation_job",
        objectId: job.id,
        requestId: request.requestId,
        ...audit,
        metadata: { generationType: request.type, ...audit.metadata },
      });
      return { jobId: job.id, created: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const concurrent = await findJob(db, request.type, request.requestId);
      if (concurrent) {
        if (concurrent.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
        return toView(db, concurrent);
      }
    }
    throw error;
  }

  const job = (await findJobById(db, outcome.jobId)) as JobRow;
  if (outcome.created) await enqueue(deps, job.id);
  return toView(db, job);
}

/** 从 AssetStore 按字节上限安全读取多模态文件；文件不存在或超上限时跳过，不阻塞文本维度分析。 */
async function loadMultimodalFiles(
  store: AssetStore | null,
  refs: StoredMediaRef[] | undefined,
): Promise<LlmMediaInput[]> {
  if (!store || !Array.isArray(refs) || refs.length === 0) return [];
  const loaded: LlmMediaInput[] = [];
  for (const ref of refs) {
    if (!ref?.storageKey) continue;
    const maxBytes = ref.kind === "video" ? MAX_MULTIMODAL_VIDEO_BYTES : MAX_MULTIMODAL_IMAGE_BYTES;
    const file = await store.open(ref.storageKey).catch(() => null);
    if (!file || file.size <= 0 || file.size > maxBytes) continue;
    const bytes = await file.read({ start: 0, end: file.size - 1 }).catch(() => null);
    if (bytes && bytes.byteLength > 0) {
      loaded.push({ kind: ref.kind, mimeType: ref.mimeType, data: bytes });
    }
  }
  return loaded;
}

/** 请求 AI 推荐选题。支持图文帖或短视频选题模式。 */
export async function requestTopics(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "generation:request");
  const input = parseInput(requestTopicGenerationInput, raw);
  assertEvidenceVerified(input.evidence, input.evidenceVerified);

  return createJob(deps, actor, { type: "topic", requestId: input.requestId }, async (tx) => {
    const catalog = await getEffectiveCatalog(tx);
    const evidence = evidenceOf(input, actor);
    const prompt = buildTopicPrompt({
      catalog,
      extraKeywords: input.extraKeywords,
      evidence,
      count: TOPIC_CANDIDATE_COUNT,
      contentFormat: input.contentFormat,
      targetPlacement: input.targetPlacement,
    });
    return {
      promptVersion: TOPIC_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog.product.id,
          factVersionId: catalog.factVersion.id,
          factVersionNo: catalog.factVersion.versionNo,
          extraKeywords: input.extraKeywords,
          evidence,
          contentFormat: input.contentFormat,
          targetPlacement: input.targetPlacement,
          market: catalog.product.market,
          language: catalog.product.language,
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: { action: "generation.request", toStatus: "queued" },
    };
  });
}

/** 选定一个候选选题并请求生成单篇英文稿（图文或带分镜短视频）。 */
export async function acceptTopic(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "generation:request");
  const input = parseInput(acceptTopicInput, raw);

  return createJob(deps, actor, { type: "draft", requestId: input.requestId }, async (tx) => {
    const [candidate] = await tx
      .select()
      .from(topicCandidateTable)
      .where(eq(topicCandidateTable.id, input.candidateId))
      .for("update");
    if (!candidate || candidate.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "选题不存在或无权访问");
    }
    if (candidate.status === "rejected") {
      throw new DomainError("INVALID_TRANSITION", "该选题已退回，不能再用它成稿");
    }
    const succeeded = await tx.$count(
      generationJobTable,
      and(eq(generationJobTable.topicCandidateId, candidate.id), eq(generationJobTable.status, "succeeded")),
    );
    if (succeeded > 0) {
      throw new DomainError("CONFLICT", "该选题已经生成过稿件，请直接打开稿件");
    }
    if (input.synthesizeWithAssetIds?.length) {
      await assertAssetsUsable(tx, actor, input.synthesizeWithAssetIds, deps.now());
    }
    const snapFormat =
      candidate.inputSnapshot?.contentFormat === "short_video" ? "short_video" : "image_post";
    const contentFormat: ContentFormat = input.contentFormat ?? snapFormat;
    const topic = input.topic ?? candidate.topic;
    const catalog = await getEffectiveCatalog(tx);
    const prompt = buildDraftPrompt({
      catalog,
      topic,
      reason: candidate.reason,
      keywords: candidate.keywords,
      evidence: candidate.evidence,
      contentFormat,
      targetPlacement: input.targetPlacement,
    });
    return {
      promptVersion: DRAFT_PROMPT_VERSION,
      topicCandidateId: candidate.id,
      input: {
        snapshot: {
          productId: candidate.productId,
          factVersionId: catalog.factVersion.id,
          topicCandidateId: candidate.id,
          topic,
          evidence: candidate.evidence,
          contentFormat,
          targetPlacement: input.targetPlacement,
          synthesizeWithAssetIds: input.synthesizeWithAssetIds,
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      afterInsert: async () => {
        if (candidate.status !== "accepted") {
          await tx
            .update(topicCandidateTable)
            .set({ status: "accepted" })
            .where(eq(topicCandidateTable.id, candidate.id));
        }
      },
      audit: {
        action: "generation.accept_topic",
        fromStatus: candidate.status,
        toStatus: "accepted",
        metadata: { topicCandidateId: candidate.id, contentFormat },
      },
    };
  });
}

/** 按创作想法直接生成一篇英文稿（支持图文或短视频文案+分镜，可选顺带合成 MP4）。 */
export async function requestIdeaDraft(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "generation:request");
  const input = parseInput(requestIdeaDraftInput, raw);
  assertEvidenceVerified(input.evidence, input.evidenceVerified);

  return createJob(deps, actor, { type: "idea_draft", requestId: input.requestId }, async (tx) => {
    const catalog = await getEffectiveCatalog(tx);
    if (input.synthesizeWithAssetIds?.length) {
      await assertAssetsUsable(tx, actor, input.synthesizeWithAssetIds, deps.now());
    }
    const evidence = evidenceOf(input, actor);
    const prompt = buildIdeaPrompt({
      catalog,
      idea: input.idea,
      extraKeywords: input.extraKeywords,
      evidence,
      contentFormat: input.contentFormat,
      targetPlacement: input.targetPlacement,
    });
    return {
      promptVersion: IDEA_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog.product.id,
          factVersionId: catalog.factVersion.id,
          factVersionNo: catalog.factVersion.versionNo,
          idea: input.idea,
          extraKeywords: input.extraKeywords,
          evidence,
          contentFormat: input.contentFormat,
          targetPlacement: input.targetPlacement,
          synthesizeWithAssetIds: input.synthesizeWithAssetIds,
          market: catalog.product.market,
          language: catalog.product.language,
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: { action: "generation.request", toStatus: "queued", metadata: { format: input.contentFormat } },
    };
  });
}

async function ideaContext(
  tx: Tx,
  versionId: string,
): Promise<{
  extraKeywords: string[];
  evidence: JobInput["snapshot"]["evidence"];
  contentFormat: ContentFormat;
}> {
  const [version] = await tx
    .select({
      generationJobId: contentVersionTable.generationJobId,
      contentFormat: contentVersionTable.contentFormat,
    })
    .from(contentVersionTable)
    .where(eq(contentVersionTable.id, versionId));
  const fallbackFormat: ContentFormat =
    version?.contentFormat === "short_video" ? "short_video" : "image_post";
  const none = { extraKeywords: [], evidence: [], contentFormat: fallbackFormat };
  if (!version?.generationJobId) return none;
  const [job] = await tx
    .select({ type: generationJobTable.type, input: generationJobTable.input })
    .from(generationJobTable)
    .where(eq(generationJobTable.id, version.generationJobId));
  if (!job || !isJobInput(job.input)) return none;
  if (job.type !== "idea_draft" && job.type !== "idea_candidate") return none;
  const snapshot = job.input.snapshot;
  return {
    extraKeywords: Array.isArray(snapshot.extraKeywords)
      ? snapshot.extraKeywords.filter((item): item is string => typeof item === "string")
      : [],
    evidence: snapshot.evidence,
    contentFormat: fallbackFormat,
  };
}

/** 修改创作想法（也可对任意现有稿件按新想法生成预览候选）。 */
export async function requestIdeaCandidate(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "generation:request");
  const input = parseInput(requestIdeaCandidateInput, raw);

  return createJob(deps, actor, { type: "idea_candidate", requestId: input.requestId }, async (tx) => {
    const [content] = await tx
      .select()
      .from(contentTable)
      .where(eq(contentTable.id, input.contentId))
      .for("update");
    if (!content || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    const baseVersionId = content.currentVersionId;
    if (!baseVersionId) throw new DomainError("CONFLICT", "稿件还没有内容，不能修改想法");

    const catalog = await getEffectiveCatalog(tx);
    const context = await ideaContext(tx, baseVersionId);
    const contentFormat = input.contentFormat ?? context.contentFormat;
    const prompt = buildIdeaPrompt({
      catalog,
      idea: input.idea,
      extraKeywords: context.extraKeywords,
      evidence: context.evidence,
      contentFormat,
    });
    return {
      promptVersion: IDEA_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog.product.id,
          factVersionId: catalog.factVersion.id,
          factVersionNo: catalog.factVersion.versionNo,
          idea: input.idea,
          contentId: content.id,
          baseVersionId,
          contentFormat,
          extraKeywords: context.extraKeywords,
          evidence: context.evidence,
          market: catalog.product.market,
          language: catalog.product.language,
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: {
        action: "generation.request",
        toStatus: "queued",
        metadata: { contentId: content.id, baseVersionId, contentFormat },
      },
    };
  });
}

/** 用 Hydrogen 多模态拆解爆款帖子（视频+图片+原文案+互动数），自动保存到本人的拆解记录。 */
export async function requestViralBreakdown(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "viral:write");
  requireScope(actor, "generation:request");
  const input = parseInput(requestViralBreakdownInput, raw);

  return createJob(deps, actor, { type: "viral_breakdown", requestId: input.requestId }, async (tx) => {
    const [post] = await tx.select().from(viralPostTable).where(eq(viralPostTable.id, input.postId)).limit(1);
    if (!post) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");

    const [mediaRows, commentRows] = await Promise.all([
      tx
        .select()
        .from(viralMediaTable)
        .where(eq(viralMediaTable.postId, post.id))
        .orderBy(asc(viralMediaTable.sortOrder)),
      tx.select().from(viralCommentTable).where(eq(viralCommentTable.postId, post.id)),
    ]);

    const videoMedia = mediaRows.find((m) => m.kind === "video");
    const imageMedias = mediaRows.filter((m) => m.kind === "image").slice(0, 3);
    const mediaRefs: StoredMediaRef[] = [
      ...(videoMedia
        ? [{ kind: "video" as const, mimeType: videoMedia.mimeType, storageKey: videoMedia.storageKey }]
        : []),
      ...imageMedias.map((m) => ({
        kind: "image" as const,
        mimeType: m.mimeType,
        storageKey: m.storageKey,
      })),
    ];

    let catalog: EffectiveCatalog | null = null;
    try {
      catalog = await getEffectiveCatalog(tx);
    } catch {
      catalog = null;
    }

    const catalogTerms = catalog
      ? [
          catalog.brand.name,
          catalog.product.name,
          catalog.product.model,
          ...catalog.keywords.map((k) => k.text),
        ]
      : [];
    const rankedComments = rankAndTagComments(commentRows, post, catalogTerms);
    const topComments = (
      rankedComments.featured.length > 0 ? rankedComments.featured : rankedComments.all
    ).slice(0, 8);

    const prompt = buildViralBreakdownPrompt({
      catalog,
      post: {
        platform: post.platform as ViralPlatform,
        postType: post.postType,
        ownerUsername: post.ownerUsername,
        caption: post.caption,
        videoDurationMs: post.videoDurationMs,
        likeCount: post.likeCount,
        commentCount: post.commentCount,
        shareCount: post.shareCount,
        saveCount: post.saveCount,
        playCount: post.playCount,
        engagementRate: engagementRateOf(post),
        hotRank: post.hotRank,
        sources: post.sources,
      },
      topComments,
      hasAttachedVideo: Boolean(videoMedia),
      attachedImageCount: imageMedias.length,
      focusNote: input.focusNote,
    });

    return {
      promptVersion: VIRAL_BREAKDOWN_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog?.product.id ?? "",
          factVersionId: catalog?.factVersion.id ?? "",
          postId: post.id,
          mediaRefs,
          evidence: [],
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: {
        action: "generation.viral_breakdown",
        toStatus: "queued",
        metadata: { postId: post.id, mediaCount: mediaRefs.length },
      },
    };
  });
}

/** 运营下达指令让 Hydrogen 深度分析单条爆款帖子已回传的评论区痛点、求购信号与回应选题（结果按人隔离保存）。 */
export async function requestViralCommentInsight(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "viral:write");
  requireScope(actor, "generation:request");
  const input = parseInput(requestViralCommentInsightInput, raw);

  return createJob(deps, actor, { type: "viral_comment_insight", requestId: input.requestId }, async (tx) => {
    const [post] = await tx.select().from(viralPostTable).where(eq(viralPostTable.id, input.postId)).limit(1);
    if (!post) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");

    const commentRows = await tx
      .select()
      .from(viralCommentTable)
      .where(eq(viralCommentTable.postId, post.id));
    if (commentRows.length === 0) {
      throw new DomainError(
        "VALIDATION",
        "当前帖子还没有已回传的真实评论：请先用手机扫码或执行直达命令在手机打开该帖评论区，经 instaHub 导出后再点“读取回传评论并让 Hydrogen 分析”",
      );
    }

    let catalog: EffectiveCatalog | null = null;
    try {
      catalog = await getEffectiveCatalog(tx);
    } catch {
      catalog = null;
    }

    const catalogTerms = catalog
      ? [
          catalog.brand.name,
          catalog.product.name,
          catalog.product.model,
          ...catalog.keywords.map((k) => k.text),
        ]
      : [];
    const ranked = rankAndTagComments(commentRows, post, catalogTerms);
    const instruction = input.instruction?.trim() ?? "";
    const prompt = buildViralCommentInsightPrompt({
      catalog,
      post: {
        platform: post.platform as ViralPlatform,
        postType: post.postType,
        ownerUsername: post.ownerUsername,
        caption: post.caption,
        commentCount: post.commentCount,
        sources: post.sources,
      },
      comments: ranked.all.slice(0, 30),
      instruction: instruction || undefined,
    });

    return {
      promptVersion: VIRAL_COMMENT_INSIGHT_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog?.product.id ?? "",
          factVersionId: catalog?.factVersion.id ?? "",
          postId: post.id,
          commentInstruction: instruction,
          commentCount: commentRows.length,
          evidence: [],
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: {
        action: "generation.viral_comment_insight",
        toStatus: "queued",
        metadata: { postId: post.id, commentCount: commentRows.length },
      },
    };
  });
}

/** 用 Hydrogen 诊断编辑器内的当前稿件（结合已选授权图片/视频、目标版位与产品事实）并给出优化建议。 */
export async function requestContentAdvice(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "content:read");
  requireScope(actor, "generation:request");
  const input = parseInput(requestContentAdviceInput, raw);

  return createJob(deps, actor, { type: "content_advice", requestId: input.requestId }, async (tx) => {
    const [content] = await tx.select().from(contentTable).where(eq(contentTable.id, input.contentId));
    if (!content || content.ownerId !== actor.userId || !content.currentVersionId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    const [version] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, content.currentVersionId));
    if (!version) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");

    const catalog = await getEffectiveCatalog(tx);
    const attachedRows = await tx
      .select({
        kind: assetTable.kind,
        mimeType: assetTable.mimeType,
        storageKey: assetTable.storageKey,
        licenseSource: assetTable.licenseSource,
      })
      .from(contentAssetTable)
      .innerJoin(assetTable, eq(assetTable.id, contentAssetTable.assetId))
      .where(eq(contentAssetTable.versionId, version.id))
      .orderBy(asc(contentAssetTable.sortOrder));

    const mediaRefs: StoredMediaRef[] = attachedRows.slice(0, 4).map((row) => ({
      kind: row.kind === "video" ? "video" : "image",
      mimeType: row.mimeType,
      storageKey: row.storageKey,
    }));
    const attachedSummary =
      attachedRows.length === 0
        ? "未选择图片或视频素材"
        : attachedRows.map((r) => `${r.kind} (${r.mimeType}, ${r.licenseSource})`).join("; ");

    const prompt = buildContentAdvicePrompt({
      catalog,
      draft: {
        topic: version.topic,
        title: version.title,
        body: version.body,
        hashtags: version.hashtags,
        contentFormat: version.contentFormat,
        videoScript: version.videoScript ?? null,
      },
      attachedMediaSummary: attachedSummary,
      targetPlacement: input.targetPlacement,
      focusNote: input.focusNote,
    });

    return {
      promptVersion: CONTENT_ADVICE_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog.product.id,
          factVersionId: catalog.factVersion.id,
          contentId: content.id,
          baseVersionId: version.id,
          contentFormat: version.contentFormat,
          targetPlacement: input.targetPlacement,
          mediaRefs,
          evidence: [],
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: {
        action: "generation.content_advice",
        toStatus: "queued",
        metadata: { contentId: content.id, baseVersionId: version.id },
      },
    };
  });
}

/** 一键采用当前版本上的 Hydrogen 润色文案/分镜，建立新的“待确认”版本。 */
export async function adoptContentAdvice(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<ContentDetail> {
  requireScope(actor, "content:write");
  const input = parseInput(adoptContentAdviceInput, raw);
  const { db } = deps;

  await db.transaction(async (tx) => {
    const [content] = await tx
      .select()
      .from(contentTable)
      .where(eq(contentTable.id, input.contentId))
      .for("update");
    if (!content || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    if (!content.currentVersionId || content.currentVersionId !== input.baseVersionId) {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新后重新获取诊断建议");
    }
    const [current] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, content.currentVersionId));
    if (!current) throw new DomainError("INTERNAL", "当前版本不存在");
    if (!current.aiAdvice) {
      throw new DomainError("VALIDATION", "当前版本还没有可采用的 Hydrogen 润色建议");
    }

    const advice = current.aiAdvice;
    const nextScript = advice.suggestedVideoScript ?? current.videoScript ?? null;
    const nextFormat: ContentFormat = nextScript ? "short_video" : current.contentFormat;
    const versionId = randomUUID();

    await tx
      .update(contentVersionTable)
      .set({ status: "superseded" })
      .where(eq(contentVersionTable.id, current.id));
    await tx.insert(contentVersionTable).values({
      id: versionId,
      contentId: content.id,
      versionNo: current.versionNo + 1,
      status: "pending_confirmation",
      sourceType: "ai",
      topic: current.topic,
      title: advice.rewrittenTitle || current.title,
      body: advice.rewrittenBody,
      hashtags: advice.suggestedHashtags.length > 0 ? advice.suggestedHashtags : current.hashtags,
      factRefs: current.factRefs,
      toVerify: current.toVerify,
      contentFormat: nextFormat,
      videoScript: nextScript,
      createdBy: actor.userId,
    });

    const assets = await tx
      .select({ assetId: contentAssetTable.assetId, sortOrder: contentAssetTable.sortOrder })
      .from(contentAssetTable)
      .where(eq(contentAssetTable.versionId, current.id))
      .orderBy(asc(contentAssetTable.sortOrder));
    if (assets.length > 0) {
      await tx
        .insert(contentAssetTable)
        .values(assets.map((item) => ({ versionId, assetId: item.assetId, sortOrder: item.sortOrder })));
    }
    await tx
      .update(contentTable)
      .set({ currentVersionId: versionId, updatedAt: deps.now() })
      .where(eq(contentTable.id, content.id));
    await pauseUnpublishedTasksForVersion(tx, current.id, actor, "已采用 Hydrogen 润色建议，旧确认失效");
    await refreshContentDisplay(tx, content.id);
    await writeAudit(tx, {
      actor,
      objectType: "content_version",
      objectId: versionId,
      action: "version.adopt_advice",
      fromStatus: current.status,
      toStatus: "pending_confirmation",
      metadata: { supersedes: current.id },
    });
  });

  return getContentDetail(db, actor, input.contentId);
}

/** 用 Hydrogen 直接观看已选授权视频或图片素材，生成配套英文文案与分镜（新建稿件或作为现有稿件候选）。 */
export async function requestAssetDraft(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<GenerationJobView> {
  requireScope(actor, "content:write");
  requireScope(actor, "generation:request");
  const input = parseInput(requestAssetDraftInput, raw);

  return createJob(deps, actor, { type: "asset_draft", requestId: input.requestId }, async (tx) => {
    await assertAssetsUsable(tx, actor, input.assetIds, deps.now());

    let baseVersionId: string | undefined;
    if (input.contentId) {
      const [content] = await tx
        .select()
        .from(contentTable)
        .where(eq(contentTable.id, input.contentId))
        .for("update");
      if (!content || content.ownerId !== actor.userId) {
        throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
      }
      if (!content.currentVersionId) {
        throw new DomainError("CONFLICT", "稿件还没有版本，无法生成候选");
      }
      baseVersionId = content.currentVersionId;
    }

    const catalog = await getEffectiveCatalog(tx);
    const assetRows = await tx
      .select({
        id: assetTable.id,
        kind: assetTable.kind,
        mimeType: assetTable.mimeType,
        storageKey: assetTable.storageKey,
        licenseSource: assetTable.licenseSource,
      })
      .from(assetTable)
      .where(inArray(assetTable.id, input.assetIds));
    const byId = new Map(assetRows.map((r) => [r.id, r]));
    const orderedRows = input.assetIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => r !== undefined);

    const hasVideo = orderedRows.some((r) => r.kind === "video");
    const effectiveFormat: ContentFormat = hasVideo ? "short_video" : input.contentFormat;
    const mediaRefs: StoredMediaRef[] = orderedRows.map((row) => ({
      kind: row.kind === "video" ? "video" : "image",
      mimeType: row.mimeType,
      storageKey: row.storageKey,
    }));

    const prompt = buildAssetDraftPrompt({
      catalog,
      assetDescriptions: orderedRows.map((r) => `${r.kind} (${r.mimeType}): ${r.licenseSource}`),
      contentFormat: effectiveFormat,
      targetPlacement: input.targetPlacement,
      hint: input.hint,
    });

    return {
      promptVersion: ASSET_DRAFT_PROMPT_VERSION,
      input: {
        snapshot: {
          productId: catalog.product.id,
          factVersionId: catalog.factVersion.id,
          contentId: input.contentId,
          baseVersionId,
          initialAssetIds: input.assetIds,
          contentFormat: effectiveFormat,
          targetPlacement: input.targetPlacement,
          idea: input.hint ?? "由 Hydrogen 识别所选授权素材自动生成",
          mediaRefs,
          evidence: [],
        },
        instructions: prompt.instructions,
        prompt: prompt.prompt,
      },
      audit: {
        action: "generation.asset_draft",
        toStatus: "queued",
        metadata: { contentId: input.contentId ?? null, assetCount: input.assetIds.length },
      },
    };
  });
}

/**
 * 采用“修改创作想法”或“看素材写候选”的结果：新建一个待确认版本接替当前版本。
 */
export async function adoptIdeaCandidate(deps: GenerationDeps, actor: Actor, raw: unknown) {
  requireScope(actor, "content:write");
  const input = parseInput(adoptIdeaCandidateInput, raw);
  const { db } = deps;

  await db.transaction(async (tx) => {
    const [content] = await tx
      .select()
      .from(contentTable)
      .where(eq(contentTable.id, input.contentId))
      .for("update");
    if (!content || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    const [job] = await tx
      .select()
      .from(generationJobTable)
      .where(eq(generationJobTable.id, input.jobId))
      .for("update");
    const snapshot = job && isJobInput(job.input) ? job.input.snapshot : null;
    if (
      !job ||
      job.ownerId !== actor.userId ||
      (job.type !== "idea_candidate" && job.type !== "asset_draft") ||
      snapshot?.contentId !== content.id
    ) {
      throw new DomainError("NOT_FOUND", "候选不存在或无权访问");
    }
    if (job.status !== "succeeded") {
      throw new DomainError("INVALID_TRANSITION", "候选还没有生成完成，请等生成结束后再采用");
    }
    if (typeof job.result?.adoptedVersionId === "string") {
      throw new DomainError("CONFLICT", "这份候选已经采用过，请直接编辑当前版本");
    }
    const currentVersionId = content.currentVersionId;
    if (!currentVersionId || snapshot.baseVersionId !== currentVersionId) {
      throw new DomainError("CONFLICT", "候选是基于旧版本生成的，请刷新后重新生成候选");
    }
    if (input.baseVersionId !== currentVersionId) {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新后重新预览");
    }
    const idea = typeof snapshot.idea === "string" ? snapshot.idea : content.creativeIdea;

    const [current] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, currentVersionId));
    if (!current) throw new DomainError("INTERNAL", "当前版本不存在，无法采用候选");
    const parsed = draftOutput.safeParse(job.result);
    if (!parsed.success) throw new DomainError("INTERNAL", "候选内容不完整，无法采用");
    const candidate = parsed.data;
    const nextScript = candidate.videoScript ?? null;
    const nextFormat: ContentFormat = nextScript
      ? "short_video"
      : snapshot.contentFormat === "short_video"
        ? "short_video"
        : current.contentFormat;

    const versionId = randomUUID();
    await tx
      .update(contentVersionTable)
      .set({ status: "superseded" })
      .where(eq(contentVersionTable.id, current.id));
    await tx.insert(contentVersionTable).values({
      id: versionId,
      contentId: content.id,
      versionNo: current.versionNo + 1,
      status: "pending_confirmation",
      sourceType: "ai",
      topic: current.topic,
      title: candidate.title,
      body: candidate.body,
      hashtags: candidate.hashtags,
      factRefs: candidate.factRefs,
      toVerify: candidate.toVerify,
      contentFormat: nextFormat,
      videoScript: nextScript,
      generationJobId: job.id,
      createdBy: actor.userId,
    });

    const overrideAssets = Array.isArray(snapshot.initialAssetIds) ? snapshot.initialAssetIds : null;
    if (overrideAssets && overrideAssets.length > 0) {
      await assertAssetsUsable(tx, actor, overrideAssets, deps.now());
      await tx
        .insert(contentAssetTable)
        .values(overrideAssets.map((assetId, idx) => ({ versionId, assetId, sortOrder: idx })));
    } else {
      const assets = await tx
        .select({ assetId: contentAssetTable.assetId, sortOrder: contentAssetTable.sortOrder })
        .from(contentAssetTable)
        .where(eq(contentAssetTable.versionId, current.id))
        .orderBy(asc(contentAssetTable.sortOrder));
      if (assets.length > 0) {
        await tx
          .insert(contentAssetTable)
          .values(assets.map((asset) => ({ versionId, assetId: asset.assetId, sortOrder: asset.sortOrder })));
      }
    }
    await tx
      .update(contentTable)
      .set({ currentVersionId: versionId, creativeIdea: idea ?? null, updatedAt: deps.now() })
      .where(eq(contentTable.id, content.id));
    await tx
      .update(generationJobTable)
      .set({ result: { ...job.result, adoptedVersionId: versionId } })
      .where(eq(generationJobTable.id, job.id));
    await pauseUnpublishedTasksForVersion(tx, current.id, actor, "已采用新的 AI 候选内容，旧确认失效");
    await refreshContentDisplay(tx, content.id);
    await writeAudit(tx, {
      actor,
      objectType: "content_version",
      objectId: versionId,
      action: "version.create",
      fromStatus: current.status,
      toStatus: "pending_confirmation",
      metadata: { supersedes: current.id, generationJobId: job.id },
    });
  });

  return getContentDetail(db, actor, input.contentId);
}

/** 稿件还没有分镜脚本但员工直接点击合成视频时，按当前英文标题和正文自动拆出 3 镜稳妥分镜。 */
function fallbackScriptFromText(title: string, body: string): VideoScript {
  const sentences = body
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 0);
  const hook = (title.trim() || sentences[0] || "Discover AIGUTTA").slice(0, 80);
  const middle = (sentences[1] || sentences[0] || body).slice(0, 80);
  const ending = (sentences[2] || "Designed for effortless everyday moments.").slice(0, 80);
  return {
    hookLine: hook,
    bgmStyle: "轻快现代电子节拍，卡点切换画面",
    ctaLine: "Tap link to get the official app",
    scenes: [
      {
        index: 1,
        durationSec: 3,
        shotDescription: "产品主体特写开场，突出核心外观卖点",
        overlayText: hook.slice(0, 70),
        voiceover: sentences[0]?.slice(0, 180) ?? hook,
      },
      {
        index: 2,
        durationSec: 4,
        shotDescription: "日常佩戴与使用场景展示，体现便携与核心体验",
        overlayText: middle.slice(0, 70),
        voiceover: sentences[1]?.slice(0, 180) ?? middle,
      },
      {
        index: 3,
        durationSec: 3,
        shotDescription: "品牌收尾定格并引导点击链接下载体验",
        overlayText: ending.slice(0, 70),
        voiceover: "Tap the link to explore more.",
      },
    ],
  };
}

interface SourceImageRow {
  id: string;
  serial: number;
  kind: string;
  storageKey: string;
  mimeType: string;
  licenseType: "long_term" | "dated";
  licenseValidUntil: Date | null;
}

/** 计算合成成片继承的授权：任一源图片为有期限授权时，成片自动继承最早到期日，绝不违规放大授权期限。 */
function deriveInheritedLicense(sources: SourceImageRow[]): {
  licenseSource: string;
  licenseType: "long_term" | "dated";
  licenseValidUntil: Date | null;
} {
  let earliestUntil: Date | null = null;
  for (const src of sources) {
    if (src.licenseType === "dated" && src.licenseValidUntil) {
      if (!earliestUntil || src.licenseValidUntil < earliestUntil) {
        earliestUntil = src.licenseValidUntil;
      }
    }
  }
  const refs = sources.map((s) => `#${s.serial}`).join("、");
  return {
    licenseSource: `Hydrogen 分镜合成短视频（基于授权素材 ${refs}）`,
    licenseType: earliestUntil ? "dated" : "long_term",
    licenseValidUntil: earliestUntil,
  };
}

export interface SynthesizeVideoResult {
  content: ContentDetail;
  videoAsset: UploadedAsset;
}

/**
 * 基于稿件分镜脚本与已获授权的产品图片，一键合成 9:16 竖屏推广短视频（MP4）：
 * - 按 requestId 幂等：重复提交返回同一份视频素材与最新稿件详情；
 * - 严格只允许使用授权素材库中的图片，自动继承最短许可有效期；
 * - 合成后的 MP4 挂入新建立的“待确认”版本，必须经有发帖资格的员工核验后才能发布。
 */
export async function synthesizeContentVideo(
  deps: GenerationDeps,
  actor: Actor,
  raw: unknown,
): Promise<SynthesizeVideoResult> {
  requireScope(actor, "content:write");
  const input = parseInput(synthesizeVideoInput, raw);
  const { db, assetStore } = deps;
  if (!assetStore) {
    throw new DomainError("INTERNAL", "服务端尚未配置文件存储，暂时不能合成视频");
  }

  const assetViewCols = {
    id: assetTable.id,
    serial: assetTable.serial,
    kind: assetTable.kind,
    storageKey: assetTable.storageKey,
    url: assetTable.url,
    mimeType: assetTable.mimeType,
    width: assetTable.width,
    height: assetTable.height,
    licenseSource: assetTable.licenseSource,
    licenseType: assetTable.licenseType,
    licenseValidUntil: assetTable.licenseValidUntil,
    purpose: assetTable.purpose,
  };

  // 幂等检查：同一个 requestId 已经合成过时直接返回该视频与稿件
  const [existingVideo] = await db
    .select(assetViewCols)
    .from(assetTable)
    .where(and(eq(assetTable.requestId, input.requestId), eq(assetTable.ownerId, actor.userId)))
    .limit(1);
  if (existingVideo) {
    return {
      content: await getContentDetail(db, actor, input.contentId),
      videoAsset: existingVideo,
    };
  }

  // 事务前准备：校验稿件归属、版本一致性与源授权图片
  const prep = await db.transaction(async (tx) => {
    const [content] = await tx.select().from(contentTable).where(eq(contentTable.id, input.contentId));
    if (!content || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    if (!content.currentVersionId || content.currentVersionId !== input.baseVersionId) {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新页面后再合成视频");
    }
    const [version] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, content.currentVersionId));
    if (!version) throw new DomainError("INTERNAL", "当前版本不存在");

    let candidateIds = input.imageAssetIds?.length ? [...input.imageAssetIds] : [];
    if (candidateIds.length === 0) {
      const attached = await loadVersionAssets(tx, version.id);
      candidateIds = attached.filter((a) => a.kind !== "video").map((a) => a.id);
    }
    if (candidateIds.length === 0) {
      const presets = await tx
        .select({ id: assetTable.id })
        .from(assetTable)
        .where(and(eq(assetTable.status, "active"), isNull(assetTable.ownerId), eq(assetTable.kind, "image")))
        .orderBy(asc(assetTable.serial))
        .limit(3);
      candidateIds = presets.map((p) => p.id);
    }
    if (candidateIds.length === 0) {
      throw new DomainError("VALIDATION", "请先上传或选择至少 1 张已获授权的产品图片用于合成短视频");
    }

    await assertAssetsUsable(tx, actor, candidateIds, deps.now());
    const rows = await tx
      .select({
        id: assetTable.id,
        serial: assetTable.serial,
        kind: assetTable.kind,
        storageKey: assetTable.storageKey,
        mimeType: assetTable.mimeType,
        licenseType: assetTable.licenseType,
        licenseValidUntil: assetTable.licenseValidUntil,
      })
      .from(assetTable)
      .where(inArray(assetTable.id, candidateIds));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const sourceRows = candidateIds
      .map((id) => byId.get(id))
      .filter((r): r is SourceImageRow => r !== undefined);
    if (sourceRows.some((r) => r.kind === "video")) {
      throw new DomainError("VALIDATION", "合成画面的底图只能选择授权图片，不能用视频充当底图");
    }

    const catalog = await getEffectiveCatalog(tx);
    const script =
      input.videoScript ?? version.videoScript ?? fallbackScriptFromText(version.title, version.body);
    return { catalog, version, sourceRows, script };
  });

  // 读取授权底图字节并在数据库事务外运行视频合成，避免长时间占用数据库连接
  const sourceImages: Array<{ mimeType: string; data: Uint8Array }> = [];
  for (const src of prep.sourceRows) {
    const file = await assetStore.open(src.storageKey);
    if (!file || file.size <= 0) {
      throw new DomainError(
        "VALIDATION",
        `无法读取授权图片 #${src.serial} 的文件内容，请重新上传或换一张图片`,
      );
    }
    const bytes = await file.read({ start: 0, end: file.size - 1 });
    sourceImages.push({ mimeType: src.mimeType, data: bytes });
  }

  const synthesizer = deps.videoSynthesizer ?? defaultVideoSynthesizer;
  const synthesized = await synthesizer({
    brandName: prep.catalog.brand.name,
    productName: prep.catalog.product.name,
    title: prep.version.title,
    script: prep.script,
    images: sourceImages,
  });

  if (!matchesVideoMime(synthesized.data, "video/mp4")) {
    throw new DomainError("INTERNAL", "合成产物不是有效的 MP4 视频格式");
  }

  const storageKey = `generated/${input.requestId}.mp4`;
  const url = await assetStore.put(storageKey, synthesized.data, "video/mp4");
  const license = deriveInheritedLicense(prep.sourceRows);

  try {
    const videoAsset = await db.transaction(async (tx) => {
      const [already] = await tx
        .select(assetViewCols)
        .from(assetTable)
        .where(and(eq(assetTable.requestId, input.requestId), eq(assetTable.ownerId, actor.userId)))
        .limit(1);
      if (already) return already;

      const [content] = await tx
        .select()
        .from(contentTable)
        .where(eq(contentTable.id, input.contentId))
        .for("update");
      if (!content || content.ownerId !== actor.userId) {
        throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
      }
      if (!content.currentVersionId || content.currentVersionId !== input.baseVersionId) {
        throw new DomainError("CONFLICT", "合成期间稿件已被修改，请刷新后重试");
      }
      const [current] = await tx
        .select()
        .from(contentVersionTable)
        .where(eq(contentVersionTable.id, content.currentVersionId));
      if (!current) throw new DomainError("INTERNAL", "当前版本不存在");

      const [createdAsset] = await tx
        .insert(assetTable)
        .values({
          brandId: prep.catalog.brand.id,
          productId: prep.catalog.product.id,
          kind: "video",
          ownerId: actor.userId,
          storageKey,
          url,
          mimeType: "video/mp4",
          bytes: synthesized.data.byteLength,
          width: synthesized.width,
          height: synthesized.height,
          licenseSource: license.licenseSource,
          licenseType: license.licenseType,
          licenseValidUntil: license.licenseValidUntil,
          purpose: ASSET_PURPOSE,
          createdBy: actor.userId,
          requestId: input.requestId,
        })
        .returning(assetViewCols);
      if (!createdAsset) throw new DomainError("INTERNAL", "合成视频入库失败");

      const nextVersionId = randomUUID();
      await tx
        .update(contentVersionTable)
        .set({ status: "superseded" })
        .where(eq(contentVersionTable.id, current.id));
      await tx.insert(contentVersionTable).values({
        id: nextVersionId,
        contentId: content.id,
        versionNo: current.versionNo + 1,
        // AI 分镜合成成片进入稿件后按待确认版本把关，必须由有发帖资格的员工核验确认后才能发布
        status: "pending_confirmation",
        sourceType: current.sourceType,
        topic: current.topic,
        title: current.title,
        body: current.body,
        hashtags: current.hashtags,
        factRefs: current.factRefs,
        toVerify: current.toVerify,
        contentFormat: "short_video",
        videoScript: prep.script,
        createdBy: actor.userId,
      });
      await tx.insert(contentAssetTable).values({
        versionId: nextVersionId,
        assetId: createdAsset.id,
        sortOrder: 0,
      });
      await tx
        .update(contentTable)
        .set({ currentVersionId: nextVersionId, updatedAt: deps.now() })
        .where(eq(contentTable.id, content.id));
      await pauseUnpublishedTasksForVersion(tx, current.id, actor, "已合成并挂载新短视频成片，旧确认失效");
      await refreshContentDisplay(tx, content.id);
      await writeAudit(tx, {
        actor,
        objectType: "asset",
        objectId: createdAsset.id,
        action: "asset.synthesize_video",
        requestId: input.requestId,
        metadata: {
          contentId: content.id,
          versionId: nextVersionId,
          bytes: synthesized.data.byteLength,
          durationSec: synthesized.durationSec,
          sourceAssetIds: prep.sourceRows.map((s) => s.id),
        },
      });
      return createdAsset;
    });

    return {
      content: await getContentDetail(db, actor, input.contentId),
      videoAsset,
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [winner] = await db
        .select(assetViewCols)
        .from(assetTable)
        .where(and(eq(assetTable.requestId, input.requestId), eq(assetTable.ownerId, actor.userId)))
        .limit(1);
      if (winner) {
        return {
          content: await getContentDetail(db, actor, input.contentId),
          videoAsset: winner,
        };
      }
    }
    throw error;
  }
}

/** 本人查看任务进度。 */
export async function getJob(deps: GenerationDeps, actor: Actor, jobId: string): Promise<GenerationJobView> {
  requireScope(actor, "content:read");
  const [job] = await deps.db.select().from(generationJobTable).where(eq(generationJobTable.id, jobId));
  if (!job || job.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
  return toView(deps.db, await reapStaleJob(deps.db, job, deps.now()));
}

async function todayRows(
  db: Db,
  ownerId: string,
  window: { start: Date; end: Date },
  type?: GenerationType,
): Promise<JobRow[]> {
  return db
    .select()
    .from(generationJobTable)
    .where(
      and(
        eq(generationJobTable.ownerId, ownerId),
        gte(generationJobTable.createdAt, window.start),
        lt(generationJobTable.createdAt, window.end),
        type ? eq(generationJobTable.type, type) : undefined,
      ),
    )
    .orderBy(asc(generationJobTable.serial));
}

const stillRunning = (job: GenerationJobView): boolean => job.status === "queued" || job.status === "running";

/** 首页“AI 创建”跟踪的任务：只含建稿与选题任务，不把某篇爆款拆解或单稿诊断混进首页弹窗。 */
export async function listTodayJobs(deps: GenerationDeps, actor: Actor): Promise<GenerationJobView[]> {
  requireScope(actor, "content:read");
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()));
  const homeTypes = new Set<GenerationType>(["topic", "draft", "idea_draft"]);
  const pending: GenerationJobView[] = [];
  for (const row of rows) {
    if (!homeTypes.has(row.type)) continue;
    const job = await toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
    const openTopics =
      job.type === "topic" &&
      job.status === "succeeded" &&
      job.candidates.some((candidate) => candidate.status === "proposed");
    if (stillRunning(job) || job.status === "failed" || openTopics) pending.push(job);
  }
  return pending;
}

/** 某篇稿件当天还没处理完的“修改想法”或“看素材写候选”任务。 */
export async function candidateJobFor(
  deps: GenerationDeps,
  actor: Actor,
  contentId: string,
): Promise<GenerationJobView | null> {
  requireScope(actor, "content:read");
  const [content] = await deps.db
    .select({ ownerId: contentTable.ownerId, currentVersionId: contentTable.currentVersionId })
    .from(contentTable)
    .where(eq(contentTable.id, contentId));
  if (!content || content.ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
  }
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()));
  for (const row of rows.reverse()) {
    if (row.type !== "idea_candidate" && row.type !== "asset_draft") continue;
    const snapshot = isJobInput(row.input) ? row.input.snapshot : null;
    if (snapshot?.contentId !== contentId) continue;
    if (row.status === "succeeded") {
      const adopted = typeof row.result?.adoptedVersionId === "string";
      if (adopted || snapshot.baseVersionId !== content.currentVersionId) continue;
    }
    return toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
  }
  return null;
}

/** 某条爆款帖子当天正在进行中或失败待重试的 Hydrogen 拆解任务。 */
export async function viralBreakdownJobFor(
  deps: GenerationDeps,
  actor: Actor,
  postId: string,
): Promise<GenerationJobView | null> {
  requireScope(actor, "viral:read");
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()), "viral_breakdown");
  for (const row of rows.reverse()) {
    const snapshot = isJobInput(row.input) ? row.input.snapshot : null;
    if (snapshot?.postId !== postId) continue;
    if (row.status === "succeeded") return null;
    return toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
  }
  return null;
}

/** 某条爆款帖子当天正在进行中或失败待重试的 Hydrogen 评论洞察任务。 */
export async function viralCommentInsightJobFor(
  deps: GenerationDeps,
  actor: Actor,
  postId: string,
): Promise<GenerationJobView | null> {
  requireScope(actor, "viral:read");
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()), "viral_comment_insight");
  for (const row of rows.reverse()) {
    const snapshot = isJobInput(row.input) ? row.input.snapshot : null;
    if (snapshot?.postId !== postId) continue;
    if (row.status === "succeeded") return null;
    return toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
  }
  return null;
}

/** 某篇稿件当天正在进行中或失败待重试的 Hydrogen 诊断建议任务。 */
export async function contentAdviceJobFor(
  deps: GenerationDeps,
  actor: Actor,
  contentId: string,
): Promise<GenerationJobView | null> {
  requireScope(actor, "content:read");
  const [content] = await deps.db
    .select({ ownerId: contentTable.ownerId })
    .from(contentTable)
    .where(eq(contentTable.id, contentId));
  if (!content || content.ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
  }
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()), "content_advice");
  for (const row of rows.reverse()) {
    const snapshot = isJobInput(row.input) ? row.input.snapshot : null;
    if (snapshot?.contentId !== contentId) continue;
    if (row.status === "succeeded") return null;
    return toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
  }
  return null;
}

/** 失败后重试：沿用原业务请求与输入，新增一次尝试，不重复扣配额。 */
export async function retryJob(
  deps: GenerationDeps,
  actor: Actor,
  jobId: string,
): Promise<GenerationJobView> {
  requireScope(actor, "generation:request");
  const [job] = await deps.db.select().from(generationJobTable).where(eq(generationJobTable.id, jobId));
  if (!job || job.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
  const current = await reapStaleJob(deps.db, job, deps.now());
  if (current.status !== "failed") {
    throw new DomainError("INVALID_TRANSITION", "只有失败的任务可以重试");
  }

  await deps.db.transaction(async (tx) => {
    const requeued = await tx
      .update(generationJobTable)
      .set({ status: "queued", finishedAt: null })
      .where(and(eq(generationJobTable.id, job.id), eq(generationJobTable.status, "failed")))
      .returning({ id: generationJobTable.id });
    if (requeued.length === 0) throw new DomainError("CONFLICT", "任务状态刚被改变，请刷新后重试");
    await writeAudit(tx, {
      actor,
      objectType: "generation_job",
      objectId: job.id,
      action: "generation.retry",
      fromStatus: "failed",
      toStatus: "queued",
    });
  });

  await enqueue(deps, job.id);
  return toView(deps.db, (await findJobById(deps.db, job.id)) as JobRow);
}

async function findJobById(db: Db, jobId: string): Promise<JobRow | null> {
  const [job] = await db.select().from(generationJobTable).where(eq(generationJobTable.id, jobId));
  return job ?? null;
}

async function persistSuccess(
  deps: GenerationDeps,
  job: JobRow,
  attempt: number,
  write: (tx: Tx) => Promise<Record<string, unknown>>,
  usage: LlmResult<unknown>,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(generationJobTable)
      .where(eq(generationJobTable.id, job.id))
      .for("update");
    if (locked?.status !== "running" || locked.attempt !== attempt) return;

    const result = await write(tx);
    await tx
      .update(generationJobTable)
      .set({
        status: "succeeded",
        finishedAt: deps.now(),
        result,
        contentId: typeof result.contentId === "string" ? result.contentId : null,
        model: usage.model,
      })
      .where(eq(generationJobTable.id, job.id));
    await tx.insert(llmUsageTable).values({
      generationJobId: job.id,
      attempt,
      providerRequestId: usage.providerRequestId,
      model: usage.model,
      inputTokens: usage.usage.inputTokens ?? null,
      outputTokens: usage.usage.outputTokens ?? null,
      durationMs: usage.durationMs,
      status: "succeeded",
    });
    await writeAudit(tx, {
      actor: workerActor(job.ownerId),
      objectType: "generation_job",
      objectId: job.id,
      action: "generation.succeeded",
      fromStatus: "running",
      toStatus: "succeeded",
      metadata: { attempt, model: usage.model, contentId: result.contentId ?? null },
    });
  });
}

async function persistTopicCandidates(tx: Tx, job: JobRow, input: JobInput, output: TopicCandidatesOutput) {
  const snapshot = input.snapshot;
  const rows = await tx
    .insert(topicCandidateTable)
    .values(
      output.candidates.map((candidate) => ({
        id: randomUUID(),
        ownerId: job.ownerId,
        productId: snapshot.productId,
        topic: candidate.topic,
        reason: candidate.reason,
        keywords: candidate.keywords,
        evidence: snapshot.evidence,
        inputSnapshot: { ...snapshot },
        generationJobId: job.id,
      })),
    )
    .returning({ id: topicCandidateTable.id });
  return { candidateIds: rows.map((row) => row.id) };
}

async function persistDraft(
  tx: Tx,
  job: JobRow,
  input: JobInput,
  output: DraftOutput,
  synthesizedVideoAssetId?: string | null,
) {
  const snapshot = input.snapshot;
  const [product] = await tx
    .select({ brandId: productTable.brandId })
    .from(productTable)
    .where(eq(productTable.id, snapshot.productId));
  if (!product) throw new DomainError("INTERNAL", "产品不存在，无法建立稿件");

  const contentId = randomUUID();
  const versionId = randomUUID();
  const contentFormat: ContentFormat =
    output.videoScript || snapshot.contentFormat === "short_video" ? "short_video" : "image_post";

  await tx.insert(contentTable).values({
    id: contentId,
    projectId: "AIGUTTA",
    brandId: product.brandId,
    productId: snapshot.productId,
    ownerId: job.ownerId,
    createdBy: job.ownerId,
    sourceType: "ai",
    currentVersionId: versionId,
    topicCandidateId: job.topicCandidateId,
    creativeIdea: typeof snapshot.idea === "string" ? snapshot.idea : null,
  });
  await tx.insert(contentVersionTable).values({
    id: versionId,
    contentId,
    versionNo: 1,
    status: "pending_confirmation",
    sourceType: "ai",
    topic: snapshot.topic ?? "",
    title: output.title,
    body: output.body,
    hashtags: output.hashtags,
    factRefs: output.factRefs,
    toVerify: output.toVerify,
    contentFormat,
    videoScript: output.videoScript ?? null,
    generationJobId: job.id,
    createdBy: job.ownerId,
  });

  const attachIds = synthesizedVideoAssetId
    ? [synthesizedVideoAssetId]
    : Array.isArray(snapshot.initialAssetIds)
      ? snapshot.initialAssetIds
      : [];
  if (attachIds.length > 0) {
    await tx
      .insert(contentAssetTable)
      .values(attachIds.map((assetId, idx) => ({ versionId, assetId, sortOrder: idx })));
  }

  await refreshContentDisplay(tx, contentId);
  await writeAudit(tx, {
    actor: workerActor(job.ownerId),
    objectType: "content",
    objectId: contentId,
    action: "content.create_from_job",
    toStatus: "pending_confirmation",
    metadata: {
      generationJobId: job.id,
      topicCandidateId: job.topicCandidateId ?? null,
      contentFormat,
      synthesizedVideoAssetId: synthesizedVideoAssetId ?? null,
    },
  });
  return { contentId, versionId, synthesizedVideoAssetId: synthesizedVideoAssetId ?? null };
}

/** 若短视频成稿请求勾选了自动合成 MP4，在后台任务内顺带完成授权图合成入库，失败不丢文稿。 */
async function tryAutoSynthesizeForJob(
  deps: GenerationDeps,
  job: JobRow,
  input: JobInput,
  output: DraftOutput,
): Promise<string | null> {
  const sourceIds = input.snapshot.synthesizeWithAssetIds;
  if (!deps.assetStore || !Array.isArray(sourceIds) || sourceIds.length === 0) return null;
  try {
    const rows = await deps.db
      .select({
        id: assetTable.id,
        serial: assetTable.serial,
        kind: assetTable.kind,
        storageKey: assetTable.storageKey,
        mimeType: assetTable.mimeType,
        licenseType: assetTable.licenseType,
        licenseValidUntil: assetTable.licenseValidUntil,
        brandId: assetTable.brandId,
        productId: assetTable.productId,
      })
      .from(assetTable)
      .where(and(inArray(assetTable.id, sourceIds), eq(assetTable.status, "active")));
    const imageRows = rows.filter((r) => r.kind === "image");
    if (imageRows.length === 0) return null;

    const images: Array<{ mimeType: string; data: Uint8Array }> = [];
    for (const src of imageRows) {
      const file = await deps.assetStore.open(src.storageKey);
      if (!file || file.size <= 0) continue;
      images.push({ mimeType: src.mimeType, data: await file.read({ start: 0, end: file.size - 1 }) });
    }
    if (images.length === 0) return null;

    const catalog = await deps.db.transaction((tx) => getEffectiveCatalog(tx));
    const script = output.videoScript ?? fallbackScriptFromText(output.title, output.body);
    const synthesizer = deps.videoSynthesizer ?? defaultVideoSynthesizer;
    const synthesized = await synthesizer({
      brandName: catalog.brand.name,
      productName: catalog.product.name,
      title: output.title,
      script,
      images,
    });
    if (!matchesVideoMime(synthesized.data, "video/mp4")) return null;

    const storageKey = `generated/job-${job.id}.mp4`;
    const url = await deps.assetStore.put(storageKey, synthesized.data, "video/mp4");
    const license = deriveInheritedLicense(imageRows);
    const [inserted] = await deps.db
      .insert(assetTable)
      .values({
        brandId: catalog.brand.id,
        productId: catalog.product.id,
        kind: "video",
        ownerId: job.ownerId,
        storageKey,
        url,
        mimeType: "video/mp4",
        bytes: synthesized.data.byteLength,
        width: synthesized.width,
        height: synthesized.height,
        licenseSource: license.licenseSource,
        licenseType: license.licenseType,
        licenseValidUntil: license.licenseValidUntil,
        purpose: ASSET_PURPOSE,
        createdBy: job.ownerId,
      })
      .returning({ id: assetTable.id });
    return inserted?.id ?? null;
  } catch (error) {
    console.error(`[生成任务] ${job.id} 自动合成短视频失败，保留文案与分镜稿件`, error);
    return null;
  }
}

/** 后台进程的入口：认领并执行一个生成任务。 */
export async function runGenerationJob(deps: GenerationDeps, jobId: string): Promise<void> {
  const { db, now } = deps;

  const claim = await db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(generationJobTable)
      .where(eq(generationJobTable.id, jobId))
      .for("update");
    if (!job) return { kind: "missing" as const };
    if (job.status === "succeeded" || job.status === "cancelled" || job.status === "failed") {
      return { kind: "done" as const };
    }
    if (job.status === "running") {
      const elapsed = job.startedAt !== null ? now().getTime() - job.startedAt.getTime() : 0;
      const stale = elapsed >= (await staleAfterMs(db));
      if (!stale) return { kind: "busy" as const };
    }
    const attempt = job.attempt + 1;
    await tx
      .update(generationJobTable)
      .set({ status: "running", attempt, startedAt: now(), error: null })
      .where(eq(generationJobTable.id, job.id));
    return { kind: "claimed" as const, job: { ...job, attempt }, attempt };
  });

  if (claim.kind !== "claimed") return;
  const { job, attempt } = claim;

  const input: unknown = job.input;
  if (!isJobInput(input)) {
    await failJob(deps, job.id, attempt, { code: "LLM_BAD_OUTPUT", message: "任务输入损坏，无法执行" });
    return;
  }

  const startedAt = Date.now();
  try {
    const llm = await gatewayFor(deps);
    const media = await loadMultimodalFiles(deps.assetStore, input.snapshot.mediaRefs);

    if (job.type === "topic") {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: topicCandidatesOutput,
        temperature: 0.8,
      });
      await persistSuccess(
        deps,
        job,
        attempt,
        (tx) => persistTopicCandidates(tx, job, input, result.output),
        { ...result, durationMs: Date.now() - startedAt },
      );
    } else if (job.type === "viral_breakdown") {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: viralBreakdownAiOutput,
        temperature: 0.4,
        media,
      });
      const postId = input.snapshot.postId;
      await persistSuccess(
        deps,
        job,
        attempt,
        async (tx) => {
          if (typeof postId === "string" && postId) {
            const stamp = deps.now();
            await tx
              .insert(viralBreakdownTable)
              .values({
                postId,
                ownerId: job.ownerId,
                ...result.output,
                analyzedByModel: result.model,
                createdAt: stamp,
                updatedAt: stamp,
              })
              .onConflictDoUpdate({
                target: [viralBreakdownTable.postId, viralBreakdownTable.ownerId],
                set: {
                  ...result.output,
                  analyzedByModel: result.model,
                  updatedAt: stamp,
                },
              });
          }
          return { ...result.output, postId: postId ?? null };
        },
        { ...result, durationMs: Date.now() - startedAt },
      );
    } else if (job.type === "viral_comment_insight") {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: viralCommentInsightSchema,
        temperature: 0.4,
      });
      const postId = input.snapshot.postId;
      const instruction =
        typeof input.snapshot.commentInstruction === "string" ? input.snapshot.commentInstruction : "";
      const analyzedAt = deps.now().toISOString();
      const insightPayload = {
        ...result.output,
        instruction,
        model: result.model,
        analyzedAt,
      };
      await persistSuccess(
        deps,
        job,
        attempt,
        async (tx) => {
          if (typeof postId === "string" && postId) {
            const stamp = deps.now();
            await tx
              .insert(viralBreakdownTable)
              .values({
                postId,
                ownerId: job.ownerId,
                commentInsight: insightPayload,
                createdAt: stamp,
                updatedAt: stamp,
              })
              .onConflictDoUpdate({
                target: [viralBreakdownTable.postId, viralBreakdownTable.ownerId],
                set: {
                  commentInsight: insightPayload,
                  updatedAt: stamp,
                },
              });
          }
          return { ...insightPayload, postId: postId ?? null };
        },
        { ...result, durationMs: Date.now() - startedAt },
      );
    } else if (job.type === "content_advice") {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: contentAdviceSchema,
        temperature: 0.4,
        media,
      });
      const baseVersionId = input.snapshot.baseVersionId;
      const analyzedAt = deps.now().toISOString();
      const advicePayload = { ...result.output, model: result.model, analyzedAt };
      await persistSuccess(
        deps,
        job,
        attempt,
        async (tx) => {
          if (typeof baseVersionId === "string" && baseVersionId) {
            await tx
              .update(contentVersionTable)
              .set({ aiAdvice: advicePayload })
              .where(eq(contentVersionTable.id, baseVersionId));
          }
          return advicePayload;
        },
        { ...result, durationMs: Date.now() - startedAt },
      );
    } else if (
      job.type === "idea_candidate" ||
      (job.type === "asset_draft" && Boolean(input.snapshot.contentId))
    ) {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: draftOutput,
        temperature: 0.7,
        media,
      });
      await persistSuccess(deps, job, attempt, async () => ({ ...result.output }), {
        ...result,
        durationMs: Date.now() - startedAt,
      });
    } else {
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: draftOutput,
        temperature: 0.7,
        media,
      });
      const autoVideoId = await tryAutoSynthesizeForJob(deps, job, input, result.output);
      await persistSuccess(
        deps,
        job,
        attempt,
        (tx) => persistDraft(tx, job, input, result.output, autoVideoId),
        { ...result, durationMs: Date.now() - startedAt },
      );
    }
  } catch (error) {
    if (error instanceof LlmError) {
      await failJob(
        deps,
        job.id,
        attempt,
        { code: error.code, message: error.message },
        Date.now() - startedAt,
      );
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    await failJob(deps, job.id, attempt, {
      code: "LLM_UNAVAILABLE",
      message: `生成过程出现异常，可以重试（${detail}）`,
    });
  }
}

async function failJob(
  deps: GenerationDeps,
  jobId: string,
  attempt: number,
  error: { code: string; message: string },
  durationMs?: number,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const changed = await tx
      .update(generationJobTable)
      .set({ status: "failed", finishedAt: deps.now(), error })
      .where(
        and(
          eq(generationJobTable.id, jobId),
          eq(generationJobTable.status, "running"),
          eq(generationJobTable.attempt, attempt),
        ),
      )
      .returning({
        id: generationJobTable.id,
        ownerId: generationJobTable.ownerId,
        model: generationJobTable.model,
      });
    if (changed.length === 0) return;
    const [job] = changed;
    if (!job) return;
    await tx.insert(llmUsageTable).values({
      generationJobId: jobId,
      attempt,
      model: job.model ?? deps.llm?.model ?? "unknown",
      durationMs: durationMs ?? null,
      status: "failed",
    });
    await writeAudit(tx, {
      actor: workerActor(job.ownerId),
      objectType: "generation_job",
      objectId: jobId,
      action: "generation.failed",
      fromStatus: "running",
      toStatus: "failed",
      reason: error.message,
      metadata: { attempt, code: error.code },
    });
  });
}
