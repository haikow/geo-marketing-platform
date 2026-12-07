// SEO 搜索证据与 GEO 回答证据（PRD 3.6；交互原型 05）。
// P0 全部由员工手工登记真实证据：系统不抓取、不推测；没有有效回答就没有提及率（PRD 4.5 MET-AI-01）。
// 只能操作自己的记录；别人的记录和不存在是同一种结果。

import { randomUUID } from "node:crypto";
import {
  contentTable,
  type Db,
  geoNoteTable,
  geoQuestionTable,
  geoQuestionVersionTable,
  geoSampleTable,
  publishTaskTable,
  receiptTable,
  seoEvidenceTable,
  seoQueryTable,
  type Tx,
} from "@geo-platform/db";
import {
  BUSINESS_TIME_ZONE,
  businessDayWindow,
  type DeferSeoRecheckInput,
  DomainError,
  deferSeoRecheckInput,
  type EvidenceLocator,
  evidenceLocatorInput,
  formatCode,
  type GeoMark,
  type GeoSampleStatus,
  parseWallTime,
  type RecheckGeoInput,
  type RecheckSeoInput,
  type RegisterGeoBaselineInput,
  type RegisterSeoBaselineInput,
  recheckGeoInput,
  recheckSeoInput,
  registerGeoBaselineInput,
  registerSeoBaselineInput,
  resolveZonedTime,
  type SaveEvidenceNoteInput,
  type SeoEvidenceKind,
  saveEvidenceNoteInput,
} from "@geo-platform/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { type Actor, assertOwned, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { getEffectiveCatalog } from "../catalog.ts";
import { lockOwner } from "../owner-lock.ts";
import { parseInput } from "../validate.ts";

export type EvidenceScope = "seo" | "geo";

/** 复查状态。SEO 数据未更新时可以标“待复测”。 */
export type SeoRecheckStatus = "not_rechecked" | "pending_recheck" | "rechecked";
/** GEO 最近一次复查的条件与基线不一致时标“不可比”，不计算差值。 */
export type GeoRecheckStatus = "not_rechecked" | "rechecked" | "not_comparable";

interface SampleBase {
  id: string;
  /** baseline / recheck */
  phase: "baseline" | "recheck";
  observedAt: Date;
  evidenceUrl: string | null;
}

export interface SeoSampleView extends SampleBase {
  source: string;
  kind: SeoEvidenceKind;
  evidenceText: string;
  observation: string;
}

export interface GeoSampleView extends SampleBase {
  entry: string;
  entryVersion: string;
  conditions: string;
  answerText: string;
  status: GeoSampleStatus;
  mentioned: GeoMark;
  citations: string[];
}

export interface GeoSummary {
  questionCount: number;
  baselineValid: number;
  baselineMentions: number;
  /** 基线提及率；没有有效回答时为空，页面显示「—」 */
  baselineRate: number | null;
  currentValid: number;
  currentMentions: number;
  currentRate: number | null;
  /** 本期提及率减基线提及率；不可比或哪一期没有有效回答时为空 */
  delta: number | null;
  /** 最近一次复查的条件与基线是否一致 */
  comparable: boolean;
  /** 有效回答太少，只供观察，不能据此下结论 */
  insufficient: boolean;
}

export interface EvidenceExecutionView {
  description: string;
  contentId: string | null;
  contentCode: string | null;
  url: string | null;
  recordedAt: Date;
}

export interface EvidenceNoteView {
  note: string;
  execution: EvidenceExecutionView | null;
}

interface EvidenceBase {
  id: string;
  /** 展示用业务编号，如 GEO-1004 */
  code: string;
  /** 列表“查询 / 问题”一栏 */
  title: string;
  /** 列表“来源 / 入口”一栏 */
  source: string;
  baselineAt: Date;
  note: EvidenceNoteView | null;
}

export interface SeoEvidenceView extends EvidenceBase {
  scope: "seo";
  query: string;
  siteUrl: string;
  kind: SeoEvidenceKind;
  status: SeoRecheckStatus;
  baseline: SeoSampleView;
  rechecks: SeoSampleView[];
  /** 标了“数据未更新 / 待复测”时的原因和下次复查日期 */
  pending: { reason: string; nextRecheckDate: string } | null;
}

export interface GeoEvidenceView extends EvidenceBase {
  scope: "geo";
  question: string;
  status: GeoRecheckStatus;
  baseline: GeoSampleView;
  rechecks: GeoSampleView[];
  summary: GeoSummary;
}

export type EvidenceView = SeoEvidenceView | GeoEvidenceView;

/** “在新选题中引用”一条监测证据时，带给创作入口的内容 */
export interface EvidenceCitation {
  scope: EvidenceScope;
  code: string;
  url: string | null;
  /** 不超过 300 字，正好是证据摘要的上限 */
  summary: string;
}

/**
 * 有效回答少于这个数就只供观察。
 * PRD 3.6.5 以“4 条有效回答、2 条提及”举过一个算得出提及率的例子，P0 先按它。
 */
export const GEO_MIN_VALID_ANSWERS = 4;

type SampleConditions = { entry: string; entryVersion: string; conditions: string };

/** “观察时间（上海）”按上海时间换算成 UTC。上海不实行夏令时，填错格式的时刻直接请员工改。 */
function shanghaiInstant(observedAt: { localDate: string; localTime: string }): Date {
  const wall = parseWallTime(observedAt.localDate, observedAt.localTime);
  const resolved = wall ? resolveZonedTime(BUSINESS_TIME_ZONE, wall) : null;
  if (resolved?.kind !== "unique") {
    throw new DomainError("VALIDATION", "观察时间不是真实存在的时刻，请检查后重新填写");
  }
  return resolved.utc;
}

function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 同口径：联网入口、入口版本和采样条件都要一致，任何一项不同就不计算差值（设计说明 05.03）。 */
function sameConditions(baseline: SampleConditions, sample: SampleConditions): boolean {
  return (
    normalizeText(baseline.entry) === normalizeText(sample.entry) &&
    normalizeText(baseline.entryVersion) === normalizeText(sample.entryVersion) &&
    normalizeText(baseline.conditions) === normalizeText(sample.conditions)
  );
}

/** 提及率：提及了品牌的有效回答占有效回答的比例。没有有效回答时为空，不记成 0。 */
function mentionRate(valid: number, mentions: number): number | null {
  return valid > 0 ? mentions / valid : null;
}

/** 本期减基线；任何一边没有有效回答就不相减。 */
function minusPoints(current: number | null, baseline: number | null): number | null {
  return current === null || baseline === null ? null : current - baseline;
}

function conditionsOf(sample: typeof geoSampleTable.$inferSelect): SampleConditions {
  const conditions = sample.conditions as { text?: unknown; entryVersion?: unknown };
  return {
    entry: sample.entry,
    entryVersion: typeof conditions.entryVersion === "string" ? conditions.entryVersion : "",
    conditions: typeof conditions.text === "string" ? conditions.text : "",
  };
}

function geoSampleView(sample: typeof geoSampleTable.$inferSelect): GeoSampleView {
  const { entry, entryVersion, conditions } = conditionsOf(sample);
  return {
    id: sample.id,
    phase: sample.phase === "baseline" ? "baseline" : "recheck",
    observedAt: sample.sampledAt ?? sample.createdAt,
    evidenceUrl: sample.rawEvidenceUrl,
    entry,
    entryVersion,
    conditions,
    answerText: sample.answerText ?? "",
    status: sample.status,
    mentioned: sample.mentioned,
    citations: sample.citations,
  };
}

function seoSampleView(evidence: typeof seoEvidenceTable.$inferSelect): SeoSampleView {
  const metrics = evidence.metrics as { evidenceText?: unknown; observation?: unknown };
  return {
    id: evidence.id,
    phase: evidence.recheckOfId === null ? "baseline" : "recheck",
    observedAt: evidence.checkedAt,
    evidenceUrl: evidence.screenshotUrl,
    source: evidence.source,
    kind: evidence.kind,
    evidenceText: typeof metrics.evidenceText === "string" ? metrics.evidenceText : "",
    observation: typeof metrics.observation === "string" ? metrics.observation : "",
  };
}

/** 前后样本的汇总。本期取最近一次复查；样本少、不可比或没有有效回答时差值为空。 */
export function summarizeGeo(baseline: GeoSampleView, rechecks: GeoSampleView[]): GeoSummary {
  const latest = rechecks.at(-1) ?? null;
  const baselineValid = baseline.status === "valid" ? 1 : 0;
  const baselineMentions = baselineValid === 1 && baseline.mentioned === "yes" ? 1 : 0;
  const currentValid = latest?.status === "valid" ? 1 : 0;
  const currentMentions = currentValid === 1 && latest?.mentioned === "yes" ? 1 : 0;
  const comparable = latest !== null && sameConditions(baseline, latest);
  const baselineRate = mentionRate(baselineValid, baselineMentions);
  const currentRate = mentionRate(currentValid, currentMentions);
  return {
    questionCount: 1,
    baselineValid,
    baselineMentions,
    baselineRate,
    currentValid,
    currentMentions,
    currentRate,
    delta: comparable ? minusPoints(currentRate, baselineRate) : null,
    comparable,
    insufficient:
      baselineValid < GEO_MIN_VALID_ANSWERS || (latest !== null && currentValid < GEO_MIN_VALID_ANSWERS),
  };
}

async function noteViews(
  tx: Tx,
  scope: EvidenceScope,
  baselineRefs: string[],
): Promise<Map<string, EvidenceNoteView>> {
  const views = new Map<string, EvidenceNoteView>();
  if (baselineRefs.length === 0) return views;
  const notes = await tx
    .select()
    .from(geoNoteTable)
    .where(and(eq(geoNoteTable.scope, scope), inArray(geoNoteTable.baselineRef, baselineRefs)));
  const contentIds = notes.flatMap((note) => (note.linkedContentId ? [note.linkedContentId] : []));
  const contents = await tx
    .select({ id: contentTable.id, serial: contentTable.serial })
    .from(contentTable)
    .where(contentIds.length > 0 ? inArray(contentTable.id, contentIds) : undefined);
  for (const note of notes) {
    const content = contents.find((item) => item.id === note.linkedContentId);
    views.set(note.baselineRef, {
      note: note.note,
      execution: note.executionEvidence
        ? {
            description: note.executionEvidence,
            contentId: note.linkedContentId,
            contentCode: content ? formatCode("CT", content.serial) : null,
            url: note.linkedPostUrl,
            recordedAt: note.updatedAt,
          }
        : null,
    });
  }
  return views;
}

type SeoQueryRow = typeof seoQueryTable.$inferSelect;
type SeoEvidenceRow = typeof seoEvidenceTable.$inferSelect;

/**
 * evidences 按登记先后排列。本期取最近登记的那一条：两次复查的观察时间可能相同，
 * 按时间排分不出先后，登记先后才是确定的。
 */
function seoEvidenceView(
  query: SeoQueryRow,
  evidences: SeoEvidenceRow[],
  note: EvidenceNoteView | null,
): SeoEvidenceView {
  // 最先登记的那条是基线，之后登记的都指向它。
  const baselineRow = evidences.find((item) => item.recheckOfId === null) ?? evidences[0];
  if (!baselineRow) throw new DomainError("INTERNAL", "搜索证据缺少基线记录");
  const baseline = seoSampleView(baselineRow);
  const rechecks = evidences.filter((item) => item.recheckOfId !== null).map(seoSampleView);
  const status: SeoRecheckStatus =
    baselineRow.status === "pending_recheck" || baselineRow.status === "rechecked"
      ? baselineRow.status
      : "not_rechecked";
  return {
    scope: "seo",
    id: query.id,
    code: formatCode("SEO", query.serial),
    title: query.queryText,
    source: baselineRow.source,
    baselineAt: baseline.observedAt,
    query: query.queryText,
    siteUrl: query.siteUrl,
    kind: baselineRow.kind,
    status,
    baseline,
    rechecks,
    pending:
      status === "pending_recheck" && baselineRow.recheckReason && baselineRow.nextRecheckDate
        ? { reason: baselineRow.recheckReason, nextRecheckDate: baselineRow.nextRecheckDate }
        : null,
    note,
  };
}

async function loadSeoEvidence(tx: Tx, actor: Actor, ids?: string[]): Promise<SeoEvidenceView[]> {
  const queries = await tx
    .select()
    .from(seoQueryTable)
    .where(ids ? inArray(seoQueryTable.id, ids) : eq(seoQueryTable.ownerId, actor.userId))
    .orderBy(desc(seoQueryTable.createdAt));
  // 只看得到自己的记录；按编号取别人的记录时和不存在是同一种结果。
  const own = queries.filter((query) => query.ownerId === actor.userId);
  if (own.length === 0) return [];
  const evidences = await tx
    .select()
    .from(seoEvidenceTable)
    .where(
      inArray(
        seoEvidenceTable.queryId,
        own.map((query) => query.id),
      ),
    )
    .orderBy(asc(seoEvidenceTable.createdAt), asc(seoEvidenceTable.id));
  const notes = await noteViews(
    tx,
    "seo",
    own.map((query) => query.id),
  );
  return own.map((query) =>
    seoEvidenceView(
      query,
      evidences.filter((item) => item.queryId === query.id),
      notes.get(query.id) ?? null,
    ),
  );
}

async function loadGeoEvidence(tx: Tx, actor: Actor, questionId?: string): Promise<GeoEvidenceView[]> {
  const baselines = await tx
    .select()
    .from(geoSampleTable)
    .where(and(eq(geoSampleTable.ownerId, actor.userId), eq(geoSampleTable.phase, "baseline")))
    .orderBy(desc(geoSampleTable.sampledAt), desc(geoSampleTable.createdAt));
  if (baselines.length === 0) return [];
  const versions = await tx
    .select({
      versionId: geoQuestionVersionTable.id,
      questionId: geoQuestionTable.id,
      serial: geoQuestionTable.serial,
      text: geoQuestionVersionTable.text,
    })
    .from(geoQuestionVersionTable)
    .innerJoin(geoQuestionTable, eq(geoQuestionTable.id, geoQuestionVersionTable.questionId))
    .where(
      inArray(
        geoQuestionVersionTable.id,
        baselines.map((item) => item.questionVersionId),
      ),
    );
  // 按登记先后排列：本期取最近登记的那次复查，观察时间相同也能分出先后。
  const rechecks = await tx
    .select()
    .from(geoSampleTable)
    .where(
      inArray(
        geoSampleTable.groupKey,
        baselines.map((item) => item.groupKey),
      ),
    )
    .orderBy(asc(geoSampleTable.createdAt), asc(geoSampleTable.id));
  const notes = await noteViews(
    tx,
    "geo",
    versions.map((version) => version.questionId),
  );
  const views: GeoEvidenceView[] = [];
  for (const row of baselines) {
    const version = versions.find((item) => item.versionId === row.questionVersionId);
    if (!version) continue;
    if (questionId && version.questionId !== questionId) continue;
    const baseline = geoSampleView(row);
    const samples = rechecks
      .filter((item) => item.groupKey === row.groupKey && item.phase !== "baseline")
      .map(geoSampleView);
    const summary = summarizeGeo(baseline, samples);
    views.push({
      scope: "geo",
      id: version.questionId,
      code: formatCode("GEO", version.serial),
      title: version.text,
      source: baseline.entry,
      baselineAt: baseline.observedAt,
      question: version.text,
      status: samples.length === 0 ? "not_rechecked" : summary.comparable ? "rechecked" : "not_comparable",
      baseline,
      rechecks: samples,
      summary,
      note: notes.get(version.questionId) ?? null,
    });
  }
  return views;
}

async function evidenceView(tx: Tx, actor: Actor, ref: EvidenceLocator): Promise<EvidenceView> {
  const views =
    ref.scope === "seo"
      ? await loadSeoEvidence(tx, actor, [ref.id])
      : await loadGeoEvidence(tx, actor, ref.id);
  const view = views[0];
  if (!view) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  return view;
}

/** 同一 requestId 已经登记过：原样返回那一条，不重复登记。重复请求只能由本人重放，别人的查不到。 */
async function replayEvidence(tx: Tx, actor: Actor, requestId: string): Promise<EvidenceView | null> {
  const [seo] = await tx
    .select({ queryId: seoEvidenceTable.queryId })
    .from(seoEvidenceTable)
    .where(eq(seoEvidenceTable.requestId, requestId))
    .limit(1);
  if (seo) return (await loadSeoEvidence(tx, actor, [seo.queryId]))[0] ?? null;
  const [geo] = await tx
    .select({ questionVersionId: geoSampleTable.questionVersionId })
    .from(geoSampleTable)
    .where(eq(geoSampleTable.requestId, requestId))
    .limit(1);
  if (!geo) return null;
  const [version] = await tx
    .select({ questionId: geoQuestionVersionTable.questionId })
    .from(geoQuestionVersionTable)
    .where(eq(geoQuestionVersionTable.id, geo.questionVersionId));
  return version ? ((await loadGeoEvidence(tx, actor, version.questionId))[0] ?? null) : null;
}

/** 某人自己的那条基线；别人的和不存在的是同一种结果。 */
async function ownedSeoBaseline(tx: Tx, actor: Actor, baselineId: string) {
  const [baseline] = await tx
    .select()
    .from(seoEvidenceTable)
    .where(eq(seoEvidenceTable.id, baselineId))
    .for("update");
  const [query] = baseline
    ? await tx.select().from(seoQueryTable).where(eq(seoQueryTable.id, baseline.queryId))
    : [];
  if (!baseline || !query) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  assertOwned(actor, query.ownerId);
  if (baseline.recheckOfId !== null) {
    throw new DomainError("VALIDATION", "只能在基线上登记复查或待复测");
  }
  return { baseline, query };
}

export async function listEvidence(db: Db, actor: Actor, scope: EvidenceScope): Promise<EvidenceView[]> {
  requireScope(actor, "geo:read");
  return db.transaction(async (tx) =>
    scope === "seo" ? loadSeoEvidence(tx, actor) : loadGeoEvidence(tx, actor),
  );
}

export async function getEvidence(db: Db, actor: Actor, raw: unknown): Promise<EvidenceView> {
  requireScope(actor, "geo:read");
  const ref = parseInput(evidenceLocatorInput, raw);
  return db.transaction((tx) => evidenceView(tx, actor, ref));
}

export async function registerSeoBaseline(db: Db, actor: Actor, raw: unknown): Promise<SeoEvidenceView> {
  requireScope(actor, "geo:write");
  const input: RegisterSeoBaselineInput = parseInput(registerSeoBaselineInput, raw);
  const checkedAt = shanghaiInstant(input.observedAt);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const replay = await replayEvidence(tx, actor, input.requestId);
    if (replay) return replay as SeoEvidenceView;
    const [query] = await tx
      .insert(seoQueryTable)
      .values({
        ownerId: actor.userId,
        queryText: input.query,
        isBrandTerm: input.isBrandTerm,
        siteUrl: input.siteUrl,
      })
      .returning();
    if (!query) throw new DomainError("INTERNAL", "重点查询写入失败");
    const [baseline] = await tx
      .insert(seoEvidenceTable)
      .values({
        queryId: query.id,
        kind: input.kind,
        source: input.source,
        checkedAt,
        metrics: { evidenceText: input.evidenceText, observation: input.observation },
        screenshotUrl: input.evidenceUrl ?? null,
        status: "recorded",
        requestId: input.requestId,
        createdBy: actor.userId,
      })
      .returning();
    if (!baseline) throw new DomainError("INTERNAL", "搜索证据写入失败");
    if (input.suggestion) {
      await tx.insert(geoNoteTable).values({
        ownerId: actor.userId,
        scope: "seo",
        baselineRef: query.id,
        note: input.suggestion,
        requestId: input.requestId,
        createdBy: actor.userId,
      });
    }
    await writeAudit(tx, {
      actor,
      objectType: "seo_evidence",
      objectId: baseline.id,
      action: "geo.register_baseline",
      toStatus: "recorded",
      requestId: input.requestId,
      metadata: { queryId: query.id, kind: input.kind, source: input.source },
    });
    const view = (await loadSeoEvidence(tx, actor, [query.id]))[0];
    if (!view) throw new DomainError("INTERNAL", "登记后的搜索证据没有读到");
    return view;
  });
}

export async function recheckSeo(db: Db, actor: Actor, raw: unknown): Promise<SeoEvidenceView> {
  requireScope(actor, "geo:write");
  const input: RecheckSeoInput = parseInput(recheckSeoInput, raw);
  const checkedAt = shanghaiInstant(input.observedAt);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const replay = await replayEvidence(tx, actor, input.requestId);
    if (replay) return replay as SeoEvidenceView;
    const { baseline, query } = await ownedSeoBaseline(tx, actor, input.baselineId);
    // 同口径复查：查询、官网地址、来源和类型都沿用基线，只换时间和证据（PRD 3.6.8）。
    await tx.insert(seoEvidenceTable).values({
      queryId: query.id,
      kind: baseline.kind,
      source: baseline.source,
      checkedAt,
      metrics: { evidenceText: input.evidenceText, observation: input.observation },
      screenshotUrl: input.evidenceUrl ?? null,
      status: "recorded",
      recheckOfId: baseline.id,
      requestId: input.requestId,
      createdBy: actor.userId,
    });
    await tx
      .update(seoEvidenceTable)
      .set({ status: "rechecked", recheckReason: null, nextRecheckDate: null })
      .where(eq(seoEvidenceTable.id, baseline.id));
    await writeAudit(tx, {
      actor,
      objectType: "seo_evidence",
      objectId: baseline.id,
      action: "geo.recheck",
      fromStatus: baseline.status,
      toStatus: "rechecked",
      requestId: input.requestId,
    });
    const view = (await loadSeoEvidence(tx, actor, [query.id]))[0];
    if (!view) throw new DomainError("INTERNAL", "复查后的搜索证据没有读到");
    return view;
  });
}

/** 搜索数据还没更新：记下原因和下次复查日期。“没更新”不等于“没变化”（PRD 3.6.8）。 */
export async function deferSeoRecheck(db: Db, actor: Actor, raw: unknown): Promise<SeoEvidenceView> {
  requireScope(actor, "geo:write");
  const input: DeferSeoRecheckInput = parseInput(deferSeoRecheckInput, raw);
  const today = businessDayWindow(new Date(), BUSINESS_TIME_ZONE).day;
  if (input.nextRecheckDate <= today) {
    throw new DomainError("VALIDATION", "下次复查日期要晚于今天");
  }
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const { baseline, query } = await ownedSeoBaseline(tx, actor, input.baselineId);
    await tx
      .update(seoEvidenceTable)
      .set({ status: "pending_recheck", recheckReason: input.reason, nextRecheckDate: input.nextRecheckDate })
      .where(eq(seoEvidenceTable.id, baseline.id));
    await writeAudit(tx, {
      actor,
      objectType: "seo_evidence",
      objectId: baseline.id,
      action: "geo.pending_recheck",
      fromStatus: baseline.status,
      toStatus: "pending_recheck",
      reason: input.reason,
      metadata: { nextRecheckDate: input.nextRecheckDate },
    });
    const view = (await loadSeoEvidence(tx, actor, [query.id]))[0];
    if (!view) throw new DomainError("INTERNAL", "待复测的搜索证据没有读到");
    return view;
  });
}

export async function registerGeoBaseline(db: Db, actor: Actor, raw: unknown): Promise<GeoEvidenceView> {
  requireScope(actor, "geo:write");
  const input: RegisterGeoBaselineInput = parseInput(registerGeoBaselineInput, raw);
  const sampledAt = shanghaiInstant(input.observedAt);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const replay = await replayEvidence(tx, actor, input.requestId);
    if (replay) return replay as GeoEvidenceView;
    // P0 只做非品牌问题：品牌词与非品牌词分开统计，不混进同一条基线（PRD 4.5 MET-AI-01）。
    const catalog = await getEffectiveCatalog(tx);
    const question = normalizeText(input.question);
    const names = [catalog.brand.name, catalog.product.name]
      .map(normalizeText)
      .filter((name) => name.length > 0);
    if (names.some((name) => question.includes(name))) {
      throw new DomainError("VALIDATION", "GEO 基线请用不带品牌名的选型问题；带品牌名的问题另行登记");
    }
    const [questionRow] = await tx.insert(geoQuestionTable).values({ ownerId: actor.userId }).returning();
    if (!questionRow) throw new DomainError("INTERNAL", "问题写入失败");
    const [version] = await tx
      .insert(geoQuestionVersionTable)
      .values({
        questionId: questionRow.id,
        versionNo: 1,
        text: input.question,
        intent: "non_brand_selection",
        isBrandTerm: false,
        market: catalog.product.market,
        language: catalog.product.language,
      })
      .returning();
    if (!version) throw new DomainError("INTERNAL", "问题版本写入失败");
    await tx
      .update(geoQuestionTable)
      .set({ currentVersionId: version.id })
      .where(eq(geoQuestionTable.id, questionRow.id));
    const [sample] = await tx
      .insert(geoSampleTable)
      .values({
        ownerId: actor.userId,
        questionVersionId: version.id,
        batchId: randomUUID(),
        repeatNo: 1,
        entry: input.entry,
        conditions: { text: input.conditions, entryVersion: input.entryVersion },
        phase: "baseline",
        groupKey: randomUUID(),
        sampledAt,
        status: input.status,
        answerText: input.answerText || null,
        citations: input.citations,
        rawEvidenceUrl: input.evidenceUrl ?? null,
        mentioned: input.mentioned,
        verifiedBy: actor.userId,
        requestId: input.requestId,
      })
      .returning();
    if (!sample) throw new DomainError("INTERNAL", "回答样本写入失败");
    if (input.suggestion) {
      await tx.insert(geoNoteTable).values({
        ownerId: actor.userId,
        scope: "geo",
        baselineRef: questionRow.id,
        note: input.suggestion,
        requestId: input.requestId,
        createdBy: actor.userId,
      });
    }
    await writeAudit(tx, {
      actor,
      objectType: "geo_evidence",
      objectId: questionRow.id,
      action: "geo.register_baseline",
      toStatus: "baseline",
      requestId: input.requestId,
      metadata: { sampleId: sample.id, entry: input.entry, status: input.status },
    });
    const view = (await loadGeoEvidence(tx, actor, questionRow.id))[0];
    if (!view) throw new DomainError("INTERNAL", "登记后的回答证据没有读到");
    return view;
  });
}

export async function recheckGeo(db: Db, actor: Actor, raw: unknown): Promise<GeoEvidenceView> {
  requireScope(actor, "geo:write");
  const input: RecheckGeoInput = parseInput(recheckGeoInput, raw);
  const sampledAt = shanghaiInstant(input.observedAt);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const replay = await replayEvidence(tx, actor, input.requestId);
    if (replay) return replay as GeoEvidenceView;
    const [baseline] = await tx
      .select()
      .from(geoSampleTable)
      .where(eq(geoSampleTable.id, input.baselineId))
      .for("update");
    if (baseline?.phase !== "baseline") {
      throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
    }
    assertOwned(actor, baseline.ownerId);
    const [version] = await tx
      .select({ questionId: geoQuestionVersionTable.questionId })
      .from(geoQuestionVersionTable)
      .where(eq(geoQuestionVersionTable.id, baseline.questionVersionId));
    if (!version) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
    // 条件照员工这次实际填的记；和基线比是否一致，由读取时的汇总来判断。
    await tx.insert(geoSampleTable).values({
      ownerId: actor.userId,
      questionVersionId: baseline.questionVersionId,
      batchId: randomUUID(),
      repeatNo: 1,
      entry: input.entry,
      conditions: { text: input.conditions, entryVersion: input.entryVersion },
      phase: "recheck",
      groupKey: baseline.groupKey,
      sampledAt,
      status: input.status,
      answerText: input.answerText || null,
      citations: input.citations,
      rawEvidenceUrl: input.evidenceUrl ?? null,
      mentioned: input.mentioned,
      verifiedBy: actor.userId,
      requestId: input.requestId,
    });
    await writeAudit(tx, {
      actor,
      objectType: "geo_evidence",
      objectId: version.questionId,
      action: "geo.recheck",
      requestId: input.requestId,
      metadata: { baselineId: baseline.id, entry: input.entry, status: input.status },
    });
    const view = (await loadGeoEvidence(tx, actor, version.questionId))[0];
    if (!view) throw new DomainError("INTERNAL", "复查后的回答证据没有读到");
    return view;
  });
}

/** 优化建议与实际执行证据：一条基线一份建议，再保存就更新它；执行证据可以关联本人的稿件或页面修正。 */
export async function saveEvidenceNote(db: Db, actor: Actor, raw: unknown): Promise<EvidenceView> {
  requireScope(actor, "geo:write");
  const input: SaveEvidenceNoteInput = parseInput(saveEvidenceNoteInput, raw);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const [replay] = await tx
      .select({ baselineRef: geoNoteTable.baselineRef })
      .from(geoNoteTable)
      .where(eq(geoNoteTable.requestId, input.requestId))
      .limit(1);
    if (replay) {
      // 同一请求重复提交：返回那份建议所在的证据。别人的请求重放不出来，会落到下面的“不存在”。
      return evidenceView(tx, actor, { scope: input.scope, id: replay.baselineRef });
    }
    if (input.scope === "seo") {
      await ownedSeoBaseline(tx, actor, input.baselineId);
    } else {
      const views = await loadGeoEvidence(tx, actor, input.baselineId);
      if (views.length === 0) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
    }
    let linkedContentId: string | null = null;
    let linkedPostUrl: string | null = null;
    if (input.execution) {
      if (input.execution.contentId) {
        // 只能关联本人的稿件；别人的和不存在的是同一种结果。
        const [content] = await tx
          .select({ id: contentTable.id, ownerId: contentTable.ownerId })
          .from(contentTable)
          .where(eq(contentTable.id, input.execution.contentId));
        if (!content || content.ownerId !== actor.userId) {
          throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
        }
        linkedContentId = content.id;
        if (input.execution.url) {
          linkedPostUrl = input.execution.url;
        } else {
          // 没单独填链接时，用这篇稿件最近一条有效回执里的原帖。
          const [receipt] = await tx
            .select({ postUrl: receiptTable.postUrl })
            .from(receiptTable)
            .innerJoin(publishTaskTable, eq(publishTaskTable.id, receiptTable.taskId))
            .where(
              and(
                eq(publishTaskTable.contentId, content.id),
                eq(publishTaskTable.status, "succeeded"),
                eq(receiptTable.status, "valid"),
              ),
            )
            .orderBy(desc(receiptTable.actualAt))
            .limit(1);
          linkedPostUrl = receipt?.postUrl ?? null;
        }
      } else if (input.execution.url) {
        linkedPostUrl = input.execution.url;
      }
    }
    const [existing] = await tx
      .select()
      .from(geoNoteTable)
      .where(and(eq(geoNoteTable.scope, input.scope), eq(geoNoteTable.baselineRef, input.baselineId)))
      .for("update");
    if (existing) {
      assertOwned(actor, existing.ownerId);
      await tx
        .update(geoNoteTable)
        .set({
          note: input.note,
          linkedContentId,
          linkedPostUrl,
          executionEvidence: input.execution?.description ?? "",
          requestId: input.requestId,
        })
        .where(eq(geoNoteTable.id, existing.id));
    } else {
      await tx.insert(geoNoteTable).values({
        ownerId: actor.userId,
        scope: input.scope,
        baselineRef: input.baselineId,
        note: input.note,
        linkedContentId,
        linkedPostUrl,
        executionEvidence: input.execution?.description ?? "",
        requestId: input.requestId,
        createdBy: actor.userId,
      });
    }
    await writeAudit(tx, {
      actor,
      objectType: "geo_note",
      objectId: existing?.id ?? input.baselineId,
      action: existing ? "geo.note_update" : "geo.note_create",
      requestId: input.requestId,
      metadata: { scope: input.scope, baselineId: input.baselineId, hasExecution: input.execution !== null },
    });
    return evidenceView(tx, actor, { scope: input.scope, id: input.baselineId });
  });
}

/** “在新选题中引用”：把一条监测证据变成创作入口的证据摘要；引用前仍要员工确认核对（设计说明 03.02）。 */
export async function getCitation(db: Db, actor: Actor, raw: unknown): Promise<EvidenceCitation> {
  requireScope(actor, "geo:read");
  const ref = parseInput(evidenceLocatorInput, raw);
  const view = await db.transaction((tx) => evidenceView(tx, actor, ref));
  const text = view.scope === "geo" ? geoCitationText(view) : seoCitationText(view);
  return {
    scope: view.scope,
    code: view.code,
    url: view.baseline.evidenceUrl,
    summary: text.length > 300 ? `${text.slice(0, 299)}…` : text,
  };
}

const GEO_STATUS_LABELS: Record<GeoSampleStatus, string> = {
  valid: "有效回答",
  not_triggered: "正常未触发",
  failed: "失败",
  not_executed: "未执行",
};

function geoCitationText(view: GeoEvidenceView): string {
  const sample = view.baseline;
  const observed =
    sample.status === "valid"
      ? `有效回答，${sample.mentioned === "yes" ? "提及了品牌" : sample.mentioned === "no" ? "未提及品牌" : "提及情况不确定"}`
      : `本期无有效回答（${GEO_STATUS_LABELS[sample.status]}）`;
  const citation = sample.citations.length > 0 ? `；引用：${sample.citations[0]}` : "";
  return `${view.question} · ${sample.entry}：${observed}${citation}`;
}

function seoCitationText(view: SeoEvidenceView): string {
  const latest = view.rechecks.at(-1) ?? view.baseline;
  return `${view.query} · ${latest.source}：${latest.observation}`;
}
