// 登录页（PRD 2.1）。失败原因统一提示；连续失败会被限频。

import { getCore } from "@geo-platform/core";
import { safeNextPath } from "@geo-platform/shared";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/app/login-form";

export const metadata: Metadata = { title: "登录" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  // 已登录的员工直接进入工作台：具备发帖或管理资格的默认落到“运营总览”，无发帖资格的落到“内容列表”。
  const params = await searchParams;
  const rawNext = typeof params.next === "string" ? params.next : undefined;
  const safeNext = safeNextPath(rawNext);
  const explicitNext = rawNext && safeNext !== "/" ? safeNext : null;
  const actor = await getCore().identity.resolveActor(await headers(), "web");
  if (actor) {
    const canViewOverview = actor.scopes.includes("publish:confirm");
    redirect(explicitNext ?? (canViewOverview ? "/overview" : "/"));
  }

  return (
    <main className="flex min-h-svh flex-1 justify-center bg-background px-4 pt-20 pb-16">
      <div className="w-full max-w-[500px]">
        <h1 className="text-[27px] leading-tight font-bold">员工登录</h1>
        <p className="mt-1 text-sm text-muted-foreground">公司内部 GEO 智能营销中台</p>
        <div className="mt-5">
          <LoginForm next={explicitNext} />
        </div>
      </div>
    </main>
  );
}
