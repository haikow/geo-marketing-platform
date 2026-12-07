// “模型接入”的契约：保存与测试连接共用一组字段，但只有保存要求至少改一项。
import { describe, expect, it } from "vitest";
import { llmSettingsInput, llmTestInput } from "./contracts.ts";

describe("模型接入配置", () => {
  it("保存：至少要改一项", () => {
    expect(llmSettingsInput.safeParse({}).success).toBe(false);
    expect(llmSettingsInput.safeParse({ model: "relay-model" }).success).toBe(true);
  });

  it("测试连接：可以什么都不填，表示测试当前生效的配置", () => {
    expect(llmTestInput.safeParse({}).success).toBe(true);
  });

  it("密钥：空字符串表示清除，只有空格不算", () => {
    expect(llmSettingsInput.safeParse({ apiKey: "" }).success).toBe(true);
    expect(llmSettingsInput.safeParse({ apiKey: "   " }).success).toBe(false);
    // 前后的空格不算密钥的一部分。
    expect(llmSettingsInput.parse({ apiKey: "  sk-abc  " }).apiKey).toBe("sk-abc");
  });

  it("推理强度可以是“不指定”：请求里不带这个参数", () => {
    expect(llmSettingsInput.safeParse({ reasoningEffort: "default" }).success).toBe(true);
    expect(llmSettingsInput.safeParse({ reasoningEffort: "minimal" }).success).toBe(false);
  });

  it("接口地址只支持 http 和 https", () => {
    expect(llmSettingsInput.safeParse({ baseUrl: "ftp://relay.example.com/v1" }).success).toBe(false);
    expect(llmSettingsInput.safeParse({ baseUrl: "http://127.0.0.1:11434/v1" }).success).toBe(true);
  });

  it("超时时间限定在 10 秒到 30 分钟之间", () => {
    expect(llmSettingsInput.safeParse({ timeoutMs: 9_999 }).success).toBe(false);
    expect(llmSettingsInput.safeParse({ timeoutMs: 10_000 }).success).toBe(true);
    expect(llmSettingsInput.safeParse({ timeoutMs: 30 * 60_000 }).success).toBe(true);
    expect(llmSettingsInput.safeParse({ timeoutMs: 30 * 60_000 + 1 }).success).toBe(false);
  });
});
