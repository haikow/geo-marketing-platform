// 页面（服务端组件）共用的读取与门槛。
import type { Actor, AssetView, ChannelAccountView, EmployeeView, QuotaView } from "@geo-platform/core";
import { getCore } from "@geo-platform/core";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Jsonified } from "@/lib/api-client";

/**
 * 服务端读到的视图交给浏览器组件。交给浏览器时日期本来就会变成字符串，
 * 这里先转一次，让调用处的类型和浏览器里拿到的值一致（Jsonified<T>），不用在组件里把 Date 强转成字符串。
 */
export function jsonify<T>(value: T): Jsonified<T> {
  return JSON.parse(JSON.stringify(value)) as Jsonified<T>;
}

/**
 * 页面的身份门槛：没有有效会话就回到登录页。
 * 代理层已经按 Cookie 是否存在拦过一次，这里才是真正的会话校验。
 */
export async function requirePageActor(pathname = "/"): Promise<Actor> {
  const actor = await getCore().identity.resolveActor(await headers(), "web");
  if (!actor) redirect(`/login?next=${encodeURIComponent(pathname)}`);
  return actor;
}

export interface ShellContext {
  employee: EmployeeView | null;
  account: ChannelAccountView | null;
  /** 当前生效的品牌名，显示在导航和顶栏；还没配置产品资料时为空 */
  brandName: string | null;
}

/** 外壳需要的上下文：当前员工、发布账号与品牌。外壳不能因为缺产品资料而整页报错。 */
export async function getShellContext(actor: Actor): Promise<ShellContext> {
  const core = getCore();
  const [employee, account, catalog] = await Promise.all([
    core.identity.getEmployee(actor.userId),
    core.catalog.getChannelAccount(),
    core.catalog.getEffectiveCatalog().catch(() => null),
  ]);
  return { employee, account, brandName: catalog?.brand.name ?? null };
}

/** 可选素材。没有管理范围的 bot 身份不会进到页面，这里按员工本人读取。 */
export async function listAssetsFor(actor: Actor): Promise<AssetView[]> {
  return getCore().catalog.listAssets(actor.userId);
}

export interface GenerationContext {
  /** 今日的次数；读不到时为空，弹窗里就不显示这一行 */
  quota: QuotaView | null;
  /** 等生成结果最多等多久：模型超时时间加一分钟，和 worker 判定任务“失联”的门槛一致 */
  pollLimitMs: number;
  canRequest: boolean;
}

/** “AI 创建”和“修改想法”需要的上下文：当日次数、等待上限和资格。没有资格的员工照常能用页面，只是按钮变灰。 */
export async function getGenerationContext(actor: Actor): Promise<GenerationContext> {
  const core = getCore();
  const [quota, timeoutMs] = await Promise.all([
    core.generation.getQuota(actor).catch(() => null),
    // 模型配置读不出来时按代码默认的 10 分钟等（AGENTS.md「模型接入」）。
    core.settings
      .currentLlm()
      .then((llm) => llm.timeoutMs)
      .catch(() => 600_000),
  ]);
  return {
    quota,
    pollLimitMs: timeoutMs + 60_000,
    canRequest: actor.scopes.includes("generation:request"),
  };
}
