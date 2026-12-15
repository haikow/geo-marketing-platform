"use client";

// “AI 接入”表单：默认直连本机 Hydrogen（支持视频与图片多模态拆解、诊断建议与短视频分镜生成），
// 也支持切换到任何自定义 OpenAI 兼容接口（中转网关或本地模型）。密钥只进不出。

import type { LlmSettingsView, LlmTestResult } from "@geo-platform/core";
import {
  HYDROGEN_LOCAL_BASE_URL,
  HYDROGEN_MODEL_LABELS,
  HYDROGEN_MODELS,
  isHydrogenLocalUrl,
  REASONING_EFFORT_LABELS,
  type ReasoningEffort,
  reasoningEfforts,
} from "@geo-platform/shared";
import { cn } from "cn";
import { useRouter } from "next/navigation";
import type * as React from "react";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select } from "@/components/ui/select";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";

export interface LlmSettingsFormProps {
  settings: Omit<Jsonified<LlmSettingsView>, "updatedAt"> & { updatedAt: string | null };
}

interface FormState {
  mode: "hydrogen" | "custom";
  baseUrl: string;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
  timeoutSeconds: string;
  reasoningEffort: ReasoningEffort;
}

const SOURCE_LABELS = { settings: "页面配置", env: "环境变量默认" } as const;

function effectiveBaseUrl(form: FormState): string {
  return form.mode === "hydrogen" ? HYDROGEN_LOCAL_BASE_URL : form.baseUrl.trim();
}

function payload(form: FormState): Record<string, unknown> {
  const body: Record<string, unknown> = {
    baseUrl: effectiveBaseUrl(form),
    model: form.model.trim(),
    timeoutMs: Number(form.timeoutSeconds) * 1000,
    reasoningEffort: form.reasoningEffort,
  };
  if (form.mode === "hydrogen") {
    if (form.clearApiKey) body.apiKey = "";
  } else if (form.clearApiKey) {
    body.apiKey = "";
  } else if (form.apiKey.trim()) {
    body.apiKey = form.apiKey.trim();
  }
  return body;
}

function problemOf(form: FormState): string | null {
  if (form.mode === "custom" && !/^https?:\/\/\S+$/i.test(form.baseUrl.trim())) {
    return "自定义接口地址要以 http:// 或 https:// 开头";
  }
  if (!form.model.trim()) return "请选择或填写模型名称";
  const seconds = Number(form.timeoutSeconds);
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 1800) {
    return "超时时间请填 10 到 1800 之间的整数秒";
  }
  if (form.clearApiKey && form.apiKey.trim()) return "要清除密钥，请先把密钥框留空";
  return null;
}

interface FieldProps {
  label: string;
  htmlFor: string;
  source: "settings" | "env";
  fallback: string;
  className?: string;
  children: React.ReactNode;
}

function Field({ label, htmlFor, source, fallback, className, children }: FieldProps) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-center gap-2">
        <Label htmlFor={htmlFor}>{label}</Label>
        <Badge variant="outline" className="text-muted-foreground">
          {SOURCE_LABELS[source]}
        </Badge>
      </div>
      {children}
      {source === "settings" && <p className="text-xs text-muted-foreground">环境变量默认：{fallback}</p>}
    </div>
  );
}

export function LlmSettingsForm({ settings }: LlmSettingsFormProps) {
  const router = useRouter();
  const initialHydrogen = isHydrogenLocalUrl(settings.baseUrl);
  const [form, setForm] = useState<FormState>({
    mode: initialHydrogen ? "hydrogen" : "custom",
    baseUrl: initialHydrogen ? "http://127.0.0.1:11434/v1" : settings.baseUrl,
    model: settings.model,
    apiKey: "",
    clearApiKey: false,
    timeoutSeconds: String(settings.timeoutMs / 1000),
    reasoningEffort: settings.reasoningEffort,
  });
  const [pending, setPending] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<LlmTestResult | null>(null);

  function patch(changes: Partial<FormState>) {
    setForm((current) => ({ ...current, ...changes }));
  }

  const dirty =
    effectiveBaseUrl(form) !== settings.baseUrl ||
    form.model.trim() !== settings.model ||
    Number(form.timeoutSeconds) !== settings.timeoutMs / 1000 ||
    form.reasoningEffort !== settings.reasoningEffort ||
    form.apiKey.trim() !== "" ||
    form.clearApiKey;

  async function save() {
    if (pending) return;
    const problem = problemOf(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setPending("save");
    try {
      await api("/api/v1/settings/llm", { method: "PUT", body: JSON.stringify(payload(form)) });
      toast.success("AI 通道配置已保存，对接下来发起的拆解、建议与创作立即生效");
      patch({ apiKey: "", clearApiKey: false });
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function testConnection() {
    if (pending) return;
    const problem = problemOf(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setPending("test");
    setResult(null);
    try {
      setResult(
        await api<LlmTestResult>("/api/v1/settings/llm/test", {
          method: "POST",
          body: JSON.stringify(payload(form)),
        }),
      );
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  const keyNote =
    settings.apiKeyState === "saved" ? (
      <>已保存一把密钥（末 4 位 {settings.apiKeyHint}）。留空表示不修改。</>
    ) : settings.apiKeyState === "unreadable" ? (
      <>之前保存的密钥解不开了（签名密钥换过），请重新填写；在此之前用的是环境变量里的密钥。</>
    ) : (
      <>当前使用环境变量默认密钥。接入中转网关时填写对方提供的 API Key。</>
    );

  const isPresetHydrogenModel = (HYDROGEN_MODELS as readonly string[]).includes(form.model.trim());

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="font-medium">Hydrogen 与模型接入</h2>
        <p className="text-sm text-muted-foreground">
          全平台爆款视频/文案拆解、编辑器诊断改稿、AI 文案与短视频分镜统一走这里的配置。默认直连内置 Hydrogen
          多模态通道，开箱即用。
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-5">
          <div className="flex flex-col gap-1 rounded-lg bg-[#F2F7FF] border border-[#D5E4FA] p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span>当前生效：</span>
              <span className="font-bold text-[#182D4B]">{settings.model}</span>
              <Badge variant={isHydrogenLocalUrl(settings.baseUrl) ? "default" : "outline"}>
                {isHydrogenLocalUrl(settings.baseUrl) ? "内置 Hydrogen 多模态直连" : "自定义 OpenAI 兼容接口"}
              </Badge>
              <span className="text-muted-foreground">
                {"· 超时 "}
                {settings.timeoutMs / 1000} 秒 · 推理 {REASONING_EFFORT_LABELS[settings.reasoningEffort]}
              </span>
            </div>
            <p className="break-all font-mono text-xs text-[#516582]">{settings.baseUrl}</p>
            {settings.updatedAt && (
              <p className="text-xs text-muted-foreground">
                最后修改：{settings.updatedByName ?? "命令行"} · {settings.updatedAt}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label>接入通道</Label>
            <div className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() =>
                  patch({
                    mode: "hydrogen",
                    model: isPresetHydrogenModel ? form.model : "gemini-4-hydrogen-medium",
                    reasoningEffort: "default",
                  })
                }
                className={cn(
                  "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors",
                  form.mode === "hydrogen"
                    ? "border-[#1677FF] bg-[#EAF3FF]"
                    : "border-border bg-card hover:border-[#9DBCE3]",
                )}
              >
                <span className="text-sm font-bold text-[#182D4B]">内置直连本机 Hydrogen（默认推荐）</span>
                <span className="text-xs text-[#516582]">
                  直接调用本机已登录的 Hydrogen 通道，原生支持看爆款视频、识别授权素材画面与结构化 JSON
                  输出，无需手动启动额外代理。
                </span>
              </button>
              <button
                type="button"
                onClick={() => patch({ mode: "custom" })}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors",
                  form.mode === "custom"
                    ? "border-[#1677FF] bg-[#EAF3FF]"
                    : "border-border bg-card hover:border-[#9DBCE3]",
                )}
              >
                <span className="text-sm font-bold text-[#182D4B]">自定义 OpenAI 兼容接口</span>
                <span className="text-xs text-[#516582]">
                  连接远程 Hydrogen 网关、云端中转服务或本机其他兼容 `/v1/chat/completions` 的模型服务。
                </span>
              </button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {form.mode === "hydrogen" ? (
              <div className="flex flex-col gap-2 sm:col-span-2">
                <Label htmlFor="hydrogen-preset">Hydrogen 模型档位</Label>
                <Select
                  id="hydrogen-preset"
                  value={isPresetHydrogenModel ? form.model : "custom"}
                  onChange={(event) => {
                    if (event.target.value !== "custom") {
                      patch({ model: event.target.value });
                    }
                  }}
                >
                  {HYDROGEN_MODELS.map((modelId) => (
                    <option key={modelId} value={modelId}>
                      {HYDROGEN_MODEL_LABELS[modelId]}
                    </option>
                  ))}
                  {!isPresetHydrogenModel ? <option value="custom">自定义模型名（下方修改）</option> : null}
                </Select>
              </div>
            ) : (
              <Field
                label="接口地址（以 /v1 结尾）"
                htmlFor="llm-base-url"
                source={settings.sources.baseUrl}
                fallback={settings.defaults.baseUrl}
                className="sm:col-span-2"
              >
                <Input
                  id="llm-base-url"
                  value={form.baseUrl}
                  onChange={(event) => patch({ baseUrl: event.target.value })}
                  placeholder="https://your-gateway.example.com/v1"
                  spellCheck={false}
                />
              </Field>
            )}

            <Field
              label="模型标识"
              htmlFor="llm-model"
              source={settings.sources.model}
              fallback={settings.defaults.model}
            >
              <Input
                id="llm-model"
                value={form.model}
                onChange={(event) => patch({ model: event.target.value })}
                placeholder="gemini-4-hydrogen-medium"
                spellCheck={false}
              />
            </Field>

            <Field
              label="单次超时时间（秒）"
              htmlFor="llm-timeout"
              source={settings.sources.timeoutMs}
              fallback={String(settings.defaults.timeoutMs / 1000)}
            >
              <Input
                id="llm-timeout"
                type="number"
                min={10}
                max={1800}
                step={1}
                value={form.timeoutSeconds}
                onChange={(event) => patch({ timeoutSeconds: event.target.value })}
              />
            </Field>

            {form.mode === "custom" ? (
              <div className="flex flex-col gap-2 sm:col-span-2">
                <Label htmlFor="llm-api-key">API Key</Label>
                <Input
                  id="llm-api-key"
                  type="password"
                  autoComplete="new-password"
                  value={form.apiKey}
                  onChange={(event) => patch({ apiKey: event.target.value })}
                  disabled={form.clearApiKey}
                />
                <p className="text-xs text-muted-foreground">{keyNote}</p>
                {settings.apiKeyState !== "env" && (
                  <Label className="flex items-center gap-2 font-normal">
                    <Checkbox
                      checked={form.clearApiKey}
                      onCheckedChange={(checked) => patch({ clearApiKey: checked === true, apiKey: "" })}
                    />
                    清除已保存的密钥，改用环境变量里的
                  </Label>
                )}
              </div>
            ) : (
              <p className="text-xs text-[#516582] sm:col-span-2">
                内置直连模式直接复用本机 Hydrogen 登录态（无需填写 API Key）。视频多模态拆解建议超时保持在
                120–180 秒。
              </p>
            )}

            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label>推理强度</Label>
              <RadioGroup
                aria-label="推理强度"
                value={form.reasoningEffort}
                onValueChange={(value) => patch({ reasoningEffort: value as ReasoningEffort })}
                className="flex flex-wrap gap-6"
              >
                {reasoningEfforts.map((effort) => (
                  <Label key={effort} className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value={effort} />
                    {REASONING_EFFORT_LABELS[effort]}
                  </Label>
                ))}
              </RadioGroup>
              <p className="text-xs text-muted-foreground">
                Hydrogen 通道建议选“不指定”（按所选 Low / Medium / High 档位自动运行）。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={pending !== null || !dirty}>
              {pending === "save" ? "保存中…" : "保存配置"}
            </Button>
            <Button variant="outline" onClick={testConnection} disabled={pending !== null}>
              {pending === "test" ? "正在调用测试…" : "测试 Hydrogen / 模型连接"}
            </Button>
            <span className="text-xs text-muted-foreground">测试用的是上面当前选择的值，不需要先保存。</span>
          </div>
          {pending === "test" && (
            <p className="text-sm text-muted-foreground">正在真实调用模型并校验结构化 JSON 输出，请稍候…</p>
          )}
          {result && (
            <Alert variant={result.ok ? "default" : "destructive"}>
              <AlertTitle>测试结果</AlertTitle>
              <AlertDescription>
                {result.message}（模型 {result.model}，用时 {(result.durationMs / 1000).toFixed(1)} 秒
                {result.outputTokens !== null ? `，输出 ${result.outputTokens} 个 token` : ""}）
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
