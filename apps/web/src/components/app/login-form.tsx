"use client";

// 登录表单：提交期间禁用按钮；失败时保留账号、清空密码（PRD 2.1）。

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// 与服务端统一的失败提示相同；只有服务端没有返回提示时才用到。
const LOGIN_FAILED_MESSAGE = "账号或密码不正确，或账号不可用。";

export function LoginForm({ next }: { next?: string | null }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // 按钮已经禁用时不再提交，防止连点。
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      // 登录接口返回 { ok, message, defaultPath }；被同源校验等入口层拦下时返回 { error: { message } }。
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        defaultPath?: string;
        error?: { message?: string };
      } | null;
      if (response.ok && payload?.ok) {
        // 整页跳转，让服务端组件拿到新的会话。
        window.location.assign(next || payload.defaultPath || "/");
        return;
      }
      setMessage(payload?.message || payload?.error?.message || LOGIN_FAILED_MESSAGE);
      setPassword("");
      setPending(false);
    } catch {
      setMessage("网络连接失败，请检查网络后重试");
      setPassword("");
      setPending(false);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-card p-5 shadow-sm">
      {/* 页面脚本没生效时也不能让浏览器把账号密码放进地址栏：按 POST 提交会直接失败。 */}
      <form onSubmit={submit} method="post" className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor="username">账号</Label>
          <Input
            id="username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            aria-invalid={message !== null}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="password">密码</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={message !== null}
          />
        </div>
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "登录中…" : "登录"}
          </Button>
        </div>
        {message && (
          <p role="alert" className="text-sm text-[#516582]">
            {message}
          </p>
        )}
        <p className="text-sm text-muted-foreground">账号和密码由管理员设置。如需重设密码，请联系管理员。</p>
      </form>
    </div>
  );
}
