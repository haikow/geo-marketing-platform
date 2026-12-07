// Better Auth 实例。只做登录与会话这一件事；账号开通、停用、重设密码在 admin.ts。

import { authConfig, trustedProxies } from "@geo-platform/config";
import { authSchemaMap, getDb } from "@geo-platform/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, bearer, username } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";

/** 管理插件内置动作的权限声明。普通员工没有任何管理权限。 */
const ac = createAccessControl({
  user: [
    "create",
    "list",
    "update",
    "delete",
    "set-role",
    "set-password",
    "ban",
    "set-ban-reason",
    "remove-ban",
    "impersonate",
    "revoke-session",
  ],
});
const adminRole = ac.newRole({
  user: [
    "create",
    "list",
    "update",
    "delete",
    "set-role",
    "set-password",
    "ban",
    "remove-ban",
    "revoke-session",
  ],
});
const memberRole = ac.newRole({});

declare global {
  // 开发模式热更新时避免重复创建实例。
  var __geoPlatformAuth: ReturnType<typeof createAuth> | undefined;
}

export type Auth = ReturnType<typeof createAuth>;

/** Better Auth 的路由前缀。页面与 HTTP API 把这个前缀下的请求交给 auth.handler。 */
export const AUTH_BASE_PATH = "/api/auth";

function createAuth() {
  const config = authConfig();
  return betterAuth({
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    database: drizzleAdapter(getDb(), { provider: "pg", schema: authSchemaMap }),
    emailAndPassword: {
      enabled: true,
      // 登录只用账号和密码，邮箱是 Better Auth 的必填字段，按登录名生成占位值。
      requireEmailVerification: false,
      // 不开放自助注册：账号由管理员开通。
      disableSignUp: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    user: {
      additionalFields: {
        postingEligible: { type: "boolean", input: false, required: false, defaultValue: false },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // 不启用 cookie 缓存：每次请求都查库，停用后会话立即失效。
      cookieCache: { enabled: false },
    },
    rateLimit: {
      // 按客户端地址的粗粒度防洪，计数保存在进程内存里：多实例部署时各算各的。
      // “连续失败需限频”（PRD 2.1）按登录名计数，在 sign-in.ts 里实现，不依赖这里。
      enabled: true,
      window: 60,
      max: 100,
      // Better Auth 对登录类接口内置了“10 秒内最多 3 次”的规则，按地址计数：
      // 办公室共用一个出口地址时，几个人先后登录就会有人被挡。这里放宽为每分钟 30 次，
      // 只留防洪作用；防猜密码靠按登录名计数的连续失败限频。
      customRules: { "/sign-in/username": { window: 60, max: 30 } },
    },
    advanced: {
      // 只信任这些代理转发来的客户端地址，否则任何人都能伪造 X-Forwarded-For 绕过限频。
      ipAddress: { trustedProxies: trustedProxies() },
    },
    plugins: [
      username({ displayUsername: false, minUsernameLength: 3, maxUsernameLength: 30 }),
      // 角色只有 admin / member 两种。员工管理在本包的 identity/admin.ts 里实现，
      // 不经过插件的管理端点；这里的权限声明只为让角色类型收窄并与插件内置语义保持一致。
      admin({
        ac,
        defaultRole: "member",
        adminRoles: ["admin"],
        roles: { admin: adminRole, member: memberRole },
      }),
      // 允许 Authorization: Bearer <会话令牌>；bot 令牌在 session.ts 里单独解析。
      bearer(),
    ],
  });
}

export function getAuth(): Auth {
  globalThis.__geoPlatformAuth ??= createAuth();
  return globalThis.__geoPlatformAuth;
}
