"use client";

// bot 令牌管理。明文只在创建时显示一次；bot 令牌不能管理令牌，所以这里一定是登录员工在操作。

import { DEFAULT_BOT_SCOPES, SCOPE_LABELS, type Scope } from "@geo-platform/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api-client";
import { copyTextToClipboard } from "@/lib/request-key";

interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  /** 下面的时间已由服务端按上海时间格式化 */
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  revokedAt: string | null;
}

interface TokenManagerProps {
  tokens: TokenRow[];
  /** 本人拥有的范围：可授予的上限 */
  grantableScopes: readonly Scope[];
  /** 浏览器访问本站所用的协议与主机名，用来拼出 bot 要连接的地址 */
  origin: string;
}

export function TokenManager({ tokens, grantableScopes, origin }: TokenManagerProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>([...DEFAULT_BOT_SCOPES]);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);

  // 可授予的只有本人拥有的范围；管理类范围不给 bot。
  const offerable = grantableScopes.filter((scope) => scope !== "admin");

  async function create() {
    if (pending) return;
    setPending(true);
    try {
      const result = await api<{ token: string; view: { name: string } }>("/api/v1/tokens", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), scopes }),
      });
      setOpen(false);
      setName("");
      setCreated({ token: result.token, name: result.view.name });
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    if (pending) return;
    setPending(true);
    try {
      await api(`/api/v1/tokens/${id}`, { method: "DELETE" });
      toast.success("令牌已撤销");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h2 className="font-medium">Bot 令牌</h2>
        <p className="text-sm text-muted-foreground">
          给 Grok bot 之类的 AI 客户端签发令牌。令牌以你的身份行动，所有操作记在你名下；默认不能确认发布。
        </p>
      </div>

      <Alert>
        <AlertTitle>接入方式</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          <span>
            MCP 地址：<code className="rounded bg-muted px-1.5 py-0.5">{origin}/api/mcp</code>
          </span>
          <span>
            HTTP 接口：携带请求头{" "}
            <code className="rounded bg-muted px-1.5 py-0.5">Authorization: Bearer geobot_…</code>，从{" "}
            <a href="/api/v1" className="underline" target="_blank" rel="noreferrer">
              /api/v1
            </a>{" "}
            的说明页开始。
          </span>
          <span className="text-muted-foreground">
            两种方式共用同一套规则：写稿只能依据产品资料，创建类请求要带幂等键，AI 稿必须由人确认后才能发布。
          </span>
        </AlertDescription>
      </Alert>

      {created && (
        <Card className="border-primary">
          <CardHeader>
            <CardTitle>令牌已创建：{created.name}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <p className="text-destructive">明文只显示这一次，请立即复制保存。</p>
            <code className="rounded-lg bg-muted p-3 font-mono text-xs break-all">{created.token}</code>
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  await copyTextToClipboard(created.token);
                  toast.success("已复制");
                }}
              >
                复制
              </Button>
              <Button size="sm" variant="outline" onClick={() => setCreated(null)}>
                我已保存
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center justify-between">
        <h3 className="font-medium">我的令牌</h3>
        <Button onClick={() => setOpen(true)}>签发令牌</Button>
      </div>

      {tokens.length === 0 ? (
        <p className="text-muted-foreground">还没有令牌。</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {tokens.map((token) => (
            <li key={token.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {token.name}
                  <span className="font-mono text-xs text-muted-foreground">{token.prefix}…</span>
                  {token.revokedAt ? (
                    <Badge variant="secondary">已撤销</Badge>
                  ) : token.expired ? (
                    <Badge variant="secondary">已过期</Badge>
                  ) : (
                    <Badge variant="outline">有效</Badge>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  权限：{token.scopes.map((scope) => SCOPE_LABELS[scope]).join("、")}
                </p>
                <p className="text-xs text-muted-foreground">
                  签发于 {token.createdAt}
                  {token.expiresAt ? ` · 到期 ${token.expiresAt}` : " · 长期有效"}
                  {token.lastUsedAt ? ` · 最近使用 ${token.lastUsedAt}` : " · 还没用过"}
                  {token.revokedAt ? ` · 撤销于 ${token.revokedAt}` : ""}
                </p>
              </div>
              {!token.revokedAt && (
                <Button size="sm" variant="ghost" onClick={() => revoke(token.id)} disabled={pending}>
                  撤销
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>签发令牌</DialogTitle>
            <DialogDescription>给它起个名字，方便日后辨认是哪个客户端在用。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="token-name">名称</Label>
              <Input
                id="token-name"
                value={name}
                maxLength={40}
                onChange={(event) => setName(event.target.value)}
                placeholder="Grok bot"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label>权限范围</Label>
              {offerable.map((scope) => (
                <Label key={scope} className="flex items-start gap-3 font-normal">
                  <Checkbox
                    checked={scopes.includes(scope)}
                    onCheckedChange={(checked) =>
                      setScopes((current) =>
                        checked === true ? [...current, scope] : current.filter((value) => value !== scope),
                      )
                    }
                    disabled={scopes.length === 1 && scopes.includes(scope)}
                  />
                  <span>
                    <span className="font-medium">{SCOPE_LABELS[scope]}</span>
                    <span className="block text-muted-foreground">{SCOPE_HINT[scope]}</span>
                  </span>
                </Label>
              ))}
            </div>
            {scopes.includes("publish:confirm") && (
              <p className="text-sm text-destructive">
                含“确认发布计划”的令牌可以替你确认发布。只在确实需要让 AI
                自动提交发布时才勾选，并确保它会真的做核验。
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button onClick={create} disabled={pending || name.trim().length === 0 || scopes.length === 0}>
              {pending ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const SCOPE_HINT: Record<Scope, string> = {
  "content:read": "查看本人的稿件",
  "content:write": "新建与保存草稿（经令牌写的稿子进入“待确认”）",
  "generation:request": "发起 AI 选题与成稿，占用你的每日次数",
  "publish:confirm": "确认发布：替你提交发布计划（不等于已经发布）",
  "geo:read": "查看监测证据",
  "geo:write": "登记监测证据",
  "viral:read": "查看爆款库与达人库",
  "viral:write": "写拆解、认领达人、登记建联（经令牌写的稿子进入“待确认”）",
  admin: "受控后台管理（不授予 bot）",
};
