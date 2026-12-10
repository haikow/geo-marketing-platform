export { ALL_SCOPES, DEFAULT_BOT_SCOPES, DomainError, isDomainError } from "@geo-platform/shared";
export type { Actor } from "./actor.ts";
export { requireScope, sessionActor, systemActor, workerActor } from "./actor.ts";
export type {
  AssetStore,
  AssetView,
  ChannelAccountView,
  EffectiveCatalog,
  StoredFile,
  UploadedAsset,
} from "./catalog.ts";
export type {
  ContentCounters,
  ContentDetail,
  ContentListItem,
  ContentListResult,
  ContentVersionView,
  VersionSnapshot,
} from "./content/service.ts";
export {
  attachAssetStore,
  attachQueue,
  type Core,
  type CoreDeps,
  createCore,
  GENERATION_JOB_NAME,
  getCore,
} from "./context.ts";
export type {
  CreatorDetailView,
  CreatorEventView,
  CreatorList,
  CreatorPostView,
  CreatorView,
} from "./creators/service.ts";
export type {
  GenerationJobView,
  IdeaPreview,
  Queue,
  QuotaView,
  TopicCandidateView,
} from "./generation/service.ts";
export type {
  EvidenceCitation,
  EvidenceExecutionView,
  EvidenceNoteView,
  EvidenceView,
  GeoEvidenceView,
  GeoSampleView,
  GeoSummary,
  SeoEvidenceView,
  SeoSampleView,
} from "./geo/service.ts";
export type { EmployeeView } from "./identity/admin.ts";
export { AUTH_BASE_PATH } from "./identity/auth.ts";
export {
  LOGIN_FAILED_MESSAGE,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_THROTTLED_MESSAGE,
  MAX_LOGIN_FAILURES,
  type SignInResult,
  signInWithPassword,
} from "./identity/sign-in.ts";
export type { BotTokenView } from "./identity/tokens.ts";
export type { LlmSettingsView, LlmTestResult } from "./llm-settings.ts";
export type {
  CsvImportResult,
  CsvPreviewResult,
  CsvPreviewRow,
  ExternalMetricView,
  OverviewContentRankRow,
  OverviewOsDistributionView,
  OverviewPlatformRankRow,
  OverviewUnrecognizedRow,
  OverviewZone1View,
  SyncStateView,
} from "./promotion/analytics.ts";
export type {
  ChannelTargetView,
  MasterLinkView,
  PromotionMappingRow,
  PromotionPlatformView,
} from "./promotion/master-links.ts";
export type {
  PromotionBindingView,
  PromotionCampaignView,
  PromotionEventView,
  PromotionFunnelView,
  PromotionOverviewView,
  StoreReportView,
} from "./promotion/service.ts";
export type {
  LockedVersionView,
  OperateTaskResult,
  PublishTaskEventView,
  PublishTaskSummary,
  PublishTaskView,
  ReceiptView,
  TaskPromotionSummary,
} from "./publishing/service.ts";
export { parseInput } from "./validate.ts";
export type {
  ViralBreakdownView,
  ViralCounts,
  ViralImportResult,
  ViralMediaLookup,
  ViralMediaView,
  ViralPostList,
  ViralPostView,
  ViralSourceView,
} from "./viral/service.ts";
export { VIRAL_MEDIA_URL_PREFIX, viralMediaUrl } from "./viral/service.ts";
