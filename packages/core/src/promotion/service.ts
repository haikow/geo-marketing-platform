// App 推广（交互原型 P0 · App 推广记录与双店结果）。
// 平台只记录链路上真实发生的动作：帖子入口被访问、落地页真实到达、商店按钮被点击。
// 首次下载与完成安装以官方报表为准，两者不混算：数据暂缺、样本不足、真实 0、无权限、取数失败分别显示，
// 官方确认的 0 才写 0。已发布的任务引用确认那一刻的入口配置，之后改配置、重新绑定都不影响它。

import { randomUUID } from "node:crypto";
import {
  auditLogTable,
  contentTable,
  type Db,
  promotionBindingTable,
  promotionEventTable,
  publishTaskTable,
  receiptTable,
  storeReportTable,
  type Tx,
} from "@geo-platform/db";
import {
  type AppPromotionConfig,
  appPromotionConfigInput,
  BUSINESS_TIME_ZONE,
  type BusinessDayWindow,
  bindPromotionInput,
  businessDayRange,
  businessDayWindow,
  DomainError,
  formatCode,
  type PromotionEntryType,
  promotionArrivalInput,
  promotionEntryVisitInput,
  promotionOverviewQuery,
  promotionStoreClickInput,
  type SaveStoreReportInput,
  type StorePlatform,
  type StoreReportStatus,
  saveStoreReportInput,
  type TaskStatus,
} from "@geo-platform/shared";
import { and, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { type Actor, assertOwned, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { getSetting, SETTING_KEYS, setSetting } from "../catalog.ts";
import { lockOwner } from "../owner-lock.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";

export interface PromotionBindingView {
  id: string;
  contentId: string;
  entryType: PromotionEntryType;
  /** 独立帖子入口是推广编号 TRK-1003；共用主页入口是活动编号 */
  entryCode: string;
  active: boolean;
  /** 绑定那一刻的接入配置 */
  config: AppPromotionConfig;
  createdAt: Date;
}

export interface StoreReportView {
  platform: StorePlatform;
  /** campaign 活动级（共用主页入口只能确认到活动）/ post 单篇帖子 */
  attribution: "campaign" | "post";
  /** 官方报告自己的统计窗口和时区，原样保留 */
  window: { start: string; end: string; timezone: string };
  storeVisits: number | null;
  installClicks: number | null;
  /** iOS 填归因首次下载，Android 填完成安装 */
  installs: number | null;
  status: StoreReportStatus;
  source: string;
  evidenceUrl: string | null;
  note: string;
  /** 最近一次登记这份结果的人 */
  verifiedBy: string;
  createdAt: Date;
}

/** 分段验收：跳转段看平台自己的链路记录，下载归因看两端的官方结果。 */
export interface PromotionAcceptance {
  jump: "pending" | "verified";
  downloads: "pending" | "verified";
}

export interface PromotionMetrics {
  entryVisits: number;
  arrivals: number;
  /** 按访问凭据去重后的到达会话数 */
  uniqueSessions: number;
  storeClicks: Record<StorePlatform, number>;
}

/** 一条 App 推广帖的推广漏斗。共用主页入口的数字是活动级的，不单独算到某篇帖子。 */
export interface PromotionFunnelView {
  task: {
    id: string;
    code: string;
    status: TaskStatus;
    receipt: { postUrl: string; actualAt: Date } | null;
  };
  entry: { type: PromotionEntryType; code: string; config: AppPromotionConfig };
  /** 统计窗口：发布当天的上海自然日；还没登记回执时按今天 */
  window: { day: string; start: Date; end: Date };
  entryVisits: number;
  arrivals: number;
  uniqueSessions: number;
  storeClicks: Record<StorePlatform, number>;
  reports: Record<StorePlatform, StoreReportView | null>;
  acceptance: PromotionAcceptance;
}

export interface PromotionEventView {
  /** 活动记录编号 ACT-1001 */
  code: string;
  kind: "entry_visit" | "landing_arrival" | "store_click" | "smart_visit";
  platform: StorePlatform | null;
  /** 是否计入统计；重试等排除记录照常列出 */
  counted: boolean;
  excludeReason: string | null;
  occurredAt: Date;
}

/** 运营总览：当前这个活动下全部入口的过程指标，加上活动级的官方结果。 */
export interface PromotionOverviewView {
  /** 还没配置接入时为空，页面据此提示先完成接入 */
  config: AppPromotionConfig | null;
  window: { day: string; start: Date; end: Date };
  /** 引用了这个活动的发布任务 */
  tasks: { id: string; code: string; entryType: PromotionEntryType; entryCode: string }[];
  entryVisits: number;
  arrivals: number;
  uniqueSessions: number;
  storeClicks: Record<StorePlatform, number>;
  reports: Record<StorePlatform, StoreReportView | null>;
}

/** 共用主页汇总（交互原型 385-2）：同一个活动的共用主页入口，加上活动级的官方结果。 */
export interface PromotionCampaignView {
  /** 从哪个任务看过来 */
  task: { id: string; code: string };
  /** 那个任务确认时锁定的接入配置：活动编号以它为准 */
  config: AppPromotionConfig;
  /** 共用主页入口的活动编号：多条任务引用同一个入口 */
  entryCode: string;
  /** 统计窗口：那个任务发布当天的上海自然日 */
  window: { day: string; start: Date; end: Date };
  /** 引用了这个活动的发布任务 */
  tasks: { id: string; code: string; entryType: PromotionEntryType; entryCode: string }[];
  /** 共用入口自己的跳转与到达记录，新的在前 */
  events: PromotionEventView[];
  entryVisits: number;
  arrivals: number;
  uniqueSessions: number;
  storeClicks: Record<StorePlatform, number>;
  reports: Record<StorePlatform, StoreReportView | null>;
  acceptance: PromotionAcceptance;
}

/** 跳转记录一次最多列出的条数 */
const CLICK_LOG_LIMIT = 200;

const bindingColumns = {
  id: promotionBindingTable.id,
  serial: promotionBindingTable.serial,
  contentId: promotionBindingTable.contentId,
  entryType: promotionBindingTable.entryType,
  entryCode: promotionBindingTable.entryCode,
  active: promotionBindingTable.active,
  config: promotionBindingTable.config,
  createdAt: promotionBindingTable.createdAt,
};

interface BindingRow {
  id: string;
  serial: number;
  contentId: string;
  entryType: PromotionEntryType;
  entryCode: string;
  active: boolean;
  config: unknown;
  createdAt: Date;
}

const reportColumns = {
  platform: storeReportTable.platform,
  attribution: storeReportTable.attribution,
  entryCode: storeReportTable.entryCode,
  windowStart: storeReportTable.windowStart,
  windowEnd: storeReportTable.windowEnd,
  windowTimezone: storeReportTable.windowTimezone,
  metrics: storeReportTable.metrics,
  status: storeReportTable.status,
  source: storeReportTable.source,
  evidenceUrl: storeReportTable.evidenceUrl,
  note: storeReportTable.note,
  verifiedBy: storeReportTable.verifiedBy,
  createdAt: storeReportTable.createdAt,
};

interface ReportRow {
  platform: StorePlatform;
  attribution: string;
  entryCode: string | null;
  windowStart: string;
  windowEnd: string;
  windowTimezone: string;
  metrics: unknown;
  status: StoreReportStatus;
  source: string;
  evidenceUrl: string | null;
  note: string;
  verifiedBy: string;
  createdAt: Date;
}

/** 官方结果的业务键：活动、平台、归属层级和推广编号。 */
interface ReportKey {
  campaignCode: string;
  platform: StorePlatform;
  /** campaign 活动级（共用主页入口只能确认到活动）/ post 单篇帖子 */
  attribution: "campaign" | "post";
  entryCode: string | null;
}

/** 已保存的接入配置。存进去的值再按契约读一遍，保证用到的字段齐全。 */
function readConfig(value: unknown): AppPromotionConfig | null {
  if (value === null || value === undefined) return null;
  const parsed = appPromotionConfigInput.safeParse(value);
  if (!parsed.success) {
    throw new DomainError("INTERNAL", "App 推广的接入配置不完整，请先在受控后台重新保存");
  }
  return parsed.data;
}

function toBindingView(row: BindingRow): PromotionBindingView {
  const config = readConfig(row.config);
  if (!config) throw new DomainError("INTERNAL", "这条推广入口缺少接入配置，请重新绑定");
  return {
    id: row.id,
    contentId: row.contentId,
    entryType: row.entryType,
    entryCode: row.entryCode,
    active: row.active,
    config,
    createdAt: row.createdAt,
  };
}

function toReportView(row: ReportRow): StoreReportView {
  // 没有回传的指标不是数字，一律按“没有”处理，不猜成 0。
  const numberOrNone = (value: unknown) => (typeof value === "number" ? value : null);
  const metrics = (row.metrics ?? {}) as Record<string, unknown>;
  return {
    platform: row.platform,
    attribution: row.attribution === "campaign" ? "campaign" : "post",
    window: { start: row.windowStart, end: row.windowEnd, timezone: row.windowTimezone },
    storeVisits: numberOrNone(metrics.storeVisits),
    installClicks: numberOrNone(metrics.installClicks),
    installs: numberOrNone(metrics.installs),
    status: row.status,
    source: row.source,
    evidenceUrl: row.evidenceUrl,
    note: row.note,
    verifiedBy: row.verifiedBy,
    createdAt: row.createdAt,
  };
}

/** 当前生效的接入配置。 */
export async function getPromotionConfig(db: Db): Promise<AppPromotionConfig | null> {
  return db.transaction(async (tx) => readConfig(await getSetting<unknown>(tx, SETTING_KEYS.appPromotion)));
}

/** 受控后台维护接入配置；命令行与页面共用同一份契约。 */
export async function setPromotionConfig(db: Db, actor: Actor, raw: unknown): Promise<AppPromotionConfig> {
  requireScope(actor, "admin");
  const input = parseInput(appPromotionConfigInput, raw);
  return db.transaction(async (tx) => {
    await setSetting(tx, actor, SETTING_KEYS.appPromotion, input);
    return input;
  });
}

async function findOwnBinding(tx: Tx, ownerId: string, requestId: string): Promise<BindingRow | null> {
  const [row] = await tx
    .select(bindingColumns)
    .from(promotionBindingTable)
    .where(and(eq(promotionBindingTable.requestId, requestId), eq(promotionBindingTable.createdBy, ownerId)))
    .limit(1);
  return row ?? null;
}

/**
 * 发布目的（交互原型“P0 · 发布目的选择”）：普通内容会停用稿件当前的推广入口，之后按原流程确认发布；
 * App 推广绑定对应的入口。重新绑定会新建一份并停用旧的；
 * 已经确认发布的任务引用的是它当时那一份，不受影响。
 */
export async function bindPromotion(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<PromotionBindingView | null> {
  requireScope(actor, "content:write");
  const input = parseInput(bindPromotionInput, raw);
  try {
    return await db.transaction(async (tx) => {
      // 同一个员工的并发请求排队：停用旧的、插入新的这两步不能交错。
      await lockOwner(tx, actor.userId);
      const existing = await findOwnBinding(tx, actor.userId, input.requestId);
      if (existing) return toBindingView(existing);

      const [content] = await tx
        .select({ ownerId: contentTable.ownerId, currentVersionId: contentTable.currentVersionId })
        .from(contentTable)
        .where(eq(contentTable.id, input.contentId));
      // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
      if (!content) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
      assertOwned(actor, content.ownerId);
      if (input.entryType === "none") {
        // 普通内容没有对应的记录，重复提交靠留痕识别：同一个人同一个请求只处理一次，
        // 免得迟到的重试把后来重新绑定的入口停掉。
        const [earlier] = await tx
          .select({ id: auditLogTable.id })
          .from(auditLogTable)
          .where(and(eq(auditLogTable.requestId, input.requestId), eq(auditLogTable.actorId, actor.userId)))
          .limit(1);
        if (earlier) return null;
        const deactivated = await tx
          .update(promotionBindingTable)
          .set({ active: false })
          .where(
            and(eq(promotionBindingTable.contentId, input.contentId), eq(promotionBindingTable.active, true)),
          )
          .returning({ id: promotionBindingTable.id });
        // 真的停用了一份才留痕；本来就没绑定过的不记。
        if (deactivated.length > 0) {
          await writeAudit(tx, {
            actor,
            objectType: "promotion_binding",
            objectId: deactivated[0]?.id ?? input.contentId,
            action: "promotion.unbind",
            requestId: input.requestId,
            metadata: { contentId: input.contentId },
          });
        }
        return null;
      }
      if (!content.currentVersionId) {
        throw new DomainError("VALIDATION", "稿件还没有保存过，请先保存再绑定推广入口");
      }
      const config = await readConfig(await getSetting<unknown>(tx, SETTING_KEYS.appPromotion));
      // 落地页是链路的必经一环：没配置就不能把这篇稿件标成 App 推广。
      if (!config?.landingUrl) {
        throw new DomainError("CONFLICT", "App 推广的落地页还没有配置，请联系管理员先完成接入配置");
      }

      await tx
        .update(promotionBindingTable)
        .set({ active: false })
        .where(
          and(eq(promotionBindingTable.contentId, input.contentId), eq(promotionBindingTable.active, true)),
        );
      // 独立帖子入口的推广编号来自自增序号，插入后才知道。先用本次请求号占位：
      // 并发插入时不会撞上“推广编号唯一”，拿到序号后再换成正式编号。
      const [inserted] = await tx
        .insert(promotionBindingTable)
        .values({
          contentId: input.contentId,
          entryType: input.entryType,
          entryCode: input.entryType === "post" ? input.requestId : config.campaignCode,
          config,
          createdBy: actor.userId,
          requestId: input.requestId,
        })
        .returning(bindingColumns);
      if (!inserted) throw new DomainError("INTERNAL", "推广入口写入失败");
      let row = inserted;
      if (input.entryType === "post") {
        const [updated] = await tx
          .update(promotionBindingTable)
          .set({ entryCode: formatCode("TRK", inserted.serial) })
          .where(eq(promotionBindingTable.id, inserted.id))
          .returning(bindingColumns);
        if (!updated) throw new DomainError("INTERNAL", "推广编号写入失败");
        row = updated;
      }
      await writeAudit(tx, {
        actor,
        objectType: "promotion_binding",
        objectId: row.id,
        action: "promotion.bind",
        requestId: input.requestId,
        metadata: { entryType: row.entryType, entryCode: row.entryCode, contentId: row.contentId },
      });
      return toBindingView(row);
    });
  } catch (error) {
    // 两个相同请求同时到达：先到的已经写入，后到的按幂等返回同一条。
    if (isUniqueViolation(error)) {
      const winner = await db.transaction((tx) => findOwnBinding(tx, actor.userId, input.requestId));
      if (winner) return toBindingView(winner);
    }
    throw error;
  }
}

/** 稿件当前生效的推广入口；没绑定过返回 null。别人的稿件与不存在的稿件一样报“不存在”。 */
export async function getBinding(
  db: Db,
  actor: Actor,
  contentId: string,
): Promise<PromotionBindingView | null> {
  requireScope(actor, "content:read");
  return db.transaction(async (tx) => {
    const [content] = await tx
      .select({ ownerId: contentTable.ownerId })
      .from(contentTable)
      .where(eq(contentTable.id, contentId));
    if (!content) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    assertOwned(actor, content.ownerId);
    const [row] = await tx
      .select(bindingColumns)
      .from(promotionBindingTable)
      .where(and(eq(promotionBindingTable.contentId, contentId), eq(promotionBindingTable.active, true)))
      .limit(1);
    return row ? toBindingView(row) : null;
  });
}

/** 按推广编号找到入口配置。已停用的绑定也认：发出去的帖子链接一直有效，用它当时那一份配置。 */
async function resolveEntry(tx: Tx, entryCode: string): Promise<BindingRow> {
  const [row] = await tx
    .select(bindingColumns)
    .from(promotionBindingTable)
    .where(eq(promotionBindingTable.entryCode, entryCode))
    .orderBy(desc(promotionBindingTable.createdAt), desc(promotionBindingTable.serial))
    .limit(1);
  if (!row) throw new DomainError("NOT_FOUND", "推广编号不存在");
  return row;
}

interface EventInput {
  entryCode: string;
  kind: "entry_visit" | "landing_arrival" | "store_click";
  platform: StorePlatform | null;
  actionKey: string;
  sessionKey: string | null;
}

/**
 * 记一次链路动作，返回这次是否计入。同一个动作编号已经计入过（同一次点击的重试、
 * 同一次访问的重复上报），这次照常留档但标成“排除”，不再累计。
 */
async function appendEvent(tx: Tx, event: EventInput, duplicateReason: string): Promise<boolean> {
  const occurredAt = new Date();
  const inserted = await tx
    .insert(promotionEventTable)
    .values({ ...event, occurredAt })
    // 不指定冲突目标：唯一键里带 coalesce 表达式且只约束“计入”的记录，
    // 查询构造器推不出这样的索引；这张表上会冲突的唯一键也只有它。
    .onConflictDoNothing()
    .returning({ id: promotionEventTable.id });
  if (inserted.length > 0) return true;
  await tx
    .insert(promotionEventTable)
    .values({ ...event, occurredAt, counted: false, excludeReason: duplicateReason });
  return false;
}

/**
 * 访客打开帖子里的推广链接：记一次入口访问，返回要跳转到的落地页地址（带上推广编号）。
 * 访客没有登录，所以不经过操作者；编号对不上就按“不存在”处理。
 */
export async function recordEntryVisit(db: Db, raw: unknown): Promise<{ landingUrl: string }> {
  const input = parseInput(promotionEntryVisitInput, raw);
  return db.transaction(async (tx) => {
    const binding = await resolveEntry(tx, input.entryCode);
    const config = toBindingView(binding).config;
    if (!config.landingUrl) throw new DomainError("CONFLICT", "这个推广入口还没有配置落地页");
    await appendEvent(
      tx,
      {
        entryCode: input.entryCode,
        kind: "entry_visit",
        platform: null,
        // 入口访问每次都是一个新动作，不存在“重试”；留档的原因只作兜底。
        actionKey: randomUUID(),
        sessionKey: null,
      },
      "重复的入口访问，不再累计",
    );
    const landing = new URL(config.landingUrl);
    landing.searchParams.set("trk", binding.entryCode);
    return { landingUrl: landing.toString() };
  });
}

/** 落地页真实加载后上报到达：同一次访问（同一个访问凭据）只算一次。访客没有登录。 */
export async function recordArrival(db: Db, raw: unknown): Promise<void> {
  const input = parseInput(promotionArrivalInput, raw);
  await db.transaction(async (tx) => {
    await resolveEntry(tx, input.entryCode);
    await appendEvent(
      tx,
      {
        entryCode: input.entryCode,
        kind: "landing_arrival",
        platform: null,
        actionKey: input.sessionKey,
        sessionKey: input.sessionKey,
      },
      "同一次访问的重复上报，不再累计",
    );
  });
}

/**
 * 商店按钮被点击：返回要跳转到的商店地址。每次点击一个新动作编号，
 * 同一次点击的重试沿用同一个编号，只计一次。访客没有登录。
 */
export async function recordStoreClick(db: Db, raw: unknown): Promise<{ storeUrl: string }> {
  const input = parseInput(promotionStoreClickInput, raw);
  return db.transaction(async (tx) => {
    const binding = await resolveEntry(tx, input.entryCode);
    const config = toBindingView(binding).config;
    const storeUrl = input.platform === "ios" ? config.iosStoreUrl : config.androidStoreUrl;
    // 商店地址没配置时按钮点不出真实的跳转，不能记成一次跳转。
    if (!storeUrl) {
      throw new DomainError(
        "CONFLICT",
        `${input.platform === "ios" ? "App Store" : "Google Play"} 的商店地址还没有配置`,
      );
    }
    await appendEvent(
      tx,
      {
        entryCode: input.entryCode,
        kind: "store_click",
        platform: input.platform,
        actionKey: input.actionKey,
        sessionKey: input.sessionKey ?? null,
      },
      "同一次点击的重试，不再累计",
    );
    return { storeUrl };
  });
}

/** 某个时间窗内计入的动作次数。到达另外按访问凭据去重，单列“去重会话”。 */
async function countEvents(tx: Tx, entryCodes: string[], start: Date, end: Date): Promise<PromotionMetrics> {
  const metrics: PromotionMetrics = {
    entryVisits: 0,
    arrivals: 0,
    uniqueSessions: 0,
    storeClicks: { ios: 0, android: 0 },
  };
  if (entryCodes.length === 0) return metrics;
  const rows = await tx
    .select({
      kind: promotionEventTable.kind,
      platform: promotionEventTable.platform,
      total: sql<number>`count(*)::int`,
      sessions: sql<number>`count(distinct ${promotionEventTable.sessionKey})::int`,
    })
    .from(promotionEventTable)
    .where(
      and(
        inArray(promotionEventTable.entryCode, entryCodes),
        gte(promotionEventTable.occurredAt, start),
        lt(promotionEventTable.occurredAt, end),
        eq(promotionEventTable.counted, true),
      ),
    )
    .groupBy(promotionEventTable.kind, promotionEventTable.platform);
  for (const row of rows) {
    if (row.kind === "entry_visit") {
      metrics.entryVisits += row.total;
    } else if (row.kind === "landing_arrival") {
      metrics.arrivals += row.total;
      metrics.uniqueSessions += row.sessions;
    } else if (row.platform === "ios" || row.platform === "android") {
      metrics.storeClicks[row.platform] += row.total;
    }
  }
  return metrics;
}

function reportWhere(key: ReportKey) {
  return and(
    eq(storeReportTable.campaignCode, key.campaignCode),
    eq(storeReportTable.platform, key.platform),
    eq(storeReportTable.attribution, key.attribution),
    key.entryCode === null
      ? isNull(storeReportTable.entryCode)
      : eq(storeReportTable.entryCode, key.entryCode),
    eq(storeReportTable.active, true),
  );
}

/**
 * 某个入口某一端当前展示的官方结果：同一业务键只有一份有效结果，永不把几份相加。
 * 优先取统计窗口那一天落在报告窗口里的；都没有就取最近登记的一份。
 */
async function currentReport(tx: Tx, key: ReportKey, day: string): Promise<StoreReportView | null> {
  const latest = desc(storeReportTable.createdAt),
    newestFirst = desc(storeReportTable.serial);
  const covering = await tx
    .select(reportColumns)
    .from(storeReportTable)
    .where(
      and(
        reportWhere(key),
        lte(storeReportTable.windowStart, day),
        sql`${storeReportTable.windowEnd} >= ${day}`,
      ),
    )
    .orderBy(latest, newestFirst)
    .limit(1);
  const row =
    covering[0] ??
    (
      await tx
        .select(reportColumns)
        .from(storeReportTable)
        .where(reportWhere(key))
        .orderBy(latest, newestFirst)
        .limit(1)
    )[0] ??
    null;
  return row ? toReportView(row) : null;
}

/**
 * 这个任务上的官方结果记在哪一级：独立帖子入口记到帖子，共用主页入口只记到活动。
 * 在“共用主页汇总”里登记时即使是独立帖子入口也记到活动：官方结果只能确认到活动时，
 * 不把它记到单篇帖子上（交互原型 385-2“不能归到单帖的下载不分配给 PUB-1003”）。
 */
function reportKey(binding: PromotionBindingView, campaign = false): Omit<ReportKey, "platform"> {
  const post = binding.entryType === "post" && !campaign;
  return {
    campaignCode: binding.config.campaignCode,
    attribution: post ? "post" : "campaign",
    entryCode: post ? binding.entryCode : null,
  };
}

interface PromotionTask {
  id: string;
  code: string;
  status: TaskStatus;
  receipt: { postUrl: string; actualAt: Date } | null;
  /** 统计窗口：发布当天的上海自然日；还没登记回执时按今天 */
  window: BusinessDayWindow;
  binding: PromotionBindingView;
}

/** 取任务和它确认时锁定的推广入口，并核对归属。按普通内容发布的任务返回 null。 */
async function loadPromotionTask(tx: Tx, actor: Actor, taskId: string): Promise<PromotionTask | null> {
  const [task] = await tx
    .select({
      id: publishTaskTable.id,
      serial: publishTaskTable.serial,
      contentId: publishTaskTable.contentId,
      status: publishTaskTable.status,
      promotionBindingId: publishTaskTable.promotionBindingId,
    })
    .from(publishTaskTable)
    .where(eq(publishTaskTable.id, taskId));
  const [content] = task
    ? await tx
        .select({ ownerId: contentTable.ownerId })
        .from(contentTable)
        .where(eq(contentTable.id, task.contentId))
    : [];
  if (!task || !content) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
  assertOwned(actor, content.ownerId);
  if (!task.promotionBindingId) return null;
  const [binding] = await tx
    .select(bindingColumns)
    .from(promotionBindingTable)
    .where(eq(promotionBindingTable.id, task.promotionBindingId));
  if (!binding) return null;
  const [receipt] = await tx
    .select({ postUrl: receiptTable.postUrl, actualAt: receiptTable.actualAt })
    .from(receiptTable)
    .where(and(eq(receiptTable.taskId, task.id), eq(receiptTable.status, "valid")))
    .limit(1);
  return {
    id: task.id,
    code: formatCode("PUB", task.serial),
    status: task.status,
    receipt: receipt ? { postUrl: receipt.postUrl, actualAt: new Date(receipt.actualAt) } : null,
    window: businessDayWindow(receipt ? new Date(receipt.actualAt) : new Date()),
    binding: toBindingView(binding),
  };
}

async function loadFunnel(tx: Tx, promotion: PromotionTask): Promise<PromotionFunnelView> {
  const { binding, window } = promotion;
  const metrics = await countEvents(tx, [binding.entryCode], window.start, window.end);
  const key = reportKey(binding);
  const reports = {
    ios: await currentReport(tx, { ...key, platform: "ios" }, window.day),
    android: await currentReport(tx, { ...key, platform: "android" }, window.day),
  };
  return {
    task: { id: promotion.id, code: promotion.code, status: promotion.status, receipt: promotion.receipt },
    entry: { type: binding.entryType, code: binding.entryCode, config: binding.config },
    window: { day: window.day, start: window.start, end: window.end },
    ...metrics,
    reports,
    acceptance: acceptanceOf(metrics, reports),
  };
}

/** 某个 App 推广任务的推广漏斗；按普通内容发布的任务返回 null。 */
export async function getFunnel(db: Db, actor: Actor, taskId: string): Promise<PromotionFunnelView | null> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    const promotion = await loadPromotionTask(tx, actor, taskId);
    return promotion ? loadFunnel(tx, promotion) : null;
  });
}

/**
 * 分段验收：跳转段有人真的到达过落地页、并且从落地页跳到过商店，才算链路打通；
 * 下载归因以官方结果为准，两端都有核验过的结果才算，官方确认的 0 也算。
 */
function acceptanceOf(
  metrics: PromotionMetrics,
  reports: Record<StorePlatform, StoreReportView | null>,
): PromotionAcceptance {
  const jumpVerified = metrics.arrivals > 0 && metrics.storeClicks.ios + metrics.storeClicks.android > 0;
  return {
    jump: jumpVerified ? "verified" : "pending",
    downloads:
      reports.ios?.status === "verified" && reports.android?.status === "verified" ? "verified" : "pending",
  };
}

/** 引用了某个活动的发布任务：按确认时锁定的入口配置找。 */
async function campaignTasks(tx: Tx, campaignCode: string) {
  const tasks = await tx
    .select({
      id: publishTaskTable.id,
      serial: publishTaskTable.serial,
      entryType: promotionBindingTable.entryType,
      entryCode: promotionBindingTable.entryCode,
    })
    .from(publishTaskTable)
    .innerJoin(promotionBindingTable, eq(publishTaskTable.promotionBindingId, promotionBindingTable.id))
    .where(sql`${promotionBindingTable.config}->>'campaignCode' = ${campaignCode}`)
    .orderBy(publishTaskTable.serial);
  return tasks.map((task) => ({
    id: task.id,
    code: formatCode("PUB", task.serial),
    entryType: task.entryType,
    entryCode: task.entryCode,
  }));
}

/** 活动级的官方结果：共用主页入口只能确认到活动，不记到单篇帖子。 */
async function campaignReports(tx: Tx, campaignCode: string, day: string) {
  const key: ReportKey = { campaignCode, platform: "ios", attribution: "campaign", entryCode: null };
  return {
    ios: await currentReport(tx, key, day),
    android: await currentReport(tx, { ...key, platform: "android" }, day),
  };
}

/**
 * 共用主页汇总（交互原型 385-2）：从一条 App 推广任务看同一个活动的共用主页入口。
 * 活动编号以这个任务确认时锁定的配置为准，统计窗口也跟它一致，方便逐项对照；
 * 引用这个活动的任务一起列出，活动级的下载量不分摊给其中任何一篇帖子。
 */
export async function getCampaignFunnel(
  db: Db,
  actor: Actor,
  taskId: string,
): Promise<PromotionCampaignView> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    const promotion = await loadPromotionTask(tx, actor, taskId);
    if (!promotion) throw new DomainError("CONFLICT", "这个任务按普通内容发布，没有共用主页汇总可看");
    const { campaignCode } = promotion.binding.config;
    const window = promotion.window;
    const metrics = await countEvents(tx, [campaignCode], window.start, window.end);
    const reports = await campaignReports(tx, campaignCode, window.day);
    return {
      task: { id: promotion.id, code: promotion.code },
      config: promotion.binding.config,
      entryCode: campaignCode,
      window: { day: window.day, start: window.start, end: window.end },
      tasks: await campaignTasks(tx, campaignCode),
      events: await recentEvents(tx, [campaignCode]),
      ...metrics,
      reports,
      acceptance: acceptanceOf(metrics, reports),
    };
  });
}

/** 契约已经保证非待回传的报告带齐状态和窗口；这里把类型收窄。 */
function officialWindow(input: SaveStoreReportInput) {
  const { status, windowStart, windowEnd, windowTimezone } = input;
  if (status && windowStart && windowEnd && windowTimezone) {
    return { status, windowStart, windowEnd, windowTimezone };
  }
  throw new DomainError("VALIDATION", "请补全官方报告的结果状态和统计窗口");
}

/**
 * 核对 / 导入官方商店数据（交互原型“核对 / 导入官方商店数据”）。从任务发起：
 * 活动、归属层级和推广编号取自任务确认时锁定的推广配置，填报人不能把活动的下载量记到单篇帖子上。
 * 同一业务键只留一份有效结果：重复报告更新旧的并留历史，几份结果不相加。
 */
export async function saveStoreReport(db: Db, actor: Actor, raw: unknown): Promise<PromotionFunnelView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(saveStoreReportInput, raw);
  try {
    return await db.transaction(async (tx) => {
      await lockOwner(tx, actor.userId);
      const promotion = await loadPromotionTask(tx, actor, input.taskId);
      if (!promotion) throw new DomainError("CONFLICT", "这个任务按普通内容发布，没有商店数据可登记");

      // 同一请求重复提交：不新增也不改动，返回当前结果。
      const [replayed] = await tx
        .select({ id: storeReportTable.id })
        .from(storeReportTable)
        .where(
          and(eq(storeReportTable.requestId, input.requestId), eq(storeReportTable.verifiedBy, actor.userId)),
        )
        .limit(1);
      if (!replayed) {
        const key: ReportKey = {
          ...reportKey(promotion.binding, input.campaign),
          platform: input.platform,
        };
        // 官方还没回传（“保留下载归因待验”）：只记状态，窗口先按统计窗口算，指标一律留空。
        const spec = input.pending
          ? {
              status: "pending" as const,
              windowStart: promotion.window.day,
              windowEnd: promotion.window.day,
              windowTimezone: BUSINESS_TIME_ZONE,
            }
          : officialWindow(input);
        if (spec.status !== "verified") {
          // 未核验的报告不能盖掉同一天已经核验过的结果；要更正请重新导入并核验。
          const [verified] = await tx
            .select({ id: storeReportTable.id })
            .from(storeReportTable)
            .where(
              and(
                reportWhere(key),
                eq(storeReportTable.status, "verified"),
                lte(storeReportTable.windowStart, spec.windowStart),
                sql`${storeReportTable.windowEnd} >= ${spec.windowStart}`,
              ),
            )
            .limit(1);
          if (verified) {
            throw new DomainError(
              "CONFLICT",
              `${spec.windowStart} 这一天已经有核验过的官方结果，不能用未核验的报告覆盖；需要更正请重新导入并核验`,
            );
          }
        }
        // 同一业务键的旧结果停用但保留：历史都在，只是不再展示，也绝不与新的相加。
        const [current] = await tx
          .select({ id: storeReportTable.id, status: storeReportTable.status })
          .from(storeReportTable)
          .where(
            and(
              reportWhere(key),
              eq(storeReportTable.windowStart, spec.windowStart),
              eq(storeReportTable.windowEnd, spec.windowEnd),
              eq(storeReportTable.windowTimezone, spec.windowTimezone),
            ),
          )
          .limit(1);
        if (current) {
          await tx.update(storeReportTable).set({ active: false }).where(eq(storeReportTable.id, current.id));
        }
        const [row] = await tx
          .insert(storeReportTable)
          .values({
            campaignCode: key.campaignCode,
            platform: key.platform,
            attribution: key.attribution,
            entryCode: key.entryCode,
            windowStart: spec.windowStart,
            windowEnd: spec.windowEnd,
            windowTimezone: spec.windowTimezone,
            metrics: input.pending
              ? {}
              : {
                  storeVisits: input.storeVisits,
                  installClicks: input.installClicks,
                  installs: input.installs,
                },
            status: spec.status,
            source: input.pending ? "" : (input.source ?? ""),
            evidenceUrl: input.pending ? null : input.evidenceUrl,
            note: input.note,
            verifiedBy: actor.userId,
            requestId: input.requestId,
          })
          .returning({ id: storeReportTable.id });
        if (!row) throw new DomainError("INTERNAL", "官方商店数据写入失败");
        await writeAudit(tx, {
          actor,
          objectType: "store_report",
          objectId: row.id,
          action: "promotion.store_report",
          fromStatus: current?.status ?? null,
          toStatus: spec.status,
          requestId: input.requestId,
          metadata: {
            taskId: promotion.id,
            platform: key.platform,
            attribution: key.attribution,
            entryCode: key.entryCode,
            windowStart: spec.windowStart,
            windowEnd: spec.windowEnd,
            windowTimezone: spec.windowTimezone,
          },
        });
      }
      return loadFunnel(tx, promotion);
    });
  } catch (error) {
    // 同一个人同时提交两份相同业务键的报告：后到的等前一个提交后撞上唯一约束，提示刷新查看。
    if (isUniqueViolation(error)) {
      throw new DomainError("CONFLICT", "这份官方结果正在保存，请刷新后查看");
    }
    throw error;
  }
}

/** 某些入口最近的跳转与到达记录，新的在前；重试等排除记录一并列出，但不计入统计。 */
async function recentEvents(tx: Tx, entryCodes: string[]): Promise<PromotionEventView[]> {
  if (entryCodes.length === 0) return [];
  const rows = await tx
    .select({
      serial: promotionEventTable.serial,
      kind: promotionEventTable.kind,
      platform: promotionEventTable.platform,
      counted: promotionEventTable.counted,
      excludeReason: promotionEventTable.excludeReason,
      occurredAt: promotionEventTable.occurredAt,
    })
    .from(promotionEventTable)
    .where(inArray(promotionEventTable.entryCode, entryCodes))
    .orderBy(desc(promotionEventTable.serial))
    .limit(CLICK_LOG_LIMIT);
  return rows.map((row) => ({
    code: formatCode("ACT", row.serial),
    kind: row.kind,
    platform: row.platform === "ios" || row.platform === "android" ? row.platform : null,
    counted: row.counted,
    excludeReason: row.excludeReason,
    occurredAt: row.occurredAt,
  }));
}

/** 某个任务那条入口的跳转与到达记录；按普通内容发布的任务没有记录。 */
export async function listClicks(db: Db, actor: Actor, taskId: string): Promise<PromotionEventView[]> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    const promotion = await loadPromotionTask(tx, actor, taskId);
    return promotion ? recentEvents(tx, [promotion.binding.entryCode]) : [];
  });
}

/** 运营总览的“查看平台跳转记录”：当前这个活动下所有入口的记录，新的在前。 */
export async function listCampaignClicks(db: Db, actor: Actor): Promise<PromotionEventView[]> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    const config = await readConfig(await getSetting<unknown>(tx, SETTING_KEYS.appPromotion));
    return config ? recentEvents(tx, await campaignEntryCodes(tx, config.campaignCode)) : [];
  });
}

/** 属于某个活动的全部入口编号：独立帖子的推广编号，加上共用主页入口的活动编号。 */
async function campaignEntryCodes(tx: Tx, campaignCode: string): Promise<string[]> {
  const entries = await tx
    .select({ entryCode: promotionBindingTable.entryCode })
    .from(promotionBindingTable)
    .where(sql`${promotionBindingTable.config}->>'campaignCode' = ${campaignCode}`);
  return entries.map((entry) => entry.entryCode);
}

/**
 * 运营总览（交互原型“运营总览 · App 推广效果”）：当前这个活动下全部入口在某一天的
 * 过程指标，加上活动级的官方结果。按日期筛选；不填就是今天。
 */
export async function getPromotionOverview(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<PromotionOverviewView> {
  requireScope(actor, "publish:confirm");
  const query = parseInput(promotionOverviewQuery, raw);
  const today = businessDayWindow(new Date());
  const range = query.day ? businessDayRange(query.day) : today;
  if (!range) throw new DomainError("VALIDATION", "日期格式应为 YYYY-MM-DD");
  const window = { day: query.day ?? today.day, start: range.start, end: range.end };
  return db.transaction(async (tx) => {
    const config = await readConfig(await getSetting<unknown>(tx, SETTING_KEYS.appPromotion));
    const view: PromotionOverviewView = {
      config,
      window,
      tasks: [],
      entryVisits: 0,
      arrivals: 0,
      uniqueSessions: 0,
      storeClicks: { ios: 0, android: 0 },
      reports: { ios: null, android: null },
    };
    if (!config) return view;
    const metrics = await countEvents(
      tx,
      await campaignEntryCodes(tx, config.campaignCode),
      window.start,
      window.end,
    );
    return {
      ...view,
      ...metrics,
      reports: await campaignReports(tx, config.campaignCode, window.day),
      tasks: await campaignTasks(tx, config.campaignCode),
    };
  });
}
