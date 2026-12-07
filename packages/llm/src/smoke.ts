// 手动冒烟：用真实模型验证连通性与结构化输出。pnpm --filter @geo-platform/llm smoke

import { llmConfig } from "@geo-platform/config";
import { z } from "zod";
import { createLlmGateway } from "./index.ts";

const gateway = createLlmGateway();
console.log("模型:", gateway.model);
console.log("连通:", JSON.stringify(await gateway.ping()));

const schema = z.object({
  candidates: z
    .array(z.object({ topic: z.string(), reason: z.string(), keywords: z.array(z.string()) }))
    .min(1)
    .max(3),
});

const startedAt = Date.now();
try {
  const result = await gateway.generateStructured({
    instructions: "You recommend social media post topics for a consumer product. Answer in JSON only.",
    prompt:
      "Product facts: AIGUTTA X1 is a portable espresso maker. Keywords: camping coffee, travel espresso. Give 2 topic candidates.",
    schema,
    maxOutputTokens: 600,
    temperature: 0.7,
  });
  console.log("耗时 ms:", Date.now() - startedAt);
  console.log("用量:", JSON.stringify(result.usage), "请求 ID:", result.providerRequestId);
  console.log("原始输出开头:", JSON.stringify(result.rawText.slice(0, 160)));
  console.log("结构化结果:", JSON.stringify(result.output, null, 1));
} catch (error) {
  console.log("失败:", error instanceof Error ? `${error.name}: ${error.message}` : error);
}
console.log("超时配置 ms:", llmConfig().LLM_TIMEOUT_MS);
