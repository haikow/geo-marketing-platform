"use client";

// Shlink 短链服务配置表单：管理员在这里填 Shlink 的接口地址、API Key 和短链域名。
// 密钥只进不出：已保存的只显示末 4 位，输入框留空表示不修改。

import type { ShlinkSettingsView, ShlinkTestResult } from "@geo-platform/core";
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
import { api, errorMessage, type Jsonified } from "@/lib/api-client";

export interface ShlinkSettingsFormProps {
  settings: Omit<Jsonified<ShlinkSettingsView>, "updatedAt"> & { updatedAt: string | null };
}

interface FormState {
  baseUrl: string;
  publicUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  domain: string;
  timeoutSeconds: string;
}

const SOURCE_LABELS = { settings: "页面配置", env: "环境变量默认" } as const;

function payload(form: FormState): Record<string, unknown> {
  const body: Record<string, unknown> = {
    baseUrl: form.baseUrl.trim(),
    publicUrl: form.publicUrl.trim(),
    domain: form.domain.trim(),
    timeoutMs: Number(form.timeoutSeconds) * 1000,
  };
  if (form.clearApiKey) body.apiKey = "";
  else if (form.apiKey.trim()) body.apiKey = form.apiKey.trim();
  return body;
}

function problemOf(form: FormState): string | null {
  const url = form.baseUrl.trim();
  if (url && !/^https?:\/\/\S+/i.test(url)) return "接口地址要以 http:// 或 https:// 开头";
  const pub = form.publicUrl.trim();
  if (pub && !/^https?:\/\/\S+/i.test(pub)) return "公开短链前缀要以 http:// 或 https:// 开头";
  const seconds = Number(form.timeoutSeconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
    return "超时时间请填 1 到 60 之间的整数秒";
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
      {source === "settings" && fallback && (
        <p className="text-xs text-muted-foreground">环境变量默认：{fallback}</p>
      )}
    </div>
  );
}

export function ShlinkSettingsForm({ settings }: ShlinkSettingsFormProps) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>({
    baseUrl: settings.baseUrl ?? "",
    publicUrl: settings.publicUrl ?? "",
    apiKey: "",
    clearApiKey: false,
    domain: settings.domain,
    timeoutSeconds: String(settings.timeoutMs / 1000),
  });
  const [pending, setPending] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<ShlinkTestResult | null>(null);

  function patch(changes: Partial<FormState>) {
    setForm((current) => ({ ...current, ...changes }));
  }

  const dirty =
    (form.baseUrl.trim() || null) !== settings.baseUrl ||
    (form.publicUrl.trim() || null) !== settings.publicUrl ||
    form.domain.trim() !== settings.domain ||
    Number(form.timeoutSeconds) !== settings.timeoutMs / 1000 ||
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
      await api("/api/v1/settings/shlink", { method: "PUT", body: JSON.stringify(payload(form)) });
      toast.success("Shlink 配置已保存");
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
        await api<ShlinkTestResult>("/api/v1/settings/shlink/test", {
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
      <>之前保存的密钥解不开了，请重新填写；在此之前用的是环境变量里的密钥。</>
    ) : (
      <>还没有在页面保存密钥，现在用的是环境变量里的。</>
    );

  const statusSummary = settings.baseUrl
    ? `已配置：${settings.baseUrl}`
    : "尚未配置 Shlink 接口地址，当前回退到应用自带的 /r 路由。";

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="font-medium">Shlink 短链服务</h2>
        <p className="text-sm text-muted-foreground">
          接入自托管的 Shlink，统一管理全平台推广短链，并从 Shlink 同步访问来源与渠道数据。未配置时系统继续使用应用自带的
          /r 路由做智能跳转，但无法获取 Shlink 的地理位置统计。
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-5">
          <div className="rounded-lg bg-muted p-3 text-sm">
            <p>{statusSummary}</p>
            {settings.updatedAt && (
              <p className="mt-1 text-xs text-muted-foreground">
                最后修改：{settings.updatedByName ?? "命令行"} · {settings.updatedAt}
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Shlink 接口地址"
              htmlFor="shlink-base-url"
              source={settings.sources.baseUrl}
              fallback={settings.defaults.baseUrl ?? ""}
              className="sm:col-span-2"
            >
              <Input
                id="shlink-base-url"
                value={form.baseUrl}
                onChange={(event) => patch({ baseUrl: event.target.value })}
                placeholder="http://127.0.0.1:8080"
                spellCheck={false}
              />
            </Field>
            <Field
              label="公开短链前缀"
              htmlFor="shlink-public-url"
              source={settings.sources.publicUrl}
              fallback={settings.defaults.publicUrl ?? ""}
              className="sm:col-span-2"
            >
              <Input
                id="shlink-public-url"
                value={form.publicUrl}
                onChange={(event) => patch({ publicUrl: event.target.value })}
                placeholder="https://go.example.com"
                spellCheck={false}
              />
              <p className="text-xs text-muted-foreground">
                访客点击的短链前缀，例如 https://go.example.com。不填时优先用接口地址，再退到 /r 路由。
              </p>
            </Field>
            <Field
              label="短链域名"
              htmlFor="shlink-domain"
              source={settings.sources.domain}
              fallback={settings.defaults.domain}
            >
              <Input
                id="shlink-domain"
                value={form.domain}
                onChange={(event) => patch({ domain: event.target.value })}
                placeholder="go.example.com（多域名时填写）"
                spellCheck={false}
              />
            </Field>
            <Field
              label="超时时间（秒）"
              htmlFor="shlink-timeout"
              source={settings.sources.timeoutMs}
              fallback={String(settings.defaults.timeoutMs / 1000)}
            >
              <Input
                id="shlink-timeout"
                type="number"
                min={1}
                max={60}
                step={1}
                value={form.timeoutSeconds}
                onChange={(event) => patch({ timeoutSeconds: event.target.value })}
              />
            </Field>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="shlink-api-key">API Key</Label>
              <Input
                id="shlink-api-key"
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

          {result && (
            <Alert variant={result.ok ? "default" : "destructive"}>
              <AlertTitle>测试结果</AlertTitle>
              <AlertDescription>
                {result.message}
                {result.version ? `（Shlink ${result.version}，` : "（"}
                用时 {Math.round(result.durationMs)}ms）
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
