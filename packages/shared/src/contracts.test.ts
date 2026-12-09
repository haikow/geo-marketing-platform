// “模型接入”的契约：保存与测试连接共用一组字段，但只有保存要求至少改一项。
import { describe, expect, it } from "vitest";
import {
  createPromotionPlatformInput,
  llmSettingsInput,
  llmTestInput,
  saveExternalMetricInput,
  shlinkSettingsInput,
  sourceCodeSchema,
} from "./contracts.ts";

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

describe("Shlink 与全平台推广契约", () => {
  it("Shlink 配置保存至少改一项，允许清空 baseUrl 和 apiKey", () => {
    expect(shlinkSettingsInput.safeParse({}).success).toBe(false);
    expect(shlinkSettingsInput.safeParse({ baseUrl: "", apiKey: "" }).success).toBe(true);
    expect(shlinkSettingsInput.safeParse({ baseUrl: "ftp://shlink.local" }).success).toBe(false);
  });

  it("渠道标识自动去空格转小写并拦截保留字及非法字符", () => {
    expect(sourceCodeSchema.parse("  Partner_Demo  ")).toBe("partner_demo");
    expect(sourceCodeSchema.safeParse("all").success).toBe(false);
    expect(sourceCodeSchema.safeParse("unknown").success).toBe(false);
    expect(sourceCodeSchema.safeParse("bad code!").success).toBe(false);
    expect(
      createPromotionPlatformInput.safeParse({
        requestId: "6f1c2c1e-3f3a-4a8c-9a61-0d2f5f6b7c01",
        displayName: "合作博主",
        sourceCode: "partner_demo",
      }).success,
    ).toBe(true);
  });

  it("Meta 广告花费必须标明币种", () => {
    expect(
      saveExternalMetricInput.safeParse({
        requestId: "6f1c2c1e-3f3a-4a8c-9a61-0d2f5f6b7c01",
        source: "meta_ads",
        scopeType: "ad",
        scopeKey: "ad_123",
        windowStart: "2026-12-01",
        windowEnd: "2026-12-07",
        spend: 120,
      }).success,
    ).toBe(false);
    expect(
      saveExternalMetricInput.safeParse({
        requestId: "6f1c2c1e-3f3a-4a8c-9a61-0d2f5f6b7c01",
        source: "meta_ads",
        scopeType: "ad",
        scopeKey: "ad_123",
        windowStart: "2026-12-01",
        windowEnd: "2026-12-07",
        currency: "usd",
        spend: 120,
      }).success,
    ).toBe(true);
  });
});
