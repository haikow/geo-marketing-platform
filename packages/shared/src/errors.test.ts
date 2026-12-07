import { describe, expect, it } from "vitest";
import {
  DOMAIN_ERROR_BRAND,
  DomainError,
  ERROR_CODES,
  HTTP_STATUS_BY_CODE,
  isDomainError,
} from "./errors.ts";

describe("领域错误", () => {
  it("每个错误码都有对应的 HTTP 状态码", () => {
    expect(Object.keys(HTTP_STATUS_BY_CODE).sort()).toEqual([...ERROR_CODES].sort());
  });

  it("isDomainError 认得出领域错误，不认普通错误或只是长得像的对象", () => {
    const error = new DomainError("VALIDATION", "输入有误", [{ path: "title" }]);
    expect(isDomainError(error)).toBe(true);
    expect(error).toMatchObject({ name: "DomainError", code: "VALIDATION", details: [{ path: "title" }] });

    expect(isDomainError(new Error("普通错误"))).toBe(false);
    expect(isDomainError({ name: "DomainError", code: "VALIDATION", message: "冒充" })).toBe(false);
    expect(isDomainError(null)).toBe(false);
    expect(isDomainError("VALIDATION")).toBe(false);
  });

  it("打包工具复制出两份类时，另一份的实例也认得出（instanceof 在那种情况下会失败）", () => {
    // 模拟第二份模块副本里的同名类：与原类没有原型关系，只是带着同一个标记。
    class DomainErrorInAnotherCopy extends Error {
      readonly code = "FORBIDDEN" as const;
      readonly details: unknown;
      readonly [DOMAIN_ERROR_BRAND] = true;
    }
    const fromOtherCopy: unknown = new DomainErrorInAnotherCopy("来自另一份副本");

    expect(fromOtherCopy instanceof DomainError).toBe(false);
    expect(isDomainError(fromOtherCopy)).toBe(true);
    if (isDomainError(fromOtherCopy)) expect(fromOtherCopy.code).toBe("FORBIDDEN");
  });
});
