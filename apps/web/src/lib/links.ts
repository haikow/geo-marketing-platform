// 页面之间的链接集中在这里，路径调整时只改这一处。

import type { ContentFormat } from "@geo-platform/shared";

/** 发布任务详情页。 */
export function taskHref(taskId: string): string {
  return `/tasks/${taskId}`;
}

/** 一条 App 推广任务的推广漏斗页。 */
export function promotionHref(taskId: string): string {
  return `/tasks/${taskId}/promotion`;
}

/** 爆款库；带 postId 时直接打开那条帖子的详情。 */
export function viralHref(postId?: string): string {
  return postId ? `/viral?post=${postId}` : "/viral";
}

/** 从爆款库点“参考它创作”、Hydrogen 切入角度、评论区洞察选题或某条高赞/强相关评论：回到首页创作入口，带上参考与期望创作形态。 */
export function viralCreateHref(
  postId: string,
  options: { angle?: number; insightIdea?: number; comment?: string; format?: ContentFormat } = {},
): string {
  const params = new URLSearchParams({ viral: postId });
  if (options.angle !== undefined) params.set("angle", String(options.angle));
  if (options.insightIdea !== undefined) params.set("insightIdea", String(options.insightIdea));
  if (options.comment) params.set("comment", options.comment);
  if (options.format) params.set("format", options.format);
  return `/?${params.toString()}`;
}

/** 达人库；带 creatorId 时直接打开那位达人的详情。 */
export function creatorHref(creatorId?: string): string {
  return creatorId ? `/creators?creator=${creatorId}` : "/creators";
}

/** 剪同款拍摄单与切片素材库；带 orderId 进入单张拍摄单工作台，shootMode=true 进入手机伴随补拍页。 */
export function shootingHref(orderId?: string, shootMode = false): string {
  if (!orderId) return "/shooting";
  return shootMode ? `/shooting/${orderId}?mode=shoot` : `/shooting/${orderId}`;
}
