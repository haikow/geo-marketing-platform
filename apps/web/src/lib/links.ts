// 页面之间的链接集中在这里，路径调整时只改这一处。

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

/** 从爆款库点“参考它创作”：回到首页的创作入口，带上这条帖子作参考。 */
export function viralCreateHref(postId: string): string {
  return `/?viral=${postId}`;
}

/** 达人库；带 creatorId 时直接打开那位达人的详情。 */
export function creatorHref(creatorId?: string): string {
  return creatorId ? `/creators?creator=${creatorId}` : "/creators";
}
