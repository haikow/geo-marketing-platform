import { describe, expect, it } from "vitest";
import { z } from "zod";
import { generateUuid } from "./request-key";

describe("generateUuid 局域网非 HTTPS 兼容 UUID 生成", () => {
  it("当浏览器非安全上下文缺少 crypto.randomUUID 时，基于 getRandomValues 生成合法的 RFC 4122 v4 UUID", () => {
    const nonSecureCrypto = {
      randomUUID: undefined,
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    };
    const seen = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const id = generateUuid(nonSecureCrypto);
      expect(z.uuid().safeParse(id).success, id).toBe(true);
      seen.add(id);
    }
    expect(seen.size).toBe(20);
  });
});
