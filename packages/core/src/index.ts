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
  CreatorSparklinePoint,
  CreatorTriageResult,
  CreatorView,
} from "./creators/service.ts";
export { buildOutreachComposeLinks } from "./creators/service.ts";
export type {
  GenerationJobView,
  IdeaPreview,
  Queue,
  QuotaView,
  SynthesizeVideoResult,
  TopicCandidateView,
} from "./generation/service.ts";
export {
  defaultVideoSynthesizer,
  type SynthesizeSourceImage,
  type VideoSynthesizeRequest,
  type VideoSynthesizer,
} from "./generation/video-synthesizer.ts";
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
export {
  defaultPhonePublisher,
  isPhonePublishablePlatform,
  PHONE_PUBLISHABLE_PLATFORMS,
  type PhonePublishablePlatform,
  type PhonePublisher,
  type PhonePublishMedia,
  type PhonePublishOutput,
  type PhonePublishRequest,
} from "./publishing/phone-publisher.ts";
export type {
  LockedVersionView,
  OperateTaskResult,
  PhonePublishTaskResult,
  PublishTaskEventView,
  PublishTaskSummary,
  PublishTaskView,
  ReceiptView,
  TaskPromotionSummary,
} from "./publishing/service.ts";
export {
  buildJianYingDraftBundle,
  buildRemixShotPlan,
  buildRhythmFallbackSegments,
  type DetectedSceneSegment,
  type DualVideoSynthesizeOutput,
  type DualVideoSynthesizeRequest,
  type DualVideoSynthesizer,
  defaultDualVideoSynthesizer,
  detectVideoScenes,
  type JianYingDraftExportBundle,
  type JianYingDraftShotSpec,
  type RemixShotInput,
} from "./shooting/ffmpeg-remix.ts";
export {
  type AssetClipView,
  type RecommendedClipView,
  rankSimilarClipsForShot,
  type ShootingOrderDetailView,
  type ShootingOrderList,
  type ShootingOrderSummaryView,
  type ShootingReferenceViralView,
  type ShootingShotView,
} from "./shooting/service.ts";
export { parseInput } from "./validate.ts";
export {
  defaultViralPhoneCollector,
  defaultViralUrlIngestor,
  detectViralUrlTarget,
  type ViralPhoneCollectOutput,
  type ViralPhoneCollector,
  type ViralPhoneCollectRequest,
  type ViralUrlIngestOutput,
  type ViralUrlIngestor,
  type ViralUrlIngestRequest,
} from "./viral/phone-collector.ts";
export type {
  ViralBreakdownView,
  ViralCommentInsightView,
  ViralCommentView,
  ViralCounts,
  ViralFunnelBucket,
  ViralFunnelReport,
  ViralIdeaSeedOptions,
  ViralIdeaSeedView,
  ViralImportResult,
  ViralMediaLookup,
  ViralMediaView,
  ViralPhoneDirectView,
  ViralPostCommentSyncResult,
  ViralPostList,
  ViralPostPhoneCollectResult,
  ViralPostView,
  ViralSourceView,
  ViralUrlIngestResult,
} from "./viral/service.ts";
export { computeLowFollowerAndCta, VIRAL_MEDIA_URL_PREFIX, viralMediaUrl } from "./viral/service.ts";
