// 回执的核对规则（PRD 3.5.4、4.4“并发与对账”；交互原型 04.01）。
// 回执唯一键是实际平台账号加帖子 ID（没有 ID 时用规范链接）；原帖链接里的账号必须就是发布账号。
import { accountInPostUrl, CHANNEL_PLATFORMS, DomainError } from "@geo-platform/shared";

/** 账号不符与链接重复对外用同一句话：对账的人只需要知道“回平台复核”，具体原因放在 details 里。 */
export const RECEIPT_REJECTED_MESSAGE = "原帖账号不符或链接已被其他回执使用。保留填写，复核后再提交。";

export type ReceiptRejectedReason = "account_mismatch" | "wrong_platform" | "duplicate";

export function receiptRejected(reason: ReceiptRejectedReason): DomainError {
  return new DomainError("CONFLICT", RECEIPT_REJECTED_MESSAGE, { reason });
}

/** 实际发布时间允许比任务建立早几分钟：平台显示的时间和服务器时钟可能对不上。 */
export const RECEIPT_TIME_TOLERANCE_MS = 5 * 60_000;

/** 帖子链接的规范形式：同一篇帖子用不同写法的链接登记时，仍然能被认出来。 */
export function normalizePostUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

/**
 * 原帖链接必须属于发布平台，链接里的账号必须就是发布账号。
 * 不带账号名的短码链接（例如 /p/短码/）没法从链接判断账号，由员工在平台上核对。
 */
export function assertReceiptAccount(platform: string, handle: string, postUrl: string): void {
  const rule = CHANNEL_PLATFORMS[platform];
  // 还没有链接规则的平台不做这项核对。
  if (!rule) return;
  const url = new URL(postUrl);
  if (!rule.hosts.includes(url.hostname.toLowerCase().replace(/^www\./, ""))) {
    throw receiptRejected("wrong_platform");
  }
  const account = accountInPostUrl(platform, postUrl);
  if (account !== null && account !== handle.replace(/^@/, "").toLowerCase()) {
    throw receiptRejected("account_mismatch");
  }
}

/** 回执的发布时间只能在任务建立之后、现在之前。 */
export function assertReceiptTime(actualAt: Date, taskCreatedAt: Date, now: Date): void {
  if (actualAt.getTime() > now.getTime() + 60_000) {
    throw new DomainError("VALIDATION", "发布时间不能晚于当前时间");
  }
  if (actualAt.getTime() < taskCreatedAt.getTime() - RECEIPT_TIME_TOLERANCE_MS) {
    throw new DomainError("VALIDATION", "实际发布时间早于任务建立，请核对后重新填写");
  }
}
