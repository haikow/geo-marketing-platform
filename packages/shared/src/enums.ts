import { z } from "zod";

/** 稿件来源。人工编辑 AI 稿不改变来源。 */
export const sourceTypes = ["manual", "ai"] as const;
export type SourceType = (typeof sourceTypes)[number];
export const sourceTypeSchema = z.enum(sourceTypes);
export const SOURCE_TYPE_LABELS: Record<SourceType, string> = {
  manual: "人工",
  ai: "AI",
};

/** 发布方式，与稿件来源相互独立。 */
export const publishModes = ["manual", "api"] as const;
export type PublishMode = (typeof publishModes)[number];
export const publishModeSchema = z.enum(publishModes);
export const PUBLISH_MODE_LABELS: Record<PublishMode, string> = {
  manual: "人工发帖",
  api: "自动发帖",
};

/** V4.11.6 首批多平台发布版位（含 Instagram Story 贴纸半自动）。 */
export const publishPlacements = ["feed", "story", "reels", "page_feed", "x_post", "manual_entry"] as const;
export type PublishPlacement = (typeof publishPlacements)[number];
export const publishPlacementSchema = z.enum(publishPlacements);
export const PUBLISH_PLACEMENT_LABELS: Record<PublishPlacement, string> = {
  feed: "Feed 图文/视频",
  story: "Story（贴纸半自动）",
  reels: "Reels 视频",
  page_feed: "Facebook Page 主页",
  x_post: "X 帖子",
  manual_entry: "人工分发入口",
};

/** 自然分发与付费推广标记（PRD 3.2.7 / 4.5.3）。 */
export const trafficTypes = ["organic", "paid"] as const;
export type TrafficType = (typeof trafficTypes)[number];
export const trafficTypeSchema = z.enum(trafficTypes);
export const TRAFFIC_TYPE_LABELS: Record<TrafficType, string> = {
  organic: "自然分发",
  paid: "付费推广",
};

/** 目标级人工审批状态（PRD MVP-08 / P0-AC-05 / AC-ATTR-13）。 */
export const approvalStatuses = ["pending_approval", "approved", "rejected", "invalidated"] as const;
export type ApprovalStatus = (typeof approvalStatuses)[number];
export const approvalStatusSchema = z.enum(approvalStatuses);
export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending_approval: "待人工审批",
  approved: "审批通过",
  rejected: "审批退回",
  invalidated: "需重新审批",
};

/**
 * 稿件版本状态。
 * 人工稿：草稿 → 确认；AI 稿：草稿/待确认 → 确认。修改已确认稿一律新建版本，旧版转为已替代。
 */
export const versionStatuses = ["draft", "pending_confirmation", "confirmed", "superseded"] as const;
export type VersionStatus = (typeof versionStatuses)[number];
export const versionStatusSchema = z.enum(versionStatuses);
export const VERSION_STATUS_LABELS: Record<VersionStatus, string> = {
  draft: "草稿",
  pending_confirmation: "待确认",
  confirmed: "已确认",
  superseded: "已替代",
};

/** 发布计划状态。全部目标通过才派单；确认不等于发布成功。 */
export const planStatuses = ["draft", "confirmed", "superseded", "cancelled"] as const;
export type PlanStatus = (typeof planStatuses)[number];
export const planStatusSchema = z.enum(planStatuses);

/** AI 候选选题状态。 */
export const candidateStatuses = ["proposed", "accepted", "rejected", "ignored"] as const;
export type CandidateStatus = (typeof candidateStatuses)[number];
export const candidateStatusSchema = z.enum(candidateStatuses);

/** 内容创作形态：图文帖或带分镜脚本的竖屏短视频。 */
export const contentFormats = ["image_post", "short_video"] as const;
export type ContentFormat = (typeof contentFormats)[number];
export const contentFormatSchema = z.enum(contentFormats);
export const CONTENT_FORMAT_LABELS: Record<ContentFormat, string> = {
  image_post: "图文帖",
  short_video: "短视频（文案 + 分镜）",
};

/**
 * 生成任务类型。单篇失败可重试，复用业务请求并新增尝试。
 * - idea_draft：按员工的创作想法直接成稿；
 * - idea_candidate：修改想法后只生成候选供预览，不新建稿件；
 * - viral_breakdown：用 Hydrogen 多模态拆解爆款视频与文案并给出改编建议；
 * - viral_comment_insight：按运营下达的指令让 Hydrogen 深度分析该帖已回传评论区的用户痛点、求购信号与反击选题；
 * - content_advice：用 Hydrogen 诊断当前稿件（结合素材与版位）给出改稿建议与润色稿；
 * - asset_draft：用 Hydrogen 识别已选授权视频/图片素材直接生成候选或新稿。
 */
export const generationTypes = [
  "topic",
  "draft",
  "idea_draft",
  "idea_candidate",
  "viral_breakdown",
  "viral_comment_insight",
  "content_advice",
  "asset_draft",
] as const;
export type GenerationType = (typeof generationTypes)[number];
export const generationTypeSchema = z.enum(generationTypes);

export const generationStatuses = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export type GenerationStatus = (typeof generationStatuses)[number];
export const generationStatusSchema = z.enum(generationStatuses);
