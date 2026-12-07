// 编辑器里对同一版本再次点“确认发布”时，带一句提示转到原任务（交互原型 MVP.repeat）。
// 记在会话存储里：跳到任务页后只显示一次。

const TASK_HINT_KEY = "geo.task.hint";

export interface TaskHint {
  taskId: string;
  hint: "repeat";
}

export function noteTaskHint(taskId: string, hint: "repeat"): void {
  sessionStorage.setItem(TASK_HINT_KEY, JSON.stringify({ taskId, hint }));
}

function isTaskHint(value: unknown): value is TaskHint {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.taskId === "string" && record.hint === "repeat";
}

/** 取出并清掉提示；没有或内容不合法时返回 null。 */
export function takeTaskHint(): TaskHint | null {
  const raw = sessionStorage.getItem(TASK_HINT_KEY);
  if (!raw) return null;
  sessionStorage.removeItem(TASK_HINT_KEY);
  try {
    const parsed: unknown = JSON.parse(raw);
    return isTaskHint(parsed) ? parsed : null;
  } catch {
    // 不是合法的提示就当没有。
    return null;
  }
}
