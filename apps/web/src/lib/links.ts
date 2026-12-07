// 页面之间的链接集中在这里，路径调整时只改这一处。

/** 发布任务详情页。 */
export function taskHref(taskId: string): string {
  return `/tasks/${taskId}`;
}

/** 一条 App 推广任务的推广漏斗页。 */
export function promotionHref(taskId: string): string {
  return `/tasks/${taskId}/promotion`;
}
