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

/**
 * 生成任务类型。单篇失败可重试，复用业务请求并新增尝试。
 * idea_draft：按员工的创作想法直接成稿；idea_candidate：修改想法后只生成候选供预览，不新建稿件。
 */
export const generationTypes = ["topic", "draft", "idea_draft", "idea_candidate"] as const;
export type GenerationType = (typeof generationTypes)[number];
export const generationTypeSchema = z.enum(generationTypes);

export const generationStatuses = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export type GenerationStatus = (typeof generationStatuses)[number];
export const generationStatusSchema = z.enum(generationStatuses);
