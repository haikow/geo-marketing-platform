/**
 * 操作范围。浏览器里登录的员工按身份获得能力（发帖资格、管理员另行核验）；
 * bot 令牌按范围逐项授予，默认不含“确认发布”。
 */
export const SCOPES = [
  "content:read",
  "content:write",
  "generation:request",
  "publish:confirm",
  "geo:read",
  "geo:write",
  "viral:read",
  "viral:write",
  "admin",
] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Record<Scope, string> = {
  "content:read": "查看本人内容",
  "content:write": "新建和保存草稿",
  "generation:request": "发起 AI 选题与成稿",
  "publish:confirm": "确认发布计划",
  "geo:read": "查看监测证据",
  "geo:write": "登记监测证据",
  "viral:read": "查看爆款库与达人库",
  "viral:write": "登记拆解与达人建联",
  admin: "受控后台管理",
};

export const DEFAULT_BOT_SCOPES: readonly Scope[] = ["content:read", "content:write", "generation:request"];

export const ALL_SCOPES: readonly Scope[] = SCOPES;
