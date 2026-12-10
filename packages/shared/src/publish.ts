import type { PublishMode } from "./enums.ts";
import { publishModes } from "./enums.ts";
import { DomainError } from "./errors.ts";

/** 单账号任务状态（PRD 4.4）。状态只由服务端维护。 */
export const taskStatuses = [
  "pending", // 待执行（API）
  "pending_manual", // 待人工发布
  "executing", // 执行中（API）
  "reconciling", // 待对账（人工正在办理，或 API 结果未知）
  "succeeded", // 成功
  "failed", // 失败（明确未发）
  "paused", // 暂停待复核
  "cancelled", // 已取消
  "superseded", // 已替代
] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "待执行",
  pending_manual: "待人工发布",
  executing: "执行中",
  reconciling: "待对账",
  succeeded: "成功",
  failed: "失败",
  paused: "暂停待复核",
  cancelled: "已取消",
  superseded: "已替代",
};

/** 任务事件。未列明的事件与状态组合一律拒绝。 */
export const taskEvents = [
  "dispatch", // 派发：人工 → 待人工发布；API → 执行中；复查未通过 → 暂停
  "miss_window", // API 错过获准执行时窗 → 暂停，不自动补发
  "start_manual", // 人工任务开始办理 → 待对账
  "api_succeeded", // 有可验证真实回执
  "api_failed", // 明确未发
  "api_unknown", // 超时或结果不确定
  "reconcile_published", // 对账确认已发并登记回执
  "reconcile_not_published", // 对账确认未发
  "reconcile_unknown", // 对账后仍未知
  "pause", // 改稿、改期或权限变化
  "resume", // 恢复
  "supersede", // 被新任务替代
  "cancel", // 取消
  "retry", // 失败后重试
  "revoke_success", // 误记成功且无法证实实际发布
] as const;
export type TaskEvent = (typeof taskEvents)[number];

/** 任务事件的中文说明，流水里展示用。 */
export const TASK_EVENT_LABELS: Record<TaskEvent, string> = {
  dispatch: "建立任务",
  miss_window: "错过执行时间",
  start_manual: "开始办理",
  api_succeeded: "平台返回成功",
  api_failed: "平台返回失败",
  api_unknown: "平台结果不明",
  reconcile_published: "登记回执，确认已发",
  reconcile_not_published: "确认未发",
  reconcile_unknown: "对账后仍未知",
  pause: "暂停",
  resume: "恢复",
  supersede: "被新的确认取代",
  cancel: "取消",
  retry: "重试",
  revoke_success: "撤销成功记录",
};

/** 终态：除 revoke_success 外不再有出边。 */
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["cancelled", "superseded"];

export interface TaskLike {
  status: TaskStatus;
  publishMode: PublishMode;
}

/** 判定转换是否成立所需的事实。由调用方从数据库或回执中取得，不在这里猜测。 */
export interface TaskEvidence {
  /** 执行前复查权限、版本、素材是否通过 */
  precheckPassed?: boolean;
  /** 是否存在可验证的真实回执 */
  verifiedReceipt?: boolean;
  /** 是否已确认实际未发布 */
  confirmedNotPublished?: boolean;
  /** 是否从未开始执行（或已经对账确认未发） */
  neverStartedOrConfirmedNotPublished?: boolean;
  /** 失败原因是否属于“明确未发且可重试” */
  retryableFailure?: boolean;
}

export type TransitionResult =
  | { ok: true; from: TaskStatus; to: TaskStatus }
  | { ok: false; from: TaskStatus; message: string };

export function isMode(value: string): value is PublishMode {
  return (publishModes as readonly string[]).includes(value);
}

/**
 * 渠道平台的链接规则，P0 只有 Instagram。
 * 核对回执时用来判断“原帖账号是否相符”：帖子链接路径的第一段如果不是平台保留字，就是账号名。
 * composeUrl 是人工发帖时打开的平台原生入口。
 */
export interface ChannelPlatformRule {
  label: string;
  /** 平台的域名（不含 www.） */
  hosts: readonly string[];
  /** 帖子链接路径里这些首段是平台保留字，不是账号名 */
  reservedPaths: readonly string[];
  composeUrl: string;
}

export const CHANNEL_PLATFORMS: Record<string, ChannelPlatformRule> = {
  instagram: {
    label: "Instagram",
    hosts: ["instagram.com"],
    reservedPaths: ["p", "reel", "reels", "tv", "share", "explore", "stories"],
    composeUrl: "https://www.instagram.com/",
  },
  facebook: {
    label: "Facebook",
    hosts: ["facebook.com", "fb.com"],
    reservedPaths: [
      "permalink.php",
      "story.php",
      "photo",
      "photo.php",
      "watch",
      "reel",
      "reels",
      "share",
      "posts",
      "videos",
      "events",
      "groups",
    ],
    composeUrl: "https://www.facebook.com/",
  },
  x: {
    label: "X",
    hosts: ["x.com", "twitter.com"],
    reservedPaths: ["i", "intent", "home", "explore", "search", "hashtag", "share"],
    composeUrl: "https://x.com/compose/post",
  },
  tiktok: {
    label: "TikTok",
    hosts: ["tiktok.com"],
    reservedPaths: ["t", "v", "tag", "music", "discover", "explore"],
    composeUrl: "https://www.tiktok.com/upload",
  },
  youtube: {
    label: "YouTube",
    hosts: ["youtube.com", "youtu.be"],
    reservedPaths: ["watch", "shorts", "playlist", "channel", "feed", "results"],
    composeUrl: "https://studio.youtube.com/",
  },
  reddit: {
    label: "Reddit",
    hosts: ["reddit.com"],
    reservedPaths: ["r", "comments", "gallery", "submit"],
    composeUrl: "https://www.reddit.com/submit",
  },
  discord: {
    label: "Discord",
    hosts: ["discord.com", "discord.gg"],
    reservedPaths: ["channels", "invite"],
    composeUrl: "https://discord.com/app",
  },
};

/**
 * 原帖链接里的账号名。链接不属于该平台、或路径里没有账号名（例如 /p/短码/）时返回 null。
 */
export function accountInPostUrl(platform: string, postUrl: string): string | null {
  const rule = CHANNEL_PLATFORMS[platform];
  if (!rule) return null;
  let url: URL;
  try {
    url = new URL(postUrl);
  } catch {
    return null;
  }
  if (!rule.hosts.includes(url.hostname.toLowerCase().replace(/^www\./, ""))) return null;
  const parts = url.pathname.split("/").filter((part) => part !== "");
  const first = parts[0]?.toLowerCase();
  if (!first) return null;
  // Instagram Story 链接格式为 /stories/<handle>/<storyId>/，第二段是账号名
  if (platform === "instagram" && first === "stories") {
    const storyHandle = parts[1]?.toLowerCase();
    return storyHandle && !rule.reservedPaths.includes(storyHandle) ? storyHandle : null;
  }
  // Reddit 用户主页发帖 /user/<handle>/... 或 /u/<handle>/...
  if (platform === "reddit" && (first === "user" || first === "u")) {
    return parts[1]?.toLowerCase() ?? null;
  }
  if (rule.reservedPaths.includes(first)) return null;
  return first.replace(/^@/, "");
}

const waiting: readonly TaskStatus[] = ["pending", "pending_manual"];

/** 该任务当前是否占用“版本 + 账号”的发布位（替代、取消、成功之后算释放）。 */
export function isTaskBlocking(status: TaskStatus): boolean {
  return status !== "cancelled" && status !== "superseded" && status !== "succeeded";
}

/**
 * 单账号任务状态机。返回目标状态或带原因的拒绝，不做任何副作用；
 * 调用方必须在同一事务内以条件更新落库（UPDATE ... WHERE status = from）。
 */
export function transitionTask(
  task: TaskLike,
  event: TaskEvent,
  evidence: TaskEvidence = {},
): TransitionResult {
  const from = task.status;
  const reject = (message: string): TransitionResult => ({ ok: false, from, message });
  const go = (to: TaskStatus): TransitionResult => ({ ok: true, from, to });
  const canRelease = evidence.neverStartedOrConfirmedNotPublished === true;

  switch (event) {
    case "dispatch": {
      if (from !== "pending") return reject("只有待执行的任务可以派发");
      if (evidence.precheckPassed === false) return go("paused");
      return go(task.publishMode === "manual" ? "pending_manual" : "executing");
    }
    case "miss_window":
      if (from !== "pending") return reject("只有待执行的任务可能错过时窗");
      return go("paused");
    case "start_manual":
      if (from !== "pending_manual") return reject("只有待人工发布的任务可以开始办理");
      return go("reconciling");
    case "api_succeeded":
      if (from !== "executing") return reject("只有执行中的任务可以报告成功");
      if (!evidence.verifiedReceipt) return reject("没有可验证的真实回执，不能记为成功");
      return go("succeeded");
    case "api_failed":
      if (from !== "executing") return reject("只有执行中的任务可以报告失败");
      if (!evidence.confirmedNotPublished) return reject("结果不确定时先对账，不能记为失败");
      return go("failed");
    case "api_unknown":
      if (from !== "executing") return reject("只有执行中的任务会进入待对账");
      return go("reconciling");
    case "reconcile_published":
      if (from !== "reconciling") return reject("只有待对账的任务可以确认发布");
      if (!evidence.verifiedReceipt) return reject("登记已发必须提供可验证的原帖回执");
      return go("succeeded");
    case "reconcile_not_published":
      if (from !== "reconciling") return reject("只有待对账的任务可以确认未发");
      if (!evidence.confirmedNotPublished) return reject("结果仍未知时保持待对账");
      return go(task.publishMode === "manual" ? "pending_manual" : "pending");
    case "reconcile_unknown":
      if (from !== "reconciling") return reject("只有待对账的任务可以记录仍未知");
      return go("reconciling");
    case "pause":
      if (!waiting.includes(from)) return reject("已开始执行的任务不能暂停，请等待结果或先对账");
      return go("paused");
    case "resume":
      if (from !== "paused") return reject("只有暂停待复核的任务可以恢复");
      if (!canRelease) return reject("必须先确认任务从未开始或已对账未发");
      if (evidence.precheckPassed === false) return reject("复查未通过，不能恢复");
      return go(task.publishMode === "manual" ? "pending_manual" : "pending");
    case "supersede":
      if (from === "succeeded") return reject("成功的任务不能被替代");
      if (from === "cancelled" || from === "superseded") {
        return reject("任务已是终态，无需替代");
      }
      if (from === "reconciling" || from === "executing") {
        return reject("结果未知或执行中，先对账确认未发后才能替代");
      }
      if (from === "paused" && !canRelease) {
        return reject("必须先确认任务从未开始或已对账未发，才能替代");
      }
      return go("superseded");
    case "cancel":
      if (!waiting.includes(from) && from !== "paused") {
        return reject("已开始执行的任务不能直接取消，请先对账");
      }
      if (from === "paused" && !canRelease) {
        return reject("必须先确认任务从未开始或已对账未发，才能取消");
      }
      return go("cancelled");
    case "retry":
      if (from !== "failed") return reject("只有失败的任务可以重试");
      if (!evidence.retryableFailure) return reject("只有明确未发且可重试的失败才能重试");
      return go(task.publishMode === "manual" ? "pending_manual" : "pending");
    case "revoke_success":
      if (from !== "succeeded") return reject("只有成功的任务可以撤销成功标记");
      return go("reconciling");
  }
}

export function assertTransition(
  task: TaskLike,
  event: TaskEvent,
  evidence: TaskEvidence = {},
): { from: TaskStatus; to: TaskStatus } {
  const result = transitionTask(task, event, evidence);
  if (!result.ok) {
    throw new DomainError("INVALID_TRANSITION", result.message);
  }
  return { from: result.from, to: result.to };
}

/** 计划聚合状态（PRD 4.4 多账号计划结果）。替代任务不重复计入。 */
export const planOutcomes = ["success", "partial", "failed", "processing", "cancelled"] as const;
export type PlanOutcome = (typeof planOutcomes)[number];
export const PLAN_OUTCOME_LABELS: Record<PlanOutcome, string> = {
  success: "成功",
  partial: "部分成功",
  failed: "失败",
  processing: "处理中",
  cancelled: "取消",
};

export function aggregatePlanOutcome(statuses: readonly TaskStatus[]): PlanOutcome {
  // 被替代的任务由替代它的任务代表，不重复计入。
  const effective = statuses.filter((s) => s !== "superseded");
  if (effective.length === 0 || effective.every((s) => s === "cancelled")) {
    return "cancelled";
  }
  const unsettled = effective.filter((s) => s !== "succeeded" && s !== "failed" && s !== "cancelled");
  if (unsettled.length > 0) return "processing";
  const success = effective.filter((s) => s === "succeeded").length;
  const failed = effective.filter((s) => s === "failed").length;
  if (success > 0 && failed === 0) return "success";
  if (success > 0 && failed > 0) return "partial";
  return "failed";
}
