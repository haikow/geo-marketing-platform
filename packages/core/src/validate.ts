// 入口层传来的原始数据统一在这里校验，校验失败转成带错误码的领域错误。

import { DomainError } from "@geo-platform/shared";
import type { z } from "zod";

export function parseInput<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues.map((issue) => issue.message).join("；");
    throw new DomainError("VALIDATION", message || "输入有误", result.error.issues);
  }
  return result.data;
}

/**
 * Postgres 唯一约束冲突。Drizzle 会把驱动报错包在 cause 里，两层都要看。
 */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const own = (error as { code?: unknown }).code;
  if (own === "23505") return true;
  const cause = (error as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "23505";
}
