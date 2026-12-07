"use client";

// “模型接入”表单：管理员在这里配置 AI 选题与成稿用的模型，本地 Ollama 和中转的 OpenAI 兼容接口都可以。
// 密钥只进不出：已保存的只显示末 4 位，输入框留空表示不修改。

import type { LlmSettingsView, LlmTestResult } from "@geo-platform/core";
import { REASONING_EFFORT_LABELS, type ReasoningEffort, reasoningEfforts } from "@geo-platform/shared";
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
import { api, errorMessage, type Jsonified } from "@/lib/api-client";

/** updatedAt 已由服务端按上海时间格式化。 */
export interface LlmSettingsFormProps {
  settings: Omit<Jsonified<LlmSettingsView>, "updatedAt"> & { updatedAt: string | null };
}

interface FormState {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 勾上后保存时清除已保存的密钥，改用环境变量里的 */
  clearApiKey: boolean;
  timeoutSeconds: string;
  reasoningEffort: ReasoningEffort;
}

const SOURCE_LABELS = { settings: "页面配置", env: "环境变量默认" } as const;

/** 保存和测试共用的请求体。 */
function payload(form: FormState): Record<string, unknown> {
  const body: Record<string, unknown> = {
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    timeoutMs: Number(form.timeoutSeconds) * 1000,
    reasoningEffort: form.reasoningEffort,
  };
  if (form.clearApiKey) body.apiKey = "";
  else if (form.apiKey.trim()) body.apiKey = form.apiKey.trim();
  return body;
}

/** 发请求之前在页面上先拦一道，省得等一次往返。 */
function problemOf(form: FormState): string | null {
  if (!/^https?:\/\/\S+$/i.test(form.baseUrl.trim())) return "接口地址要以 http:// 或 https:// 开头";
  if (!form.model.trim()) return "请填写模型名称";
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
  /** 这一项当前生效的值来自哪里 */
  source: "settings" | "env";
  /** 环境变量里的默认值；这一项在页面上改过时提示，方便改回去 */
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
      {/* 已经是环境变量默认值时不用再提示一遍 */}
      {source === "settings" && <p className="text-xs text-muted-foreground">环境变量默认：{fallback}</p>}
    </div>
  );
}

export function LlmSettingsForm({ settings }: LlmSettingsFormProps) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>({
    baseUrl: settings.baseUrl,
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
    form.baseUrl.trim() !== settings.baseUrl ||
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
      toast.success("模型配置已保存，对接下来发起的生成生效");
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
      <>还没有在页面保存密钥，现在用的是环境变量里的。本地 Ollama 随便填一个即可，中转服务填它给你的密钥。</>
    );

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="font-medium">模型接入</h2>
        <p className="text-sm text-muted-foreground">
          AI 选题与成稿用的模型。本地 Ollama 和中转的 OpenAI
          兼容接口都可以，保存后对接下来发起的生成立即生效。
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-5">
          <div className="flex flex-col gap-1 rounded-lg bg-muted p-3 text-sm">
            <p>
              当前生效：<span className="font-medium">{settings.model}</span>
              <span className="text-muted-foreground">
                {" · 超时 "}
                {settings.timeoutMs / 1000} 秒 · 推理 {REASONING_EFFORT_LABELS[settings.reasoningEffort]}
              </span>
            </p>
            <p className="break-all font-mono text-xs text-muted-foreground">{settings.baseUrl}</p>
            {settings.updatedAt && (
              <p className="text-xs text-muted-foreground">
                最后修改：{settings.updatedByName ?? "命令行"} · {settings.updatedAt}
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="接口地址"
              htmlFor="llm-base-url"
              source={settings.sources.baseUrl}
              fallback={settings.defaults.baseUrl}
              className="sm:col-span-2"
            >
              <Input
                id="llm-base-url"
                value={form.baseUrl}
                onChange={(event) => patch({ baseUrl: event.target.value })}
                placeholder="http://127.0.0.1:11434/v1"
                spellCheck={false}
              />
            </Field>
            <Field
              label="模型"
              htmlFor="llm-model"
              source={settings.sources.model}
              fallback={settings.defaults.model}
            >
              <Input
                id="llm-model"
                value={form.model}
                onChange={(event) => patch({ model: event.target.value })}
                placeholder="qwen3.8:27b-mlx"
                spellCheck={false}
              />
            </Field>
            <Field
              label="超时时间（秒）"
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
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label>推理强度</Label>
              <RadioGroup
                aria-label="推理强度"
                value={form.reasoningEffort}
                onValueChange={(value) => patch({ reasoningEffort: value as ReasoningEffort })}
                className="flex gap-6"
              >
                {reasoningEfforts.map((effort) => (
                  <Label key={effort} className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value={effort} />
                    {REASONING_EFFORT_LABELS[effort]}
                  </Label>
                ))}
              </RadioGroup>
              <p className="text-xs text-muted-foreground">
                思考型模型开推理后，一次生成要等好几分钟，日常用“关闭”即可；接口不认识“关闭”时选“不指定”。
                {settings.sources.reasoningEffort === "settings" &&
                  `环境变量默认：${REASONING_EFFORT_LABELS[settings.defaults.reasoningEffort]}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={pending !== null || !dirty}>
              {pending === "save" ? "保存中…" : "保存"}
            </Button>
            <Button variant="outline" onClick={testConnection} disabled={pending !== null}>
              {pending === "test" ? "测试中…" : "测试连接"}
            </Button>
            <span className="text-xs text-muted-foreground">测试用的是上面填的值，不需要先保存。</span>
          </div>
          {pending === "test" && (
            <p className="text-sm text-muted-foreground">本地大模型第一次加载要一两分钟，请不要关闭页面。</p>
          )}
          {result && (
            <Alert variant={result.ok ? "default" : "destructive"}>
              <AlertTitle>测试结果</AlertTitle>
              <AlertDescription>
                {result.message}（模型 {result.model}，用时 {Math.round(result.durationMs / 1000)} 秒
                {result.outputTokens !== null ? `，返回 ${result.outputTokens} 个 token` : ""}）
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
