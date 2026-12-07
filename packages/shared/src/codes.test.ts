import { describe, expect, it } from "vitest";
import { formatCode } from "./codes.ts";

describe("业务编号", () => {
  it("前缀 + 四位序号，与原型一致（CT-1001 起）", () => {
    expect(formatCode("CT", 1)).toBe("CT-1001");
    expect(formatCode("GEN", 4)).toBe("GEN-1004");
    expect(formatCode("PUB", 123)).toBe("PUB-1123");
  });
});
