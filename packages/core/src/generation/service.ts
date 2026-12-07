// AI 生成：推荐选题 → 选定选题 → 单篇成稿；或者按创作想法直接成稿、修改想法后预览再采用。
// 幂等靠业务请求 ID；每日配额按上海自然日；任务由后台进程认领执行。
import { randomUUID } from "node:crypto";
import { llmConfig } from "@geo-platform/config";
import {
  contentAssetTable,
  contentTable,
  contentVersionTable,
  type Db,
  generationJobTable,
  llmUsageTable,
  productTable,
  type Tx,
  topicCandidateTable,
} from "@geo-platform/db";
import { createLlmGateway, LlmError, type LlmGateway, type LlmResult } from "@geo-platform/llm";
import {
  acceptTopicInput,
  adoptIdeaCandidateInput,
  businessDayWindow,
  type CandidateStatus,
  DomainError,
  type DraftOutput,
  draftOutput,
  formatCode,
  type GenerationStatus,
  type GenerationType,
  requestIdeaCandidateInput,
  requestIdeaDraftInput,
  requestTopicGenerationInput,
  type TopicCandidatesOutput,
  topicCandidatesOutput,
} from "@geo-platform/shared";
import { and, asc, eq, gte, lt } from "drizzle-orm";
import type { Actor } from "../actor.ts";
import { requireScope, workerActor } from "../actor.ts";
import { type AuditEntry, writeAudit } from "../audit.ts";
import { type AssetStore, getEffectiveCatalog, getSetting, SETTING_KEYS } from "../catalog.ts";
import { refreshContentDisplay } from "../content/display.ts";
import { getContentDetail } from "../content/service.ts";
import { resolveLlmConfig } from "../llm-settings.ts";
import { lockOwner } from "../owner-lock.ts";
import { pauseUnpublishedTasksForVersion } from "../tasks.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import {
  buildDraftPrompt,
  buildIdeaPrompt,
  buildTopicPrompt,
  DRAFT_PROMPT_VERSION,
  IDEA_PROMPT_VERSION,
  TOPIC_PROMPT_VERSION,
} from "./prompts.ts";

export interface Queue {
  enqueue(jobName: string, payload: unknown): Promise<void>;
}

export const GENERATION_JOB_NAME = "generation.run";
export const TOPIC_CANDIDATE_COUNT = 3;
/** 模型调用超时之后，再留这么久让失败状态落库；过了这个点还在“生成中”，就是执行进程失联了。 */
const STALE_GRACE_MS = 60_000;

export interface TopicCandidateView {
  id: string;
  topic: string;
  reason: string;
  keywords: string[];
  status: CandidateStatus;
  createdAt: Date;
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
  /** 选题任务成功后的候选 */
  candidates: TopicCandidateView[];
  /** 请求时填的补充关键词（产品自带的不算）；页面刷新后“确认 AI 候选选题”的说明里要原样显示 */
  extraKeywords: string[];
  /** “修改创作想法”的候选生成成功后的预览；采用之前页面靠它展示“新草稿” */
  preview: IdeaPreview | null;
}

export interface IdeaPreview {
  title: string;
  body: string;
  hashtags: string[];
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
  /** 上传文件的存放处；见 catalog.ts 的 AssetStore */
  assetStore: AssetStore | null;
}

/**
 * 随任务保存的实际输入，重试时原样复用。
 * 用类型别名而不是接口：接口没有隐式索引签名，不能直接写进 jsonb 列。
 */
type JobInput = {
  snapshot: {
    productId: string;
    factVersionId: string;
    topic?: string;
    /** 按想法生成时的创作想法 */
    idea?: string;
    /** 候选是针对哪篇稿件、哪个版本生成的；采用时据此判断候选是否过期 */
    contentId?: string;
    baseVersionId?: string;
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

/** 任务当初用的补充关键词。没有记录、或记录不是预期的形状时按没有处理。 */
function extraKeywordsOf(job: JobRow): string[] {
  const value = isJobInput(job.input) ? job.input.snapshot.extraKeywords : undefined;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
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
    candidates,
    extraKeywords: extraKeywordsOf(job),
    preview: previewOf(job),
  };
}

/** 候选任务成功后留在任务上的预览。结果不是预期的形状时不给预览，而不是让页面拿到半截数据。 */
function previewOf(job: JobRow): IdeaPreview | null {
  if (job.type !== "idea_candidate" || job.status !== "succeeded" || !job.result) return null;
  const { title, body, hashtags } = job.result;
  if (typeof title !== "string" || typeof body !== "string" || !Array.isArray(hashtags)) return null;
  if (!hashtags.every((item) => typeof item === "string")) return null;
  return { title, body, hashtags };
}

/** 本次执行使用的模型网关。 */
async function gatewayFor(deps: GenerationDeps): Promise<LlmGateway> {
  if (deps.llm) return deps.llm;
  return createLlmGateway(await deps.db.transaction((tx) => resolveLlmConfig(tx)));
}

/** 新建任务时记下打算使用的模型，任务列表里展示用。 */
async function plannedModel(deps: GenerationDeps, tx: Tx): Promise<string> {
  return deps.llm?.model ?? (await resolveLlmConfig(tx)).LLM_MODEL;
}

/** 查找业务请求对应的任务。事务内外都可调用。 */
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

/**
 * “生成中”超过多久算执行进程失联：模型调用的超时时间再加一段余量。
 * 本地大模型一次调用可能要好几分钟，这个门槛必须跟着超时走，否则正常的任务会被误判成失联。
 */
async function staleAfterMs(db: Db): Promise<number> {
  return (await db.transaction((tx) => resolveLlmConfig(tx))).LLM_TIMEOUT_MS + STALE_GRACE_MS;
}

/** 执行进程可能在任务中途退出。超时的“生成中”任务记为失败，由本人决定是否重试。 */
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

/** 上限优先取受控后台的配置，其次取环境变量。 */
export async function resolveDailyLimit(tx: Tx): Promise<number> {
  const override = await getSetting<number>(tx, SETTING_KEYS.dailyLimitPerOwner);
  return typeof override === "number" && Number.isInteger(override) && override >= 0
    ? override
    : llmConfig().AI_DAILY_LIMIT_PER_OWNER;
}

/** 某人今日的 AI 请求用量，给页面和 AI 客户端看“还能请求几次”。 */
export interface QuotaView {
  /** 上海自然日，如 2026-12-06 */
  day: string;
  used: number;
  limit: number;
  remaining: number;
}

/**
 * 今日已建立的生成任务数：每扣一次配额多一行，任务成功与否都算。
 * 扣减与展示共用这一个口径，避免页面显示的次数和实际拦截的次数对不上。
 */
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

/** 查询某人今日的用量。只读，不加锁，也不占名额；只能查自己的。 */
export async function getQuota(deps: GenerationDeps, actor: Actor): Promise<QuotaView> {
  return deps.db.transaction(async (tx) => {
    const limit = await resolveDailyLimit(tx);
    const { day, used } = await countTodayJobs(tx, actor.userId, deps.now());
    return { day, used, limit, remaining: Math.max(limit - used, 0) };
  });
}

/**
 * 每人每日请求上限（PRD 5.1）。调用前必须已经持有负责人行的锁。
 * 同一业务请求的重试不经过这里，不会重复扣减。
 */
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

/**
 * 入队只是为了让 worker 尽快拾取，任务本身记在库里。入队失败（队列没接上或短暂不可用）
 * 不影响业务成功：留在“待执行”的任务由 runStaleQueuedJobs 兜底执行。
 */
async function enqueue(deps: GenerationDeps, jobId: string): Promise<void> {
  if (!deps.queue) return;
  try {
    await deps.queue.enqueue(GENERATION_JOB_NAME, { jobId });
  } catch (error) {
    console.error(`[生成任务] ${jobId} 入队失败，等待兜底扫描`, error);
  }
}

/**
 * 兜底扫描：把排队超过一定时间还没开始的任务直接执行。
 * 覆盖两种情况：任务创建后入队失败，或 web 进程没有接上队列。
 * 认领任务时加行锁，所以与队列投递撞上也不会重复生成。
 * 返回本次执行的任务数。
 */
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

/**
 * 引用证据前要有人核对过来源（设计说明 03.02）。勾选框只是界面上的表示，
 * 规则在这里生效：经接口或 AI 客户端提交未经核对的证据同样会被拒绝。
 */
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

/** 建任务之外，每种请求各自不同的部分。 */
interface JobPlan {
  input: JobInput;
  promptVersion: string;
  topicCandidateId?: string;
  audit: Pick<AuditEntry, "action" | "fromStatus" | "toStatus" | "metadata">;
  /** 任务写入后要在同一事务里完成的事，例如把选题标为已采用 */
  afterInsert?: () => Promise<void>;
}

/** 同一业务请求已经建过任务时原样返回；别人的任务查不到。 */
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

/**
 * 建立生成任务的公共流程：先按业务请求复查，再在负责人行锁内二次复查、扣配额、写入。
 * 推荐选题、按选题成稿、按想法成稿和修改想法的候选都走这里，幂等与配额的规则只有一份。
 */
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
      // 持锁后再查一次：并发的重复请求拿到锁时，先到的那一个已经提交。
      // 这一步在配额检查之前，所以达到上限后重试同一个请求仍能拿回原任务。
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
    // 并发重复提交由唯一索引兜底。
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
  // 只有创建任务的那次请求入队：重复请求再入队会让同一任务被投递多次。
  if (outcome.created) await enqueue(deps, job.id);
  return toView(db, job);
}

/** 请求 AI 推荐选题。同一 requestId 重复提交返回同一个任务，不重复扣配额。 */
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

/** 选定一个候选选题并请求生成单篇英文稿。 */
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
    // 成功结果不重复建稿：同一选题已经生成过稿件时不再生成。
    const succeeded = await tx.$count(
      generationJobTable,
      and(eq(generationJobTable.topicCandidateId, candidate.id), eq(generationJobTable.status, "succeeded")),
    );
    if (succeeded > 0) {
      throw new DomainError("CONFLICT", "该选题已经生成过稿件，请直接打开稿件");
    }
    // “拟写选题”里改过的选题优先；候选本身的记录保持原样，便于回查推荐时的依据。
    const topic = input.topic ?? candidate.topic;
    const catalog = await getEffectiveCatalog(tx);
    const prompt = buildDraftPrompt({
      catalog,
      topic,
      reason: candidate.reason,
      keywords: candidate.keywords,
      evidence: candidate.evidence,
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
        metadata: { topicCandidateId: candidate.id },
      },
    };
  });
}

/**
 * 按创作想法直接生成一篇英文稿（交互原型“按想法生成草稿”）。
 * 成稿是“待确认”的 AI 稿，要由员工确认后才能发布（PRD 2.1）。
 */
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
    const evidence = evidenceOf(input, actor);
    const prompt = buildIdeaPrompt({
      catalog,
      idea: input.idea,
      extraKeywords: input.extraKeywords,
      evidence,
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

/** 这一稿当初生成时用的补充关键词与证据；不是按想法生成的稿件没有这些。 */
async function ideaContext(
  tx: Tx,
  versionId: string,
): Promise<{ extraKeywords: string[]; evidence: JobInput["snapshot"]["evidence"] }> {
  const none = { extraKeywords: [], evidence: [] };
  const [version] = await tx
    .select({ generationJobId: contentVersionTable.generationJobId })
    .from(contentVersionTable)
    .where(eq(contentVersionTable.id, versionId));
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
  };
}

/**
 * 修改创作想法：只为预览生成一份候选，不建稿，也不动现有的版本和已选图片
 * （交互原型“修改创作想法”）。只能对自己的稿件操作；别人的稿件与不存在的稿件返回相同结果。
 */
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
    // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
    if (!content || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    const baseVersionId = content.currentVersionId;
    if (!baseVersionId) throw new DomainError("CONFLICT", "稿件还没有内容，不能修改想法");

    const catalog = await getEffectiveCatalog(tx);
    // 沿用这一稿当初的补充关键词和证据，只换想法。
    const context = await ideaContext(tx, baseVersionId);
    const prompt = buildIdeaPrompt({
      catalog,
      idea: input.idea,
      extraKeywords: context.extraKeywords,
      evidence: context.evidence,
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
        metadata: { contentId: content.id, baseVersionId },
      },
    };
  });
}

/**
 * 采用“修改创作想法”的候选：新建一个待确认版本接替当前版本，已选的图片原样带过去，
 * 创作想法换成新的。候选必须已生成完成、针对的就是当前版本，而且没被采用过
 * （设计说明 03.02：迟到结果须校验当前版本）。
 */
export async function adoptIdeaCandidate(deps: GenerationDeps, actor: Actor, raw: unknown) {
  requireScope(actor, "content:write");
  const input = parseInput(adoptIdeaCandidateInput, raw);
  const { db } = deps;

  await db.transaction(async (tx) => {
    // 先锁稿件：与保存、确认发布、采用并发时按稿件串行。
    const [content] = await tx
      .select()
      .from(contentTable)
      .where(eq(contentTable.id, input.contentId))
      .for("update");
    // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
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
      job.type !== "idea_candidate" ||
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
    const idea = snapshot.idea;
    if (typeof idea !== "string") throw new DomainError("INTERNAL", "候选缺少创作想法，无法采用");

    const [current] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, currentVersionId));
    if (!current) throw new DomainError("INTERNAL", "当前版本不存在，无法采用候选");
    const parsed = draftOutput.safeParse(job.result);
    if (!parsed.success) throw new DomainError("INTERNAL", "候选内容不完整，无法采用");
    const candidate = parsed.data;

    const versionId = randomUUID();
    // 已确认或待确认的版本保持不动：新建版本成为当前版本，旧版本转为已替代，与手工保存一致。
    await tx
      .update(contentVersionTable)
      .set({ status: "superseded" })
      .where(eq(contentVersionTable.id, current.id));
    await tx.insert(contentVersionTable).values({
      id: versionId,
      contentId: content.id,
      versionNo: current.versionNo + 1,
      // 采用的稿子是模型写的，所以无论原稿是谁写的，新版本都按 AI 稿对待：先确认，再发布。
      status: "pending_confirmation",
      sourceType: "ai",
      topic: current.topic,
      title: candidate.title,
      body: candidate.body,
      hashtags: candidate.hashtags,
      factRefs: candidate.factRefs,
      toVerify: candidate.toVerify,
      generationJobId: job.id,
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
        .values(assets.map((asset) => ({ versionId, assetId: asset.assetId, sortOrder: asset.sortOrder })));
    }
    await tx
      .update(contentTable)
      .set({ currentVersionId: versionId, creativeIdea: idea, updatedAt: new Date() })
      .where(eq(contentTable.id, content.id));
    // 记下采用到了哪个版本：同一份候选不能再采用第二次。
    await tx
      .update(generationJobTable)
      .set({ result: { ...job.result, adoptedVersionId: versionId } })
      .where(eq(generationJobTable.id, job.id));
    // 内容变了，旧确认失效：暂停旧版本尚未开始的发布任务。
    await pauseUnpublishedTasksForVersion(tx, current.id, actor, "已采用新的创作想法，旧确认失效");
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

/** 本人查看任务进度。 */
export async function getJob(deps: GenerationDeps, actor: Actor, jobId: string): Promise<GenerationJobView> {
  requireScope(actor, "content:read");
  const [job] = await deps.db.select().from(generationJobTable).where(eq(generationJobTable.id, jobId));
  if (!job || job.ownerId !== actor.userId) throw new DomainError("NOT_FOUND", "任务不存在");
  return toView(deps.db, await reapStaleJob(deps.db, job, deps.now()));
}

/** 某人当天的任务，按建立的先后排列。当天与配额同口径：上海自然日。 */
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

/**
 * 某人当天还没处理完的生成任务。
 * 本地模型一次要生成好几分钟，员工很可能中途刷新或离开页面；页面重新打开时据此接着显示
 * “生成中”“待选择”或“生成失败”，不用再花一次配额重新请求。
 * 只留还有后续动作的：排队或生成中的、失败的（可用原请求重试）、推荐出来还有没选的选题。
 * 过了当天就不再翻出来，免得旧失败一直挡着新请求。
 */
export async function listTodayJobs(deps: GenerationDeps, actor: Actor): Promise<GenerationJobView[]> {
  requireScope(actor, "content:read");
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()));
  const pending: GenerationJobView[] = [];
  for (const row of rows) {
    const job = await toView(deps.db, await reapStaleJob(deps.db, row, deps.now()));
    const openTopics =
      job.type === "topic" &&
      job.status === "succeeded" &&
      job.candidates.some((candidate) => candidate.status === "proposed");
    if (stillRunning(job) || job.status === "failed" || openTopics) pending.push(job);
  }
  return pending;
}

/**
 * 这篇稿件当天还没处理完的“修改创作想法”候选，页面刷新后据此接着显示生成中、预览或失败。
 * 只给还能用的：生成结束且没采用过、针对的就是当前版本（基于旧版本的候选采用时也会被拒绝）。
 * 同一篇稿件有多个时取最新的一个。别人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
 */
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
  const rows = await todayRows(deps.db, actor.userId, businessDayWindow(deps.now()), "idea_candidate");
  for (const row of rows.reverse()) {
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

/** 把一次成功的模型调用写入业务记录。持锁复核：只有仍处于本次尝试的任务才写。 */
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

/**
 * 为 AI 稿建立稿件与第一个版本。AI 稿建立后是“待确认”，未经人工确认不得发布。
 * 按想法生成的稿件同时记下创作想法，编辑页据此显示“创作想法”提示条。
 */
async function persistDraft(tx: Tx, job: JobRow, input: JobInput, output: DraftOutput) {
  const snapshot = input.snapshot;
  const [product] = await tx
    .select({ brandId: productTable.brandId })
    .from(productTable)
    .where(eq(productTable.id, snapshot.productId));
  if (!product) throw new DomainError("INTERNAL", "产品不存在，无法建立稿件");

  const contentId = randomUUID();
  const versionId = randomUUID();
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
    generationJobId: job.id,
    createdBy: job.ownerId,
  });
  await refreshContentDisplay(tx, contentId);
  await writeAudit(tx, {
    actor: workerActor(job.ownerId),
    objectType: "content",
    objectId: contentId,
    action: "content.create_from_job",
    toStatus: "pending_confirmation",
    metadata: { generationJobId: job.id, topicCandidateId: job.topicCandidateId ?? null },
  });
  return { contentId, versionId };
}

/**
 * 后台进程的入口：认领并执行一个生成任务。
 * - 已成功或已取消：直接返回，成功结果不重复创建。
 * - 正在生成且未超时：说明别的进程在处理，直接返回。
 * - 已失败：等待本人显式重试，不自动重发。
 */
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
      // 只在确实超过失联门槛时才去读配置，正常执行路径不多这一次查询。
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
    } else if (job.type === "idea_candidate") {
      // 修改想法的候选只留在任务上供预览；员工点了“采用”才写进稿件。
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: draftOutput,
        temperature: 0.7,
      });
      await persistSuccess(deps, job, attempt, async () => ({ ...result.output }), {
        ...result,
        durationMs: Date.now() - startedAt,
      });
    } else {
      // 按选题成稿、按想法成稿：成功后建立稿件。
      const result = await llm.generateStructured({
        instructions: input.instructions,
        prompt: input.prompt,
        schema: draftOutput,
        temperature: 0.7,
      });
      await persistSuccess(deps, job, attempt, (tx) => persistDraft(tx, job, input, result.output), {
        ...result,
        durationMs: Date.now() - startedAt,
      });
    }
  } catch (error) {
    // 任何失败都落成“失败”而不是留在“生成中”，由本人决定是否重试。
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
      // 模型网关可能来自页面配置，这里不在事务里去读；旧任务没有记模型就留空。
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
