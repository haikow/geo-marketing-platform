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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 地址上或工具入参里的记录编号。格式不对的直接按输入有误返回：带着它去查库会被数据库拒绝
 * （22P02），对调用方就成了“记录不存在或无权访问”之外的一句“服务暂时不可用”。
 */
export function recordId(value: string, label: string): string {
  if (UUID_PATTERN.test(value)) return value;
  throw new DomainError("VALIDATION", `${label}格式有误`);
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
