// V4.11.5 / V4.11.6 多周期四区运营总览、官方报表 CSV 预览与幂等导入、外部只读指标与同步状态（PRD 3.2.7 / 3.5.5.3 / 4.5.3 / 4.5.4）。

import {
  auditLogTable,
  channelAccountTable,
  contentTable,
  contentVersionTable,
  type Db,
  promotionBindingTable,
  promotionChannelTargetTable,
  promotionEventTable,
  promotionExternalMetricTable,
  promotionMasterLinkTable,
  promotionMasterLinkVersionTable,
  promotionPlatformTable,
  promotionSyncStateTable,
  publishTaskTable,
  receiptTable,
  storeReportTable,
  type Tx,
} from "@geo-platform/db";
import {
  type AppPromotionConfig,
  addDaysYmd,
  businessDayRange,
  businessDayWindow,
  DomainError,
  type ExternalMetricSource,
  formatCode,
  type IosFallbackMode,
  importStoreReportsCsvInput,
  isValidYmd,
  type PromotionMode,
  type PromotionOverviewQuery,
  type PublishPlacement,
  previewStoreReportsCsvInput,
  type ResolvedPeriodWindow,
  resolvePeriodWindow,
  type StorePlatform,
  type StoreReportStatus,
  saveExternalMetricInput,
  type TrafficType,
} from "@geo-platform/shared";
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { type Actor, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { getSetting, SETTING_KEYS } from "../catalog.ts";
import { lockOwner } from "../owner-lock.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import { ensureBuiltinPlatforms, resolveMasterUrl } from "./master-links.ts";

export interface SyncStateView {
  connectorKey: string;
  displayName: string;
  mode: "auto" | "csv" | "manual";
  status: string;
  lastSuccessAt: Date | null;
  latestBusinessDate: string | null;
  errorMessage: string | null;
  coverageNote: string;
  updatedAt: Date;
}

export interface ExternalMetricView {
  id: string;
  source: ExternalMetricSource;
  scopeType: string;
  scopeKey: string;
  canonicalKey: string;
  windowStart: string;
  windowEnd: string;
  windowTimezone: string;
  status: StoreReportStatus;
  currency: string | null;
  metrics: Record<string, number | null>;
  trackingId: string | null;
  adId: string | null;
  paidType: string;
  evidenceUrl: string | null;
  note: string;
  createdAt: Date;
}

export interface CsvPreviewRow {
  rowNumber: number;
  store: string;
  app: string;
  campaign: string;
  scope: string;
  sourceCode: string;
  trackingId: string;
  metric: string;
  start: string;
  end: string;
  timezone: string;
  rawValue: string;
  parsedValue: number | null;
  status: string;
  evidence: string;
  canonicalKey: string;
  outcome: "ready" | "duplicate" | "correction" | "invalid";
  errors: string[];
}

export interface CsvPreviewResult {
  rows: CsvPreviewRow[];
  summary: {
    total: number;
    ready: number;
    correction: number;
    duplicate: number;
    invalid: number;
  };
}

export interface CsvImportResult extends CsvPreviewResult {
  imported: {
    added: number;
    corrected: number;
    duplicates: number;
    invalid: number;
  };
}

export interface OverviewZone1View {
  validVisits: {
    current: number;
    prev: number | null;
    yoy: number | null;
    prevDeltaPct: number | null;
    yoyDeltaPct: number | null;
    prevComparable: boolean;
    prevReason: string | null;
    yoyComparable: boolean;
    yoyReason: string | null;
    excludedCount: number;
    unrecognizedCount: number;
    landingArrivals: number;
  };
  iosInstalls: {
    value: number | null;
    storeVisits: number | null;
    status: StoreReportStatus | "plain_store_clicks_only" | "unreported" | "not_attributable";
    scopeLabel: string;
    windowLabel: string | null;
    note: string;
  };
  androidAcquisitions: {
    value: number | null;
    storeVisits: number | null;
    installClicks: number | null;
    status: StoreReportStatus | "unreported" | "not_attributable";
    scopeLabel: string;
    windowLabel: string | null;
    note: string;
  };
  firstSuccessfulSaves: {
    value: number | null;
    firstOpens: number | null;
    revisits: number | null;
    status: StoreReportStatus | "unreported" | "not_attributable";
    scopeLabel: string;
    note: string;
  };
  metaAdsSpend: {
    items: {
      currency: string;
      spend: number;
      impressions: number;
      linkClicks: number;
      ctrPct: number | null;
      cpc: number | null;
    }[];
    status: "verified" | "unreported" | "not_attributable";
    note: string;
  };
  trend: {
    key: string;
    label: string;
    startDay: string;
    endDay: string;
    future: boolean;
    validVisits: number | null;
    prevLabel: string | null;
    prevValidVisits: number | null;
  }[];
}

export interface OverviewPlatformRankRow {
  sourceCode: string;
  displayName: string;
  enabled: boolean;
  isBuiltin: boolean;
  validVisits: number;
  visitSharePct: number;
  iosVisits: number;
  androidVisits: number;
  otherVisits: number;
  publishedTaskCount: number;
  iosInstalls: number | null;
  iosScopeLabel: string;
  androidAcquisitions: number | null;
  androidScopeLabel: string;
  /** 第一方访问次数与官方归因口径不一致时固定为 null（页面展示 —） */
  conversionRate: number | null;
}

export interface OverviewUnrecognizedRow {
  validVisits: number;
  missingSrcVisits: number;
  invalidSrcVisits: number;
  iosVisits: number;
  androidVisits: number;
  otherVisits: number;
}

export interface OverviewContentRankRow {
  contentId: string;
  contentCode: string;
  title: string;
  masterLinkId: string | null;
  promotionCode: string | null;
  trackingId: string;
  slug: string | null;
  masterUrl: string | null;
  configVersion: number;
  mode: PromotionMode;
  iosFallbackMode: IosFallbackMode;
  validVisits: number;
  platformCount: number;
  publishedInstanceCount: number;
  iosInstalls: number | null;
  iosScopeLabel: string;
  androidAcquisitions: number | null;
  androidScopeLabel: string;
  platforms: {
    sourceCode: string;
    displayName: string;
    validVisits: number;
    iosVisits: number;
    androidVisits: number;
    otherVisits: number;
    tasks: {
      taskId: string;
      taskCode: string;
      status: string;
      postUrl: string | null;
    }[];
  }[];
}

export interface OverviewOsDistributionView {
  totalValidVisits: number;
  ios: { count: number; pct: number };
  android: { count: number; pct: number };
  other: { count: number; pct: number };
  targetStoreJumps: {
    ios: number;
    android: number;
    dualStorePage: number;
  };
}

const DEFAULT_CONNECTORS: readonly {
  connectorKey: string;
  displayName: string;
  mode: "auto" | "csv" | "manual";
  coverageNote: string;
}[] = [
  {
    connectorKey: "first_party_links",
    displayName: "自研智能推广链接服务 (/r)",
    mode: "auto",
    coverageNote: "第一方有效推广访问、渠道尾缀与设备 OS 实时主源",
  },
  {
    connectorKey: "app_store_connect",
    displayName: "App Store Connect 官方报告",
    mode: "csv",
    coverageNote: "iOS 归因首次下载（First Time Downloads），支持 CSV 核验兜底",
  },
  {
    connectorKey: "play_console",
    displayName: "Google Play Console 官方报告",
    mode: "csv",
    coverageNote: "Android 实际获客（Store listing acquisitions），安装按钮点击单列",
  },
  {
    connectorKey: "meta_ads",
    displayName: "Meta Marketing API（只读）",
    mode: "auto",
    coverageNote: "广告花费、展示与链接点击，按币种分列不混加",
  },
  {
    connectorKey: "app_analytics",
    displayName: "App 内业务事件分析",
    mode: "auto",
    coverageNote: "App 整体首次打开与首次成功保存，无渠道归因时不按平台复制",
  },
];

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

function deltaPct(current: number, baseline: number | null): number | null {
  if (baseline === null || baseline <= 0) return null;
  return Math.round(((current - baseline) / baseline) * 1000) / 10;
}

/** 标准 CSV 解析：去 BOM、支持双引号包裹、双引号转义与跨行单元格。 */
function parseCsvMatrix(rawText: string): { headers: string[]; rows: string[][] } {
  const src = rawText.replace(/^\uFEFF/, "");
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (ch === '"') {
      if (inQuotes && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) lines.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new DomainError("VALIDATION", "CSV 引号未闭合，请检查文件格式");
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) lines.push(row);
  if (lines.length < 2) throw new DomainError("VALIDATION", "CSV 缺少表头或有效数据行");

  const headers = (lines[0] ?? []).map((h) => h.trim().toLowerCase());
  return { headers, rows: lines.slice(1) };
}

const REQUIRED_CSV_HEADERS = [
  "store",
  "app",
  "campaign",
  "scope",
  "source_code",
  "metric",
  "start",
  "end",
  "timezone",
  "value",
  "status",
  "evidence",
] as const;

interface EvaluatedCsvRow extends CsvPreviewRow {
  dbAttribution: "campaign" | "post" | "channel";
  resolvedCampaignCode: string;
  resolvedEntryCode: string | null;
  resolvedSourceCode: string | null;
  metricField: "installs" | "storeVisits" | "installClicks";
  existingReportId: string | null;
  existingMetrics: Record<string, unknown>;
}

async function evaluateStoreReportsCsvInTx(tx: Tx, csvText: string): Promise<EvaluatedCsvRow[]> {
  await ensureBuiltinPlatforms(tx);
  const { headers, rows } = parseCsvMatrix(csvText);
  for (const required of REQUIRED_CSV_HEADERS) {
    if (!headers.includes(required)) {
      throw new DomainError("VALIDATION", `CSV 缺少必要列：${required}`);
    }
  }

  const rawConfig = await getSetting<AppPromotionConfig>(tx, SETTING_KEYS.appPromotion);
  const platforms = await tx.select().from(promotionPlatformTable);
  const platformSet = new Set(platforms.map((p) => p.sourceCode));
  const masterLinks = await tx.select().from(promotionMasterLinkTable);
  const versions =
    masterLinks.length > 0
      ? await tx
          .select()
          .from(promotionMasterLinkVersionTable)
          .where(
            inArray(
              promotionMasterLinkVersionTable.masterLinkId,
              masterLinks.map((m) => m.id),
            ),
          )
      : [];
  const channelTargets =
    masterLinks.length > 0
      ? await tx
          .select()
          .from(promotionChannelTargetTable)
          .where(
            inArray(
              promotionChannelTargetTable.masterLinkId,
              masterLinks.map((m) => m.id),
            ),
          )
      : [];
  const activeReports = await tx.select().from(storeReportTable).where(eq(storeReportTable.active, true));

  const today = businessDayWindow(new Date()).day;
  const evaluated: EvaluatedCsvRow[] = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const rawRow = rows[idx] ?? [];
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (key) record[key] = (rawRow[c] ?? "").trim();
    }

    const errors: string[] = [];
    const store = (record.store ?? "").toLowerCase();
    const app = record.app ?? "";
    const campaign = record.campaign ?? "";
    const rawScope = (record.scope ?? "").toLowerCase();
    const sourceCode = (record.source_code ?? "").toLowerCase();
    const trackingCol = record.tracking_id || record.entry_code || "";
    const metric = record.metric ?? "";
    const start = record.start ?? "";
    const end = record.end ?? "";
    const timezone = record.timezone ?? "";
    const rawValue = record.value ?? "";
    const status = (record.status ?? "").toLowerCase();
    const evidence = record.evidence ?? "";

    if (store !== "ios" && store !== "android") {
      errors.push("store 仅支持 ios 或 android");
    }

    if (!app) {
      errors.push("app 不能为空");
    } else if (rawConfig) {
      const allowedApps = [rawConfig.appId, rawConfig.appName, "gutta", "gutta_app"]
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      if (
        !allowedApps.some(
          (a) => a === app.toLowerCase() || rawConfig.appName.toLowerCase().includes(app.toLowerCase()),
        )
      ) {
        errors.push(`app（${app}）与当前配置的 App 不匹配`);
      }
    }

    let dbAttribution: "campaign" | "post" | "channel" = "campaign";
    if (rawScope === "shared" || rawScope === "campaign") {
      dbAttribution = "campaign";
    } else if (rawScope === "content" || rawScope === "post") {
      dbAttribution = "post";
    } else if (rawScope === "channel") {
      dbAttribution = "channel";
    } else {
      errors.push("scope 仅支持 content、channel 或 shared");
    }

    // 定位对应的主链接与活动编号
    const matchedLink =
      masterLinks.find(
        (m) =>
          (trackingCol && (m.trackingId === trackingCol || m.slug === trackingCol.toLowerCase())) ||
          m.trackingId === campaign ||
          m.slug === campaign.toLowerCase(),
      ) ??
      (() => {
        const byActivity = masterLinks.filter(
          (m) => m.activityId.toLowerCase() === campaign.toLowerCase() && m.entryType === "post",
        );
        return byActivity.length === 1 ? byActivity[0] : undefined;
      })();

    const resolvedCampaignCode = matchedLink?.activityId ?? rawConfig?.campaignCode ?? campaign;
    if (!resolvedCampaignCode) {
      errors.push("campaign 不能为空");
    } else if (rawConfig && !matchedLink && campaign.toLowerCase() !== rawConfig.campaignCode.toLowerCase()) {
      errors.push(`campaign（${campaign}）与已配置的活动或主链接不匹配`);
    }

    let resolvedEntryCode: string | null = null;
    let resolvedSourceCode: string | null = null;

    if (dbAttribution === "post" || dbAttribution === "channel") {
      resolvedEntryCode = trackingCol || matchedLink?.trackingId || null;
      if (!resolvedEntryCode) {
        errors.push("内容级或渠道级报表无法定位唯一主链接，请补充 tracking_id 列或核对 campaign");
      }
    }

    if (dbAttribution === "channel") {
      if (!sourceCode || !platformSet.has(sourceCode)) {
        errors.push(`source_code（${sourceCode || "空"}）不在已配置的推广平台字典中`);
      } else {
        resolvedSourceCode = sourceCode;
        if (matchedLink) {
          const verifiedTarget = channelTargets.find(
            (ct) => ct.masterLinkId === matchedLink.id && ct.sourceCode === sourceCode && ct.verified,
          );
          if (!verifiedTarget) {
            errors.push(`主链接尚未核验 ${sourceCode} 的渠道独立官方目标，不能导入单渠道归因数据`);
          }
        }
      }
    }

    if (store === "ios" && matchedLink) {
      const activeVer = versions.find(
        (v) => v.masterLinkId === matchedLink.id && v.versionNo === matchedLink.activeVersionNo,
      );
      if (activeVer?.iosFallbackMode === "plain_store_clicks_only") {
        errors.push("该主链接当前处于 iOS 普通商店页仅点击降级模式，不能导入活动归因下载量");
      }
    }

    let metricField: "installs" | "storeVisits" | "installClicks" = "installs";
    const metricLower = metric.toLowerCase();
    if (store === "ios") {
      if (metricLower === "first time downloads" || metricLower === "installs") {
        metricField = "installs";
      } else if (metricLower === "store visits" || metricLower === "product page views") {
        metricField = "storeVisits";
      } else {
        errors.push("iOS 官方核心指标须为 First Time Downloads（或辅助指标 Store Visits）");
      }
    } else if (store === "android") {
      if (metricLower === "store listing acquisitions" || metricLower === "acquisitions") {
        metricField = "installs";
      } else if (metricLower === "store listing visitors" || metricLower === "store visits") {
        metricField = "storeVisits";
      } else if (metricLower === "install button clicks" || metricLower === "install clicks") {
        metricField = "installClicks";
      } else {
        errors.push(
          "Android 官方核心指标须为 Store listing acquisitions（或 Store listing visitors / Install button clicks）",
        );
      }
    }

    if (!isValidYmd(start) || !isValidYmd(end)) {
      errors.push("统计窗口 start / end 必须是有效的 YYYY-MM-DD 日期");
    } else if (end < start) {
      errors.push("统计窗口结束日期不能早于开始日期");
    } else if (end > today) {
      errors.push("官方报告窗口不能包含未来日期");
    }

    if (!timezone || !isValidTimeZone(timezone)) {
      errors.push("timezone 不是有效的时区名称");
    }

    const allowedStatuses = new Set(["verified", "pending", "insufficient", "no_access", "failed"]);
    if (!allowedStatuses.has(status)) {
      errors.push("status 仅支持 verified、pending、insufficient、no_access、failed");
    }

    let parsedValue: number | null = null;
    if (status === "verified") {
      if (!/^\d+$/.test(rawValue)) {
        errors.push("已核验（verified）的数值必须是非负整数，官方真实零请填 0");
      } else {
        parsedValue = Number(rawValue);
      }
      if (!evidence) {
        errors.push("已核验记录必须填写官方导出文件名或证据标识");
      }
    } else if (rawValue !== "") {
      errors.push("待回传、样本不足或失败状态的数值必须留空，不能填 0");
    }

    const canonicalKey = [
      resolvedCampaignCode,
      store,
      dbAttribution,
      resolvedEntryCode ?? "",
      resolvedSourceCode ?? "",
      start,
      end,
      timezone,
    ].join(":");

    const existing = activeReports.find(
      (r) =>
        r.campaignCode === resolvedCampaignCode &&
        r.platform === store &&
        r.attribution === dbAttribution &&
        (r.entryCode ?? null) === resolvedEntryCode &&
        (r.sourceCode ?? null) === resolvedSourceCode &&
        r.windowStart === start &&
        r.windowEnd === end &&
        r.windowTimezone === timezone,
    );

    const existingMetrics = (existing?.metrics ?? {}) as Record<string, unknown>;
    const existingMetricVal =
      typeof existingMetrics[metricField] === "number" ? (existingMetrics[metricField] as number) : null;

    if (existing && existing.status === "verified" && status !== "verified") {
      errors.push("同一业务键已有核验过的官方结果，不能用未核验状态覆盖");
    }

    let outcome: CsvPreviewRow["outcome"] = "ready";
    if (errors.length > 0) {
      outcome = "invalid";
    } else if (existing && existing.status === status && existingMetricVal === parsedValue) {
      outcome = "duplicate";
    } else if (existing) {
      outcome = "correction";
    }

    evaluated.push({
      rowNumber: idx + 2,
      store,
      app,
      campaign,
      scope: rawScope,
      sourceCode,
      trackingId: resolvedEntryCode ?? "",
      metric,
      start,
      end,
      timezone,
      rawValue,
      parsedValue,
      status,
      evidence,
      canonicalKey,
      outcome,
      errors,
      dbAttribution,
      resolvedCampaignCode,
      resolvedEntryCode,
      resolvedSourceCode,
      metricField,
      existingReportId: existing?.id ?? null,
      existingMetrics,
    });
  }

  return evaluated;
}

function summarizeCsvRows(rows: readonly CsvPreviewRow[]): CsvPreviewResult["summary"] {
  return {
    total: rows.length,
    ready: rows.filter((r) => r.outcome === "ready").length,
    correction: rows.filter((r) => r.outcome === "correction").length,
    duplicate: rows.filter((r) => r.outcome === "duplicate").length,
    invalid: rows.filter((r) => r.outcome === "invalid").length,
  };
}

function stripInternalCsvFields(rows: readonly EvaluatedCsvRow[]): CsvPreviewRow[] {
  return rows.map(
    ({
      dbAttribution: _a,
      resolvedCampaignCode: _b,
      resolvedEntryCode: _c,
      resolvedSourceCode: _d,
      metricField: _e,
      existingReportId: _f,
      existingMetrics: _g,
      ...publicRow
    }) => publicRow,
  );
}

/** 预览并校验官方商店 CSV 报告（不落库，按真实业务键标注可导入、重复或更正）。 */
export async function previewStoreReportsCsv(db: Db, actor: Actor, raw: unknown): Promise<CsvPreviewResult> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(previewStoreReportsCsvInput, raw);
  return db.transaction(async (tx) => {
    const evaluated = await evaluateStoreReportsCsvInTx(tx, input.csv);
    const rows = stripInternalCsvFields(evaluated);
    return { rows, summary: summarizeCsvRows(rows) };
  });
}

/** 幂等导入官方商店 CSV 报告：按真实业务键去重，更正时保留旧版历史，不与任务/填报人/批次重复叠加。 */
export async function importStoreReportsCsv(db: Db, actor: Actor, raw: unknown): Promise<CsvImportResult> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(importStoreReportsCsvInput, raw);
  return db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const evaluated = await evaluateStoreReportsCsvInTx(tx, input.csv);
    const publicRows = stripInternalCsvFields(evaluated);
    const summary = summarizeCsvRows(publicRows);

    const [replayed] = await tx
      .select({ metadata: auditLogTable.metadata })
      .from(auditLogTable)
      .where(
        and(
          eq(auditLogTable.action, "promotion.store_report.csv_import"),
          eq(auditLogTable.requestId, input.requestId),
          eq(auditLogTable.actorId, actor.userId),
        ),
      )
      .limit(1);
    if (replayed) {
      const meta = (replayed.metadata ?? {}) as Record<string, unknown>;
      return {
        rows: publicRows,
        summary,
        imported: {
          added: typeof meta.added === "number" ? meta.added : 0,
          corrected: typeof meta.corrected === "number" ? meta.corrected : 0,
          duplicates: typeof meta.duplicates === "number" ? meta.duplicates : summary.duplicate,
          invalid: typeof meta.invalid === "number" ? meta.invalid : summary.invalid,
        },
      };
    }

    const actionable = evaluated.filter((r) => r.outcome === "ready" || r.outcome === "correction");
    if (actionable.length === 0 && summary.duplicate === 0) {
      throw new DomainError("VALIDATION", "CSV 中没有可导入的有效行，请先修正校验错误");
    }

    let added = 0;
    let corrected = 0;
    const touchedStores = new Set<StorePlatform>();
    let latestEndDay: string | null = null;

    for (const row of actionable) {
      const store = row.store as StorePlatform;
      touchedStores.add(store);
      if (!latestEndDay || row.end > latestEndDay) latestEndDay = row.end;

      // 同一 CSV 内如果有多行更新同一业务键的不同指标（例如同时导入 visits 与 installs），合并指标字段
      const [currentActive] = await tx
        .select({ id: storeReportTable.id, metrics: storeReportTable.metrics })
        .from(storeReportTable)
        .where(
          and(
            eq(storeReportTable.campaignCode, row.resolvedCampaignCode),
            eq(storeReportTable.platform, store),
            eq(storeReportTable.attribution, row.dbAttribution),
            row.resolvedEntryCode === null
              ? isNull(storeReportTable.entryCode)
              : eq(storeReportTable.entryCode, row.resolvedEntryCode),
            row.resolvedSourceCode === null
              ? isNull(storeReportTable.sourceCode)
              : eq(storeReportTable.sourceCode, row.resolvedSourceCode),
            eq(storeReportTable.windowStart, row.start),
            eq(storeReportTable.windowEnd, row.end),
            eq(storeReportTable.windowTimezone, row.timezone),
            eq(storeReportTable.active, true),
          ),
        )
        .limit(1);

      const baseMetrics =
        row.status === "verified" ? { ...((currentActive?.metrics ?? {}) as Record<string, unknown>) } : {};
      if (row.status === "verified") {
        baseMetrics[row.metricField] = row.parsedValue;
      }

      if (currentActive) {
        await tx
          .update(storeReportTable)
          .set({ active: false })
          .where(eq(storeReportTable.id, currentActive.id));
        corrected++;
      } else {
        added++;
      }

      const isHttpEvidence = /^https?:\/\//i.test(row.evidence);
      await tx.insert(storeReportTable).values({
        campaignCode: row.resolvedCampaignCode,
        platform: store,
        attribution: row.dbAttribution,
        entryCode: row.resolvedEntryCode,
        sourceCode: row.resolvedSourceCode,
        windowStart: row.start,
        windowEnd: row.end,
        windowTimezone: row.timezone,
        metrics: baseMetrics,
        status: row.status as StoreReportStatus,
        source: store === "ios" ? "App Store Connect (CSV)" : "Google Play Console (CSV)",
        evidenceUrl: isHttpEvidence ? row.evidence : null,
        note: isHttpEvidence ? input.note : `${row.evidence} · ${input.note}`,
        active: true,
        verifiedBy: actor.userId,
      });
    }

    const now = new Date();
    for (const store of touchedStores) {
      const connectorKey = store === "ios" ? "app_store_connect" : "play_console";
      const displayName = store === "ios" ? "App Store Connect 官方报告" : "Google Play Console 官方报告";
      await tx
        .insert(promotionSyncStateTable)
        .values({
          connectorKey,
          displayName,
          mode: "csv",
          status: "verified",
          lastSuccessAt: now,
          latestBusinessDate: latestEndDay,
          errorMessage: null,
          coverageNote: `CSV 核验导入（新增 ${added}，更正 ${corrected}）`,
        })
        .onConflictDoUpdate({
          target: promotionSyncStateTable.connectorKey,
          set: {
            mode: "csv",
            status: "verified",
            lastSuccessAt: now,
            latestBusinessDate: latestEndDay,
            errorMessage: null,
            coverageNote: `CSV 核验导入（新增 ${added}，更正 ${corrected}）`,
          },
        });
    }

    await writeAudit(tx, {
      actor,
      objectType: "store_report_csv",
      objectId: input.requestId,
      action: "promotion.store_report.csv_import",
      requestId: input.requestId,
      metadata: {
        added,
        corrected,
        duplicates: summary.duplicate,
        invalid: summary.invalid,
        note: input.note,
      },
    });

    return {
      rows: publicRows,
      summary,
      imported: {
        added,
        corrected,
        duplicates: summary.duplicate,
        invalid: summary.invalid,
      },
    };
  });
}

function toExternalMetricView(row: typeof promotionExternalMetricTable.$inferSelect): ExternalMetricView {
  const raw = (row.metrics ?? {}) as Record<string, unknown>;
  const metrics: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    metrics[k] = typeof v === "number" ? v : null;
  }
  return {
    id: row.id,
    source: row.source as ExternalMetricSource,
    scopeType: row.scopeType,
    scopeKey: row.scopeKey,
    canonicalKey: row.canonicalKey,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    windowTimezone: row.windowTimezone,
    status: row.status,
    currency: row.currency,
    metrics,
    trackingId: row.trackingId,
    adId: row.adId,
    paidType: row.paidType,
    evidenceUrl: row.evidenceUrl,
    note: row.note,
    createdAt: row.createdAt,
  };
}

/** 登记或同步外部只读指标（Meta Ads 币种花费、社媒原生指标、App 内分析事件），按 canonicalKey 幂等覆盖。 */
export async function saveExternalMetric(db: Db, actor: Actor, raw: unknown): Promise<ExternalMetricView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(saveExternalMetricInput, raw);
  const canonicalKey = [
    input.source,
    input.scopeType,
    input.scopeKey,
    input.currency ?? "-",
    input.windowStart,
    input.windowEnd,
    input.windowTimezone,
  ].join(":");

  try {
    return await db.transaction(async (tx) => {
      await lockOwner(tx, actor.userId);
      const [replayed] = await tx
        .select()
        .from(promotionExternalMetricTable)
        .where(
          and(
            eq(promotionExternalMetricTable.requestId, input.requestId),
            eq(promotionExternalMetricTable.verifiedBy, actor.userId),
          ),
        )
        .limit(1);
      if (replayed) return toExternalMetricView(replayed);

      const [existing] = await tx
        .select({ id: promotionExternalMetricTable.id })
        .from(promotionExternalMetricTable)
        .where(
          and(
            eq(promotionExternalMetricTable.canonicalKey, canonicalKey),
            eq(promotionExternalMetricTable.active, true),
          ),
        )
        .limit(1);
      if (existing) {
        await tx
          .update(promotionExternalMetricTable)
          .set({ active: false })
          .where(eq(promotionExternalMetricTable.id, existing.id));
      }

      const metricsPayload: Record<string, unknown> = {
        spend: input.spend ?? null,
        impressions: input.impressions ?? null,
        linkClicks: input.linkClicks ?? null,
        views: input.views ?? null,
        reach: input.reach ?? null,
        stickerClicks: input.stickerClicks ?? null,
        likes: input.likes ?? null,
        replies: input.replies ?? null,
        reposts: input.reposts ?? null,
        firstOpens: input.firstOpens ?? null,
        firstSuccessfulSaves: input.firstSuccessfulSaves ?? null,
        revisitsOrRerecords: input.revisitsOrRerecords ?? null,
      };

      const [inserted] = await tx
        .insert(promotionExternalMetricTable)
        .values({
          source: input.source,
          scopeType: input.scopeType,
          scopeKey: input.scopeKey,
          canonicalKey,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          windowTimezone: input.windowTimezone,
          status: input.status,
          currency: input.currency ?? null,
          metrics: metricsPayload,
          trackingId: input.trackingId ?? null,
          adId: input.adId ?? null,
          paidType: input.paidType,
          evidenceUrl: input.evidenceUrl,
          note: input.note,
          active: true,
          verifiedBy: actor.userId,
          requestId: input.requestId,
        })
        .returning();
      if (!inserted) throw new DomainError("INTERNAL", "外部指标写入失败");

      const connectorKey =
        input.source === "meta_ads"
          ? "meta_ads"
          : input.source === "app_analytics"
            ? "app_analytics"
            : `social_${input.source}`;
      const displayName =
        input.source === "meta_ads"
          ? "Meta Marketing API（只读）"
          : input.source === "app_analytics"
            ? "App 内业务事件分析"
            : `${input.source} 原生指标`;
      const now = new Date();
      await tx
        .insert(promotionSyncStateTable)
        .values({
          connectorKey,
          displayName,
          mode: "auto",
          status: input.status,
          lastSuccessAt: now,
          latestBusinessDate: input.windowEnd,
          errorMessage: null,
          coverageNote: `${input.windowStart} 至 ${input.windowEnd}`,
        })
        .onConflictDoUpdate({
          target: promotionSyncStateTable.connectorKey,
          set: {
            status: input.status,
            lastSuccessAt: now,
            latestBusinessDate: input.windowEnd,
            errorMessage: null,
            coverageNote: `${input.windowStart} 至 ${input.windowEnd}`,
          },
        });

      await writeAudit(tx, {
        actor,
        objectType: "promotion_external_metric",
        objectId: inserted.id,
        action: "promotion.external_metric.save",
        requestId: input.requestId,
        metadata: { source: input.source, canonicalKey, status: input.status },
      });
      return toExternalMetricView(inserted);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new DomainError("CONFLICT", "相同业务键的外部指标正在保存，请稍后重试");
    }
    throw error;
  }
}

export async function listSyncStatesInTx(tx: Tx): Promise<SyncStateView[]> {
  const rows = await tx.select().from(promotionSyncStateTable);
  const byKey = new Map(rows.map((r) => [r.connectorKey, r]));
  const result: SyncStateView[] = [];

  for (const def of DEFAULT_CONNECTORS) {
    const row = byKey.get(def.connectorKey);
    if (row) {
      result.push({
        connectorKey: row.connectorKey,
        displayName: row.displayName,
        mode: (row.mode as SyncStateView["mode"]) || def.mode,
        status: row.status,
        lastSuccessAt: row.lastSuccessAt,
        latestBusinessDate: row.latestBusinessDate,
        errorMessage: row.errorMessage,
        coverageNote: row.coverageNote || def.coverageNote,
        updatedAt: row.updatedAt,
      });
      byKey.delete(def.connectorKey);
    } else {
      result.push({
        connectorKey: def.connectorKey,
        displayName: def.displayName,
        mode: def.mode,
        status: def.connectorKey === "first_party_links" ? "verified" : "not_connected",
        lastSuccessAt: null,
        latestBusinessDate: null,
        errorMessage: null,
        coverageNote: def.coverageNote,
        updatedAt: new Date(0),
      });
    }
  }

  for (const extra of byKey.values()) {
    result.push({
      connectorKey: extra.connectorKey,
      displayName: extra.displayName,
      mode: (extra.mode as SyncStateView["mode"]) || "auto",
      status: extra.status,
      lastSuccessAt: extra.lastSuccessAt,
      latestBusinessDate: extra.latestBusinessDate,
      errorMessage: extra.errorMessage,
      coverageNote: extra.coverageNote,
      updatedAt: extra.updatedAt,
    });
  }
  return result;
}

/**
 * 同一归属范围下多份官方报表去重叠汇总：
 * 1. 只取统计窗口完整落入 [startDay, endDay] 的有效报告（绝不按日拆分跨期周报/月报）；
 * 2. 同一 (attribution, entryCode, sourceCode) 若存在重叠日期窗口，只保留最新核验的一份，绝不重复相加。
 */
function aggregateContainedStoreReports(
  reports: readonly (typeof storeReportTable.$inferSelect)[],
  platform: StorePlatform,
  startDay: string,
  endDay: string,
  filter: {
    entryCodes?: Set<string>;
    sourceCode?: string | null;
    allowShared?: boolean;
  },
): {
  installs: number | null;
  storeVisits: number | null;
  installClicks: number | null;
  status: StoreReportStatus | "unreported";
  scopeLabel: string;
  windowLabel: string | null;
} {
  const candidates = reports
    .filter((r) => {
      if (r.platform !== platform) return false;
      if (r.windowStart < startDay || r.windowEnd > endDay) return false;
      if (filter.sourceCode) {
        return (
          r.attribution === "channel" &&
          r.sourceCode === filter.sourceCode &&
          (!filter.entryCodes || (r.entryCode !== null && filter.entryCodes.has(r.entryCode)))
        );
      }
      if (filter.entryCodes) {
        if (r.entryCode && filter.entryCodes.has(r.entryCode)) return true;
        return Boolean(filter.allowShared && r.attribution === "campaign");
      }
      return true;
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.serial - a.serial);

  if (candidates.length === 0) {
    return {
      installs: null,
      storeVisits: null,
      installClicks: null,
      status: "unreported",
      scopeLabel: "未登记官方报表",
      windowLabel: null,
    };
  }

  // 按归属实体分组，每个实体内剔除与更新报告窗口重叠的旧报告；若同时存在渠道级和内容级重叠，优先更细或最新但绝不双计同一内容
  const chosen: (typeof storeReportTable.$inferSelect)[] = [];
  const byEntity = new Map<string, (typeof storeReportTable.$inferSelect)[]>();
  for (const r of candidates) {
    const entityKey =
      r.attribution === "campaign"
        ? `campaign:${r.campaignCode}`
        : `entry:${r.entryCode ?? ""}:${r.attribution === "channel" ? (r.sourceCode ?? "") : "all"}`;
    const list = byEntity.get(entityKey) ?? [];
    list.push(r);
    byEntity.set(entityKey, list);
  }

  // 如果同一个 entryCode 既有内容级汇总（all）又有单渠道拆分（channel），全量汇总时优先内容级完整值，避免与单渠道重复累加
  const contentLevelEntries = new Set<string>();
  if (!filter.sourceCode) {
    for (const r of candidates) {
      if (r.attribution === "post" && r.entryCode && r.status === "verified") {
        contentLevelEntries.add(r.entryCode);
      }
    }
  }

  for (const [entityKey, list] of byEntity.entries()) {
    if (!filter.sourceCode && entityKey.startsWith("entry:")) {
      const parts = entityKey.split(":");
      const entryCode = parts[1] ?? "";
      const subScope = parts[2] ?? "";
      if (subScope !== "all" && contentLevelEntries.has(entryCode)) {
        continue;
      }
    }
    const acceptedForEntity: (typeof storeReportTable.$inferSelect)[] = [];
    for (const item of list) {
      const overlaps = acceptedForEntity.some(
        (acc) => item.windowStart <= acc.windowEnd && acc.windowStart <= item.windowEnd,
      );
      if (!overlaps) acceptedForEntity.push(item);
    }
    chosen.push(...acceptedForEntity);
  }

  const verifiedRows = chosen.filter((r) => r.status === "verified");
  const firstVerified = verifiedRows[0];
  if (!firstVerified) {
    const top = chosen[0];
    if (!top) {
      return {
        installs: null,
        storeVisits: null,
        installClicks: null,
        status: "unreported",
        scopeLabel: "未登记官方报表",
        windowLabel: null,
      };
    }
    return {
      installs: null,
      storeVisits: null,
      installClicks: null,
      status: top.status,
      scopeLabel:
        top.attribution === "channel"
          ? "内容 × 平台级"
          : top.attribution === "post"
            ? "内容级官方活动"
            : "共享活动级",
      windowLabel: `${top.windowStart} 至 ${top.windowEnd} (${top.windowTimezone})`,
    };
  }

  let installsSum: number | null = null;
  let visitsSum: number | null = null;
  let clicksSum: number | null = null;
  let minStart = firstVerified.windowStart;
  let maxEnd = firstVerified.windowEnd;
  const scopes = new Set<string>();

  for (const r of verifiedRows) {
    if (r.windowStart < minStart) minStart = r.windowStart;
    if (r.windowEnd > maxEnd) maxEnd = r.windowEnd;
    scopes.add(
      r.attribution === "channel"
        ? "内容 × 平台级"
        : r.attribution === "post"
          ? "内容级官方活动"
          : "共享活动级",
    );
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    if (typeof m.installs === "number") installsSum = (installsSum ?? 0) + m.installs;
    if (typeof m.storeVisits === "number") visitsSum = (visitsSum ?? 0) + m.storeVisits;
    if (typeof m.installClicks === "number") clicksSum = (clicksSum ?? 0) + m.installClicks;
  }

  return {
    installs: installsSum,
    storeVisits: visitsSum,
    installClicks: clicksSum,
    status: "verified",
    scopeLabel: [...scopes].join(" + "),
    windowLabel: `${minStart} 至 ${maxEnd} (${firstVerified.windowTimezone})`,
  };
}

/** 计算 V4.11.6 多周期四区运营总览。 */
export async function computeMultiPeriodOverviewInTx(
  tx: Tx,
  query: PromotionOverviewQuery,
  config: AppPromotionConfig | null,
): Promise<{
  period: ResolvedPeriodWindow;
  filters: {
    platform: string | null;
    contentId: string | null;
    account: string | null;
    placement: "all" | PublishPlacement;
    trafficType: "all" | TrafficType;
    publishInstance: string | null;
    coverageStatus: "all" | "verified" | "pending" | "insufficient" | "no_access";
    mode: "all" | "direct" | "landing";
    sourceDetection: "all" | "valid_src" | "unrecognized";
    sortBy: "visits" | "ios_installs" | "android_acquisitions";
    videoSortBy: "visits" | "platforms" | "instances";
  };
  filterOptions: {
    accounts: { id: string; platform: string; handle: string; displayName: string }[];
    instances: { taskId: string; taskCode: string; platform: string; placement: string }[];
    contents: { contentId: string; contentCode: string; title: string }[];
  };
  zone1: OverviewZone1View;
  zone2: {
    platforms: OverviewPlatformRankRow[];
    unrecognized: OverviewUnrecognizedRow | null;
  };
  zone3: OverviewContentRankRow[];
  zone4: OverviewOsDistributionView;
  syncStates: SyncStateView[];
}> {
  await ensureBuiltinPlatforms(tx);
  const resolved = resolvePeriodWindow({
    period: query.period,
    day: query.day,
    start: query.start,
    end: query.end,
  });
  if ("error" in resolved) {
    throw new DomainError("VALIDATION", resolved.error);
  }

  const modeFilter = query.mode ?? "all";
  const platformFilter = query.platform && query.platform !== "all" ? query.platform.toLowerCase() : null;
  const contentFilter = query.contentId ?? null;
  const accountFilter = query.account && query.account !== "all" ? query.account.trim() : null;
  const placementFilter: "all" | PublishPlacement = query.placement ?? "all";
  const trafficFilter: "all" | TrafficType = query.trafficType ?? "all";
  const instanceFilter =
    query.publishInstance && query.publishInstance !== "all" ? query.publishInstance.trim() : null;
  const coverageFilter: "all" | "verified" | "pending" | "insufficient" | "no_access" =
    query.coverageStatus ?? "all";
  const sourceDetection = query.sourceDetection ?? "all";
  const sortBy = query.sortBy ?? "visits";
  const videoSortBy = query.videoSortBy ?? "visits";
  const hasSubChannelFilter = Boolean(
    accountFilter || placementFilter !== "all" || trafficFilter !== "all" || instanceFilter,
  );

  const platforms = await tx
    .select()
    .from(promotionPlatformTable)
    .orderBy(asc(promotionPlatformTable.sortOrder), asc(promotionPlatformTable.createdAt));
  const allAccounts = await tx
    .select({
      id: channelAccountTable.id,
      platform: channelAccountTable.platform,
      handle: channelAccountTable.handle,
      displayName: channelAccountTable.displayName,
    })
    .from(channelAccountTable)
    .orderBy(asc(channelAccountTable.createdAt));
  const masterLinks = await tx.select().from(promotionMasterLinkTable);
  const bindings = await tx.select().from(promotionBindingTable);
  const syncStates = await listSyncStatesInTx(tx);

  const masterLinkIds = masterLinks.map((m) => m.id);
  const versions =
    masterLinkIds.length > 0
      ? await tx
          .select()
          .from(promotionMasterLinkVersionTable)
          .where(inArray(promotionMasterLinkVersionTable.masterLinkId, masterLinkIds))
      : [];

  // 汇总每个 entryCode 所属的 contentId、模式（direct / landing）和主链接信息
  interface EntryMeta {
    entryCode: string;
    contentId: string | null;
    masterLinkId: string | null;
    mode: PromotionMode;
    iosFallbackMode: IosFallbackMode;
    configVersion: number;
  }
  const entryMetaMap = new Map<string, EntryMeta>();

  for (const b of bindings) {
    const cfgObj = (b.config ?? {}) as Record<string, unknown>;
    if (config && cfgObj.campaignCode && cfgObj.campaignCode !== config.campaignCode) continue;
    const rawMode = cfgObj.promotionMode;
    const mode: PromotionMode =
      rawMode === "direct" || rawMode === "landing" ? rawMode : b.masterLinkId ? "direct" : "landing";
    entryMetaMap.set(b.entryCode, {
      entryCode: b.entryCode,
      contentId: b.entryType === "shared_home" ? null : b.contentId,
      masterLinkId: b.masterLinkId,
      mode,
      iosFallbackMode:
        cfgObj.iosFallbackMode === "plain_store_clicks_only" ? "plain_store_clicks_only" : "campaign",
      configVersion: 1,
    });
  }

  for (const ml of masterLinks) {
    if (config && ml.activityId !== config.campaignCode) continue;
    const activeVer = versions.find((v) => v.masterLinkId === ml.id && v.versionNo === ml.activeVersionNo);
    const snap = (activeVer?.configSnapshot ?? {}) as Record<string, unknown>;
    const existing = entryMetaMap.get(ml.trackingId);
    const mode: PromotionMode = existing?.mode ?? (snap.promotionMode === "landing" ? "landing" : "direct");
    entryMetaMap.set(ml.trackingId, {
      entryCode: ml.trackingId,
      contentId: ml.contentId ?? existing?.contentId ?? null,
      masterLinkId: ml.id,
      mode,
      iosFallbackMode:
        activeVer?.iosFallbackMode === "plain_store_clicks_only" ? "plain_store_clicks_only" : "campaign",
      configVersion: ml.activeVersionNo,
    });
  }

  const allowedEntryCodes = [...entryMetaMap.values()]
    .filter((m) => {
      if (modeFilter !== "all" && m.mode !== modeFilter) return false;
      if (contentFilter && m.contentId !== contentFilter) return false;
      return true;
    })
    .map((m) => m.entryCode);
  const allowedEntrySet = new Set(allowedEntryCodes);

  // 加载与这些推广入口关联的稿件与发布任务，既供事件按账号/版位/流量/实例筛选，也供排名与筛选下拉使用
  const allEntryContentIds = [
    ...new Set([...entryMetaMap.values()].map((m) => m.contentId).filter((id): id is string => id !== null)),
  ];
  const allContentsForOverview =
    allEntryContentIds.length > 0
      ? await tx
          .select({
            id: contentTable.id,
            serial: contentTable.serial,
            currentVersionId: contentTable.currentVersionId,
          })
          .from(contentTable)
          .where(inArray(contentTable.id, allEntryContentIds))
      : [];
  const allPublishTasks =
    allEntryContentIds.length > 0
      ? await tx
          .select({
            id: publishTaskTable.id,
            serial: publishTaskTable.serial,
            contentId: publishTaskTable.contentId,
            status: publishTaskTable.status,
            accountId: publishTaskTable.accountId,
            placement: publishTaskTable.placement,
            trafficType: publishTaskTable.trafficType,
            promotionBindingId: publishTaskTable.promotionBindingId,
            platform: channelAccountTable.platform,
            handle: channelAccountTable.handle,
          })
          .from(publishTaskTable)
          .innerJoin(channelAccountTable, eq(channelAccountTable.id, publishTaskTable.accountId))
          .where(inArray(publishTaskTable.contentId, allEntryContentIds))
      : [];

  const taskMetaById = new Map(
    allPublishTasks.map((t) => [
      t.id,
      {
        ...t,
        code: formatCode("PUB", t.serial),
      },
    ]),
  );

  // 计算覆盖当前区间、环比区间和同比区间的最小查询范围，一次取出相关事件
  const candidateStarts = [resolved.start];
  const candidateEnds = [resolved.end];
  if (resolved.prev.comparable && resolved.prev.start && resolved.prev.end) {
    candidateStarts.push(resolved.prev.start);
    candidateEnds.push(resolved.prev.end);
  }
  if (resolved.yoy?.comparable && resolved.yoy.start && resolved.yoy.end) {
    candidateStarts.push(resolved.yoy.start);
    candidateEnds.push(resolved.yoy.end);
  }
  const minQueryStart = new Date(Math.min(...candidateStarts.map((d) => d.getTime())));
  const maxQueryEnd = new Date(Math.max(...candidateEnds.map((d) => d.getTime())));

  const allEvents =
    allowedEntryCodes.length > 0
      ? await tx
          .select()
          .from(promotionEventTable)
          .where(
            and(
              inArray(promotionEventTable.entryCode, allowedEntryCodes),
              gte(promotionEventTable.occurredAt, minQueryStart),
              lt(promotionEventTable.occurredAt, maxQueryEnd),
            ),
          )
      : [];

  const matchesEventFilters = (ev: typeof promotionEventTable.$inferSelect, ignorePlatform = false) => {
    if (!allowedEntrySet.has(ev.entryCode)) return false;
    if (ev.kind !== "smart_visit" && ev.kind !== "entry_visit") return false;
    if (coverageFilter !== "all" && coverageFilter !== "verified") return false;
    const isUnrecognized = ev.sourceCode === null;
    if (sourceDetection === "valid_src" && isUnrecognized) return false;
    if (sourceDetection === "unrecognized" && !isUnrecognized) return false;
    if (!ignorePlatform && platformFilter) {
      if (platformFilter === "unrecognized") {
        if (!isUnrecognized) return false;
      } else if (ev.sourceCode !== platformFilter) {
        return false;
      }
    }
    const linkedTask = ev.publishInstanceId ? taskMetaById.get(ev.publishInstanceId) : undefined;
    if (accountFilter) {
      if (!linkedTask) return false;
      const lower = accountFilter.toLowerCase();
      if (linkedTask.accountId !== accountFilter && linkedTask.handle.toLowerCase() !== lower) {
        return false;
      }
    }
    if (placementFilter !== "all") {
      if (!linkedTask || linkedTask.placement !== placementFilter) return false;
    }
    if (instanceFilter) {
      if (!linkedTask) return false;
      const upper = instanceFilter.toUpperCase();
      if (linkedTask.id !== instanceFilter && linkedTask.code.toUpperCase() !== upper) {
        return false;
      }
    }
    if (trafficFilter !== "all") {
      const evTraffic = linkedTask?.trafficType ?? "organic";
      if (evTraffic !== trafficFilter) return false;
    }
    return true;
  };

  const inRange = (at: Date, start: Date, end: Date) =>
    at.getTime() >= start.getTime() && at.getTime() < end.getTime();

  const currentValidVisits = allEvents.filter(
    (e) => e.counted && inRange(e.occurredAt, resolved.start, resolved.end) && matchesEventFilters(e),
  );
  const currentExcludedCount = allEvents.filter(
    (e) => !e.counted && inRange(e.occurredAt, resolved.start, resolved.end) && matchesEventFilters(e),
  ).length;
  const currentLandingArrivals = allEvents.filter(
    (e) =>
      e.counted &&
      e.kind === "landing_arrival" &&
      inRange(e.occurredAt, resolved.start, resolved.end) &&
      allowedEntrySet.has(e.entryCode),
  ).length;

  const prevStart = resolved.prev.start;
  const prevEnd = resolved.prev.end;
  const prevValidEvents =
    resolved.prev.comparable && prevStart && prevEnd
      ? allEvents.filter(
          (e) => e.counted && inRange(e.occurredAt, prevStart, prevEnd) && matchesEventFilters(e),
        )
      : null;
  const prevCount = prevValidEvents ? prevValidEvents.length : null;

  const yoyStart = resolved.yoy?.start ?? null;
  const yoyEnd = resolved.yoy?.end ?? null;
  const yoyCount =
    resolved.yoy?.comparable && yoyStart && yoyEnd
      ? allEvents.filter(
          (e) => e.counted && inRange(e.occurredAt, yoyStart, yoyEnd) && matchesEventFilters(e),
        ).length
      : null;

  const trend = resolved.buckets.map((bucket, idx) => {
    const validVisits = bucket.future
      ? null
      : currentValidVisits.filter((e) => inRange(e.occurredAt, bucket.start, bucket.end)).length;

    let prevLabel: string | null = null;
    let prevValidVisits: number | null = null;

    if (!bucket.future && prevValidEvents && resolved.prev.startDay && resolved.prev.endDay) {
      if (resolved.granularity === "day") {
        const prevDay = addDaysYmd(resolved.prev.startDay, idx);
        if (prevDay <= resolved.prev.endDay) {
          const prevRange = businessDayRange(prevDay);
          if (prevRange) {
            prevLabel = prevDay;
            prevValidVisits = prevValidEvents.filter((e) =>
              inRange(e.occurredAt, prevRange.start, prevRange.end),
            ).length;
          }
        }
      } else if (resolved.granularity === "month" && resolved.periodType === "year") {
        const prevYear = resolved.prev.startDay.slice(0, 4);
        const monthPart = bucket.key.slice(5, 7);
        const prevMonthStart = `${prevYear}-${monthPart}-01`;
        const lastDay = new Date(Date.UTC(Number(prevYear), Number(monthPart), 0)).getUTCDate();
        const rawPrevMonthEnd = `${prevYear}-${monthPart}-${String(lastDay).padStart(2, "0")}`;
        const cappedPrevMonthEnd =
          rawPrevMonthEnd < resolved.prev.endDay ? rawPrevMonthEnd : resolved.prev.endDay;
        if (prevMonthStart <= cappedPrevMonthEnd) {
          const rStart = businessDayRange(prevMonthStart);
          const rEnd = businessDayRange(cappedPrevMonthEnd);
          if (rStart && rEnd) {
            prevLabel = `${prevYear}-${monthPart}`;
            prevValidVisits = prevValidEvents.filter((e) =>
              inRange(e.occurredAt, rStart.start, rEnd.end),
            ).length;
          }
        }
      }
    }

    return {
      key: bucket.key,
      label: bucket.label,
      startDay: bucket.startDay,
      endDay: bucket.endDay,
      future: bucket.future,
      validVisits,
      prevLabel,
      prevValidVisits,
    };
  });

  // 读取活动下的官方商店报表与外部指标
  const rawStoreReports = config
    ? await tx
        .select()
        .from(storeReportTable)
        .where(and(eq(storeReportTable.campaignCode, config.campaignCode), eq(storeReportTable.active, true)))
    : [];
  const storeReports =
    coverageFilter === "all" ? rawStoreReports : rawStoreReports.filter((r) => r.status === coverageFilter);

  const externalMetrics = await tx
    .select()
    .from(promotionExternalMetricTable)
    .where(
      and(
        eq(promotionExternalMetricTable.active, true),
        gte(promotionExternalMetricTable.windowStart, resolved.effectiveStartDay),
        sql`${promotionExternalMetricTable.windowEnd} <= ${resolved.effectiveEndDay}`,
      ),
    );

  // Zone 1 卡片 2 & 3：iOS 官方首次下载、Android 实际获客
  const allPlainStoreOnly =
    allowedEntryCodes.length > 0 &&
    allowedEntryCodes.every((code) => entryMetaMap.get(code)?.iosFallbackMode === "plain_store_clicks_only");

  let iosCard: OverviewZone1View["iosInstalls"];
  let androidCard: OverviewZone1View["androidAcquisitions"];

  if (sourceDetection === "unrecognized" || platformFilter === "unrecognized") {
    iosCard = {
      value: null,
      storeVisits: null,
      status: "not_attributable",
      scopeLabel: "不可归因",
      windowLabel: null,
      note: "未识别渠道缺少有效推广尾缀，官方商店下载不归入未识别流量",
    };
    androidCard = {
      value: null,
      storeVisits: null,
      installClicks: null,
      status: "not_attributable",
      scopeLabel: "不可归因",
      windowLabel: null,
      note: "未识别渠道缺少有效推广尾缀，官方商店获客不归入未识别流量",
    };
  } else if (hasSubChannelFilter) {
    iosCard = {
      value: null,
      storeVisits: null,
      status: "not_attributable",
      scopeLabel: "所选维度不可归因",
      windowLabel: null,
      note: "官方商店报表不披露单账号、版位、自然/付费或单次发布实例维度，不按访问比例分摊",
    };
    androidCard = {
      value: null,
      storeVisits: null,
      installClicks: null,
      status: "not_attributable",
      scopeLabel: "所选维度不可归因",
      windowLabel: null,
      note: "官方商店报表不披露单账号、版位、自然/付费或单次发布实例维度，不按访问比例分摊",
    };
  } else {
    const reportFilter = {
      entryCodes: contentFilter ? allowedEntrySet : undefined,
      sourceCode: platformFilter,
      allowShared: !contentFilter && !platformFilter,
    };
    const iosAgg = aggregateContainedStoreReports(
      storeReports,
      "ios",
      resolved.effectiveStartDay,
      resolved.effectiveEndDay,
      reportFilter,
    );
    const androidAgg = aggregateContainedStoreReports(
      storeReports,
      "android",
      resolved.effectiveStartDay,
      resolved.effectiveEndDay,
      reportFilter,
    );

    if (allPlainStoreOnly && iosAgg.status === "unreported") {
      iosCard = {
        value: null,
        storeVisits: null,
        status: "plain_store_clicks_only",
        scopeLabel: "普通商店页（仅点击）",
        windowLabel: null,
        note: "当前推广配置使用 Apple 普通商店页降级，仅统计访问点击，不回填活动下载归因",
      };
    } else if (
      platformFilter &&
      iosAgg.status === "unreported" &&
      storeReports.some((r) => r.platform === "ios")
    ) {
      iosCard = {
        value: null,
        storeVisits: null,
        status: "not_attributable",
        scopeLabel: "仅内容/共享活动级",
        windowLabel: null,
        note: "官方报表仅核验到内容或活动级，未按该平台单独配置活动参数，不按访问比例分摊",
      };
    } else {
      iosCard = {
        value: iosAgg.installs,
        storeVisits: iosAgg.storeVisits,
        status: iosAgg.status,
        scopeLabel: iosAgg.scopeLabel,
        windowLabel: iosAgg.windowLabel,
        note:
          iosAgg.status === "verified"
            ? "数据源：App Store Connect（First Time Downloads）"
            : "仅完整落入所选周期的已核验报表计入，暂缺不记为 0",
      };
    }

    if (
      platformFilter &&
      androidAgg.status === "unreported" &&
      storeReports.some((r) => r.platform === "android")
    ) {
      androidCard = {
        value: null,
        storeVisits: null,
        installClicks: null,
        status: "not_attributable",
        scopeLabel: "仅内容/共享活动级",
        windowLabel: null,
        note: "官方报表仅核验到内容或活动级，未经官方渠道级 UTM 核验时不按平台拆分",
      };
    } else {
      androidCard = {
        value: androidAgg.installs,
        storeVisits: androidAgg.storeVisits,
        installClicks: androidAgg.installClicks,
        status: androidAgg.status,
        scopeLabel: androidAgg.scopeLabel,
        windowLabel: androidAgg.windowLabel,
        note:
          androidAgg.status === "verified"
            ? "数据源：Google Play Console（Store listing acquisitions）"
            : "安装按钮点击单列展示，不替代实际完成获客",
      };
    }
  }

  // Zone 1 卡片 4：App 内首次成功保存（按平台 / 内容 / 细分发布维度 / 未识别渠道筛选时不复制 App 整体值）
  let appSavesCard: OverviewZone1View["firstSuccessfulSaves"];
  if (
    platformFilter ||
    contentFilter ||
    hasSubChannelFilter ||
    sourceDetection !== "all" ||
    (coverageFilter !== "all" && coverageFilter !== "verified")
  ) {
    appSavesCard = {
      value: null,
      firstOpens: null,
      revisits: null,
      status: "not_attributable",
      scopeLabel: "App 整体（筛选下不复制）",
      note: "App 内首次成功保存无单平台、版位、实例或单条内容归因，筛选状态下不复制 App 整体数字",
    };
  } else {
    const appRows = externalMetrics
      .filter((m) => m.source === "app_analytics")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    // 去重叠窗口
    const dedupedApp: (typeof promotionExternalMetricTable.$inferSelect)[] = [];
    for (const r of appRows) {
      if (!dedupedApp.some((acc) => r.windowStart <= acc.windowEnd && acc.windowStart <= r.windowEnd)) {
        dedupedApp.push(r);
      }
    }
    const verifiedApp = dedupedApp.filter((r) => r.status === "verified");
    if (verifiedApp.length === 0) {
      appSavesCard = {
        value: null,
        firstOpens: null,
        revisits: null,
        status: dedupedApp[0]?.status ?? "unreported",
        scopeLabel: "App 整体",
        note: "待同步 App 内真实业务成功事件，不能由商店下载量反推",
      };
    } else {
      let saves: number | null = null;
      let opens: number | null = null;
      let revisits: number | null = null;
      for (const r of verifiedApp) {
        const m = (r.metrics ?? {}) as Record<string, unknown>;
        if (typeof m.firstSuccessfulSaves === "number") saves = (saves ?? 0) + m.firstSuccessfulSaves;
        if (typeof m.firstOpens === "number") opens = (opens ?? 0) + m.firstOpens;
        if (typeof m.revisitsOrRerecords === "number") revisits = (revisits ?? 0) + m.revisitsOrRerecords;
      }
      appSavesCard = {
        value: saves,
        firstOpens: opens,
        revisits,
        status: "verified",
        scopeLabel: "App 整体",
        note: "App 内真实成功业务事件汇总（非单帖归因）",
      };
    }
  }

  // Zone 1 卡片 5：Meta 广告花费（按币种分列，不混合相加；CTR = 总点击/总展示）
  let metaAdsCard: OverviewZone1View["metaAdsSpend"];
  const metaPlatformAllowed =
    !platformFilter || platformFilter === "instagram" || platformFilter === "facebook";
  if (
    !metaPlatformAllowed ||
    hasSubChannelFilter ||
    sourceDetection === "unrecognized" ||
    (coverageFilter !== "all" && coverageFilter !== "verified")
  ) {
    metaAdsCard = {
      items: [],
      status: "not_attributable",
      note: "当前筛选维度与 Meta 广告账期花费无一一归因关系，不复制整体广告花费",
    };
  } else {
    const metaRows = externalMetrics.filter((m) => {
      if (m.source !== "meta_ads" || m.status !== "verified") return false;
      if (contentFilter) {
        return m.trackingId !== null && allowedEntrySet.has(m.trackingId);
      }
      if (platformFilter) {
        return m.scopeType === "platform" && m.scopeKey.toLowerCase() === platformFilter;
      }
      return true;
    });
    if (metaRows.length === 0) {
      metaAdsCard = {
        items: [],
        status:
          (platformFilter || contentFilter) && externalMetrics.some((m) => m.source === "meta_ads")
            ? "not_attributable"
            : "unreported",
        note:
          (platformFilter || contentFilter) && externalMetrics.some((m) => m.source === "meta_ads")
            ? "广告花费未关联到当前筛选的平台或内容，不复制整体花费"
            : "只读同步，多币种分列展示、不跨币种相加",
      };
    } else {
      const byCurrency = new Map<string, { spend: number; impressions: number; linkClicks: number }>();
      const seenCanonical = new Set<string>();
      for (const r of metaRows) {
        if (seenCanonical.has(r.canonicalKey)) continue;
        seenCanonical.add(r.canonicalKey);
        const cur = (r.currency || "USD").toUpperCase();
        const m = (r.metrics ?? {}) as Record<string, unknown>;
        const acc = byCurrency.get(cur) ?? { spend: 0, impressions: 0, linkClicks: 0 };
        if (typeof m.spend === "number") acc.spend += m.spend;
        if (typeof m.impressions === "number") acc.impressions += m.impressions;
        if (typeof m.linkClicks === "number") acc.linkClicks += m.linkClicks;
        byCurrency.set(cur, acc);
      }
      const items = [...byCurrency.entries()].map(([currency, v]) => ({
        currency,
        spend: Math.round(v.spend * 100) / 100,
        impressions: v.impressions,
        linkClicks: v.linkClicks,
        ctrPct: v.impressions > 0 ? Math.round((v.linkClicks / v.impressions) * 10000) / 100 : null,
        cpc: v.linkClicks > 0 ? Math.round((v.spend / v.linkClicks) * 10000) / 10000 : null,
      }));
      metaAdsCard = {
        items,
        status: "verified",
        note: "多币种分列，CTR 与 CPC 由周期汇总点击/展示重算，不平均单日比率",
      };
    }
  }

  // 复用上方已加载的稿件与发布任务集合，计算平台排名与视频排名
  const contents = allContentsForOverview;
  const publishTasks = allPublishTasks;

  const versionIds = contents.map((c) => c.currentVersionId).filter((id): id is string => id !== null);
  const contentVersions =
    versionIds.length > 0
      ? await tx
          .select({
            id: contentVersionTable.id,
            title: contentVersionTable.title,
            topic: contentVersionTable.topic,
          })
          .from(contentVersionTable)
          .where(inArray(contentVersionTable.id, versionIds))
      : [];
  const titleByVersion = new Map(contentVersions.map((v) => [v.id, v.title || v.topic || "未命名稿件"]));

  const taskIds = publishTasks.map((t) => t.id);
  const taskReceipts =
    taskIds.length > 0
      ? await tx
          .select({
            taskId: receiptTable.taskId,
            postUrl: receiptTable.postUrl,
            actualAt: receiptTable.actualAt,
          })
          .from(receiptTable)
          .where(and(inArray(receiptTable.taskId, taskIds), eq(receiptTable.status, "valid")))
      : [];
  const receiptByTask = new Map(taskReceipts.map((r) => [r.taskId, r]));

  // Zone 2：社交媒体推广效果排名（覆盖全部启用平台 + 有历史数据的停用平台，未识别渠道仅在 > 0 时单列异常行）
  const periodVisitsForZone2 = allEvents.filter(
    (e) => e.counted && inRange(e.occurredAt, resolved.start, resolved.end) && matchesEventFilters(e, false),
  );
  const totalZone2Visits = periodVisitsForZone2.length;

  const matchesTaskFilters = (t: (typeof publishTasks)[number]) => {
    if (accountFilter) {
      const lower = accountFilter.toLowerCase();
      if (t.accountId !== accountFilter && t.handle.toLowerCase() !== lower) return false;
    }
    if (placementFilter !== "all" && t.placement !== placementFilter) return false;
    if (trafficFilter !== "all" && t.trafficType !== trafficFilter) return false;
    if (instanceFilter) {
      const code = formatCode("PUB", t.serial);
      const upper = instanceFilter.toUpperCase();
      if (t.id !== instanceFilter && code.toUpperCase() !== upper) return false;
    }
    return true;
  };

  const platformRows: OverviewPlatformRankRow[] = [];
  for (const p of platforms) {
    if (platformFilter && platformFilter !== p.sourceCode) continue;
    const pVisits = periodVisitsForZone2.filter((e) => e.sourceCode === p.sourceCode);
    const pTasks = publishTasks.filter(
      (t) =>
        t.platform.toLowerCase() === p.sourceCode &&
        t.status === "succeeded" &&
        (!contentFilter || t.contentId === contentFilter) &&
        matchesTaskFilters(t),
    );
    if (!p.enabled && pVisits.length === 0 && pTasks.length === 0) continue;

    const pIosReport = hasSubChannelFilter
      ? null
      : aggregateContainedStoreReports(
          storeReports,
          "ios",
          resolved.effectiveStartDay,
          resolved.effectiveEndDay,
          {
            entryCodes: contentFilter ? allowedEntrySet : undefined,
            sourceCode: p.sourceCode,
          },
        );
    const pAndroidReport = hasSubChannelFilter
      ? null
      : aggregateContainedStoreReports(
          storeReports,
          "android",
          resolved.effectiveStartDay,
          resolved.effectiveEndDay,
          {
            entryCodes: contentFilter ? allowedEntrySet : undefined,
            sourceCode: p.sourceCode,
          },
        );

    platformRows.push({
      sourceCode: p.sourceCode,
      displayName: p.displayName,
      enabled: p.enabled,
      isBuiltin: p.isBuiltin,
      validVisits: pVisits.length,
      visitSharePct: pct(pVisits.length, totalZone2Visits),
      iosVisits: pVisits.filter((e) => e.os === "ios").length,
      androidVisits: pVisits.filter((e) => e.os === "android").length,
      otherVisits: pVisits.filter((e) => e.os !== "ios" && e.os !== "android").length,
      publishedTaskCount: pTasks.length,
      iosInstalls: pIosReport?.installs ?? null,
      iosScopeLabel: hasSubChannelFilter
        ? "所选维度不可归因"
        : pIosReport?.status === "verified"
          ? pIosReport.scopeLabel
          : "未拆到单平台",
      androidAcquisitions: pAndroidReport?.installs ?? null,
      androidScopeLabel: hasSubChannelFilter
        ? "所选维度不可归因"
        : pAndroidReport?.status === "verified"
          ? pAndroidReport.scopeLabel
          : "未拆到单平台",
      conversionRate: null,
    });
  }

  platformRows.sort((a, b) => {
    if (sortBy === "ios_installs") {
      return (b.iosInstalls ?? -1) - (a.iosInstalls ?? -1) || b.validVisits - a.validVisits;
    }
    if (sortBy === "android_acquisitions") {
      return (b.androidAcquisitions ?? -1) - (a.androidAcquisitions ?? -1) || b.validVisits - a.validVisits;
    }
    return b.validVisits - a.validVisits || a.displayName.localeCompare(b.displayName);
  });

  const unrecognizedEvents = periodVisitsForZone2.filter((e) => e.sourceCode === null);
  const unrecognizedRow: OverviewUnrecognizedRow | null =
    unrecognizedEvents.length > 0
      ? {
          validVisits: unrecognizedEvents.length,
          missingSrcVisits: unrecognizedEvents.filter(
            (e) => e.sourceDetectionMethod === "unrecognized_missing",
          ).length,
          invalidSrcVisits: unrecognizedEvents.filter(
            (e) => e.sourceDetectionMethod === "unrecognized_invalid",
          ).length,
          iosVisits: unrecognizedEvents.filter((e) => e.os === "ios").length,
          androidVisits: unrecognizedEvents.filter((e) => e.os === "android").length,
          otherVisits: unrecognizedEvents.filter((e) => e.os !== "ios" && e.os !== "android").length,
        }
      : null;

  // Zone 3：视频 / 图文推广效果排名（按内容 + 主链接聚合跨平台访问与官方下载，展开可看各平台明细）
  const platformNameMap = new Map(platforms.map((p) => [p.sourceCode, p.displayName]));
  const contentRows: OverviewContentRankRow[] = [];

  for (const c of contents) {
    if (contentFilter && c.id !== contentFilter) continue;
    const cEntries = [...entryMetaMap.values()].filter(
      (m) => m.contentId === c.id && allowedEntrySet.has(m.entryCode),
    );
    if (cEntries.length === 0) continue;

    const primaryMeta = cEntries[0];
    if (!primaryMeta) continue;
    const ml = primaryMeta.masterLinkId
      ? masterLinks.find((m) => m.id === primaryMeta.masterLinkId)
      : masterLinks.find((m) => m.contentId === c.id);
    const cEntrySet = new Set(cEntries.map((m) => m.entryCode));
    const cVisits = currentValidVisits.filter((e) => cEntrySet.has(e.entryCode));
    const cTasks = publishTasks.filter(
      (t) => t.contentId === c.id && t.promotionBindingId !== null && matchesTaskFilters(t),
    );

    const perPlatformMap = new Map<
      string,
      {
        sourceCode: string;
        displayName: string;
        validVisits: number;
        iosVisits: number;
        androidVisits: number;
        otherVisits: number;
        tasks: OverviewContentRankRow["platforms"][number]["tasks"];
      }
    >();

    for (const ev of cVisits) {
      const code = ev.sourceCode ?? "unrecognized";
      const displayName =
        ev.sourceCode !== null ? (platformNameMap.get(ev.sourceCode) ?? ev.sourceCode) : "未识别渠道";
      const item = perPlatformMap.get(code) ?? {
        sourceCode: code,
        displayName,
        validVisits: 0,
        iosVisits: 0,
        androidVisits: 0,
        otherVisits: 0,
        tasks: [],
      };
      item.validVisits++;
      if (ev.os === "ios") item.iosVisits++;
      else if (ev.os === "android") item.androidVisits++;
      else item.otherVisits++;
      perPlatformMap.set(code, item);
    }

    for (const t of cTasks) {
      const code = t.platform.toLowerCase();
      if (platformFilter && platformFilter !== code) continue;
      const item = perPlatformMap.get(code) ?? {
        sourceCode: code,
        displayName: platformNameMap.get(code) ?? code,
        validVisits: 0,
        iosVisits: 0,
        androidVisits: 0,
        otherVisits: 0,
        tasks: [],
      };
      const rec = receiptByTask.get(t.id);
      item.tasks.push({
        taskId: t.id,
        taskCode: formatCode("PUB", t.serial),
        status: t.status,
        postUrl: rec?.postUrl ?? null,
      });
      perPlatformMap.set(code, item);
    }

    const cIos = hasSubChannelFilter
      ? {
          installs: null,
          scopeLabel: "所选维度不可归因",
        }
      : primaryMeta.iosFallbackMode === "plain_store_clicks_only"
        ? {
            installs: null,
            scopeLabel: "普通商店页（仅点击）",
          }
        : (() => {
            const agg = aggregateContainedStoreReports(
              storeReports,
              "ios",
              resolved.effectiveStartDay,
              resolved.effectiveEndDay,
              {
                entryCodes: cEntrySet,
                sourceCode: platformFilter,
              },
            );
            return {
              installs: agg.installs,
              scopeLabel: agg.status === "verified" ? agg.scopeLabel : "待回传 / 仅共享活动",
            };
          })();

    const cAndroidAgg = hasSubChannelFilter
      ? null
      : aggregateContainedStoreReports(
          storeReports,
          "android",
          resolved.effectiveStartDay,
          resolved.effectiveEndDay,
          {
            entryCodes: cEntrySet,
            sourceCode: platformFilter,
          },
        );

    const perPlatformList = [...perPlatformMap.values()].sort((a, b) => b.validVisits - a.validVisits);
    const activePlatformCount = perPlatformList.filter((p) => p.sourceCode !== "unrecognized").length;
    const publishedInstances = cTasks.filter((t) => t.status === "succeeded").length;

    contentRows.push({
      contentId: c.id,
      contentCode: formatCode("CT", c.serial),
      title: (c.currentVersionId ? titleByVersion.get(c.currentVersionId) : null) ?? "未命名稿件",
      masterLinkId: ml?.id ?? null,
      promotionCode: ml?.promotionCode ?? null,
      trackingId: ml?.trackingId ?? primaryMeta.entryCode,
      slug: ml?.slug ?? null,
      masterUrl: ml ? resolveMasterUrl(ml, config) : null,
      configVersion: ml?.activeVersionNo ?? primaryMeta.configVersion,
      mode: primaryMeta.mode,
      iosFallbackMode: primaryMeta.iosFallbackMode,
      validVisits: cVisits.length,
      platformCount: activePlatformCount,
      publishedInstanceCount: publishedInstances,
      iosInstalls: cIos.installs,
      iosScopeLabel: cIos.scopeLabel,
      androidAcquisitions: cAndroidAgg?.installs ?? null,
      androidScopeLabel: hasSubChannelFilter
        ? "所选维度不可归因"
        : cAndroidAgg?.status === "verified"
          ? cAndroidAgg.scopeLabel
          : "待回传 / 仅共享活动",
      platforms: perPlatformList,
    });
  }

  contentRows.sort((a, b) => {
    if (videoSortBy === "platforms") {
      return b.platformCount - a.platformCount || b.validVisits - a.validVisits;
    }
    if (videoSortBy === "instances") {
      return b.publishedInstanceCount - a.publishedInstanceCount || b.validVisits - a.validVisits;
    }
    return b.validVisits - a.validVisits || b.contentCode.localeCompare(a.contentCode);
  });

  // Zone 4：访问设备系统分布（原始 OS 与目标端跳转严格分离）
  const totalOsVisits = currentValidVisits.length;
  const iosOsCount = currentValidVisits.filter((e) => e.os === "ios").length;
  const androidOsCount = currentValidVisits.filter((e) => e.os === "android").length;
  const otherOsCount = totalOsVisits - iosOsCount - androidOsCount;

  const targetIos = currentValidVisits.filter((e) => e.targetStore === "ios" || e.platform === "ios").length;
  const targetAndroid = currentValidVisits.filter(
    (e) => e.targetStore === "android" || e.platform === "android",
  ).length;
  const targetDualPage = currentValidVisits.filter((e) => e.targetStore === "dual_store_page").length;

  return {
    period: resolved,
    filters: {
      platform: platformFilter,
      contentId: contentFilter,
      account: accountFilter,
      placement: placementFilter,
      trafficType: trafficFilter,
      publishInstance: instanceFilter,
      coverageStatus: coverageFilter,
      mode: modeFilter,
      sourceDetection,
      sortBy,
      videoSortBy,
    },
    filterOptions: {
      accounts: allAccounts,
      instances: [...allPublishTasks]
        .sort((a, b) => b.serial - a.serial)
        .map((t) => ({
          taskId: t.id,
          taskCode: formatCode("PUB", t.serial),
          platform: t.platform,
          placement: t.placement,
        })),
      contents: [...contents]
        .sort((a, b) => b.serial - a.serial)
        .map((c) => ({
          contentId: c.id,
          contentCode: formatCode("CT", c.serial),
          title: (c.currentVersionId ? titleByVersion.get(c.currentVersionId) : null) ?? "未命名稿件",
        })),
    },
    zone1: {
      validVisits: {
        current: currentValidVisits.length,
        prev: prevCount,
        yoy: yoyCount,
        prevDeltaPct: deltaPct(currentValidVisits.length, prevCount),
        yoyDeltaPct: deltaPct(currentValidVisits.length, yoyCount),
        prevComparable: resolved.prev.comparable,
        prevReason: resolved.prev.reason,
        yoyComparable: resolved.yoy?.comparable ?? false,
        yoyReason: resolved.yoy?.reason ?? (resolved.periodType === "year" ? "年视图仅展示较上年" : null),
        excludedCount: currentExcludedCount,
        unrecognizedCount: unrecognizedEvents.length,
        landingArrivals: currentLandingArrivals,
      },
      iosInstalls: iosCard,
      androidAcquisitions: androidCard,
      firstSuccessfulSaves: appSavesCard,
      metaAdsSpend: metaAdsCard,
      trend,
    },
    zone2: {
      platforms: platformRows,
      unrecognized: unrecognizedRow,
    },
    zone3: contentRows,
    zone4: {
      totalValidVisits: totalOsVisits,
      ios: { count: iosOsCount, pct: pct(iosOsCount, totalOsVisits) },
      android: { count: androidOsCount, pct: pct(androidOsCount, totalOsVisits) },
      other: { count: otherOsCount, pct: pct(otherOsCount, totalOsVisits) },
      targetStoreJumps: {
        ios: targetIos,
        android: targetAndroid,
        dualStorePage: targetDualPage,
      },
    },
    syncStates,
  };
}
