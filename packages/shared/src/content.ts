import { z } from "zod";
import type { PublishMode, SourceType, VersionStatus } from "./enums.ts";
import type { TaskStatus } from "./publish.ts";

/**
 * 员工可见的易读状态（PRD 3.4.5）。它只是展示层，
 * 服务端仍然执行任务状态机与首页计数规则，两者不能互相替代。
 */
export const contentDisplayStatuses = [
  "draft",
  "pending_publish",
  "publishing",
  "published",
  "failed",
  "cancelled",
] as const;
export type ContentDisplayStatus = (typeof contentDisplayStatuses)[number];
export const contentDisplayStatusSchema = z.enum(contentDisplayStatuses);
export const CONTENT_DISPLAY_LABELS: Record<ContentDisplayStatus, string> = {
  draft: "草稿",
  pending_publish: "待发布",
  publishing: "发布中",
  published: "已发布",
  failed: "发布失败",
  cancelled: "已取消",
};

/** 易读状态之外的提示，必须显式可见。 */
export const contentHints = [
  "ai_unconfirmed", // AI 稿尚未确认
  "manual_ready", // 人工方式已到点
  "result_unknown", // 发布结果未知，需进入原任务核对
  "needs_attention", // 权限/素材失效或错过时点
] as const;
export type ContentHint = (typeof contentHints)[number];
export const CONTENT_HINT_LABELS: Record<ContentHint, string> = {
  ai_unconfirmed: "待确认",
  manual_ready: "待人工发布",
  result_unknown: "待核对发布结果",
  needs_attention: "需处理",
};

export interface ContentVersionLike {
  sourceType: SourceType;
  status: VersionStatus;
}

export interface ContentTaskLike {
  status: TaskStatus;
  publishMode: PublishMode;
  /** 计划发布时间（UTC）；立即办理为空。 */
  scheduledAt: Date | null;
}

export interface ContentDisplayInput {
  currentVersion: ContentVersionLike;
  /** 当前版本（拟发版本）关联的任务。历史已发版本不计入。 */
  tasks: readonly ContentTaskLike[];
  /** 历史版本是否有真实成功回执。 */
  hasPublishedHistory: boolean;
  now?: Date;
}

export interface ContentDisplay {
  status: ContentDisplayStatus;
  hint: ContentHint | null;
  hasPublishedHistory: boolean;
}

const LIVE_ORDER: readonly TaskStatus[] = [
  "reconciling",
  "executing",
  "pending_manual",
  "pending",
  "paused",
  "failed",
];

export function deriveContentDisplay(input: ContentDisplayInput): ContentDisplay {
  const now = input.now ?? new Date();
  const base = { hasPublishedHistory: input.hasPublishedHistory };

  const live = input.tasks.filter((t) => t.status !== "superseded" && t.status !== "cancelled");
  if (live.length === 0) {
    if (input.tasks.some((t) => t.status === "cancelled")) {
      return { ...base, status: "cancelled", hint: null };
    }
    const unconfirmed =
      input.currentVersion.sourceType === "ai" && input.currentVersion.status === "pending_confirmation";
    return { ...base, status: "draft", hint: unconfirmed ? "ai_unconfirmed" : null };
  }

  const byPriority = [...live].sort((a, b) => LIVE_ORDER.indexOf(a.status) - LIVE_ORDER.indexOf(b.status));
  const head = byPriority[0];
  if (!head) return { ...base, status: "draft", hint: null };

  switch (head.status) {
    case "reconciling":
      return { ...base, status: "publishing", hint: "result_unknown" };
    case "executing":
      return { ...base, status: "publishing", hint: null };
    case "pending_manual": {
      const due = head.scheduledAt === null || head.scheduledAt.getTime() <= now.getTime();
      return { ...base, status: "pending_publish", hint: due ? "manual_ready" : null };
    }
    case "pending":
      return { ...base, status: "pending_publish", hint: null };
    case "succeeded":
      return { ...base, status: "published", hint: null };
    default:
      return { ...base, status: "failed", hint: "needs_attention" };
  }
}
