"use client";

// 登录后的外壳：左侧深蓝导航、顶部当前项目与账号、右上角员工菜单。
// 导航只放这次已上线的入口；“运营总览”要有发帖资格才看得到，“AI 接入”和令牌管理从右上角的员工菜单进入。

import { cn } from "cn";
import { ChevronDown, LogOut, Menu, Plug, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const NAVIGATION = [
  // 运营总览看的是 App 推广效果，没有发帖资格的员工进去也看不到，所以不显示。
  { href: "/overview", label: "运营总览", prefixes: ["/overview"], overviewOnly: true },
  // 稿件的查看和编辑也属于“内容列表”，所以根路径要单独判断，不能把所有路径都算进去。
  { href: "/", label: "内容列表", prefixes: ["/", "/contents"] },
  { href: "/tasks", label: "发布任务及回执", prefixes: ["/tasks"] },
  { href: "/geo", label: "GEO 监测优化", prefixes: ["/geo"] },
  // 爆款库、拍摄单与达人库覆盖“爆款挖掘 → 秒级拆镜混剪 → 达人审核外联”全链路。
  { href: "/viral", label: "爆款库", prefixes: ["/viral"] },
  { href: "/shooting", label: "拍摄单 / 剪同款", prefixes: ["/shooting"] },
  { href: "/creators", label: "达人库", prefixes: ["/creators"] },
] as const;

const API_STATUS_LABEL = {
  pending: "API 待准入",
  admitted: "API 已准入",
  rejected: "API 未获准",
} as const;

export interface ShellEmployee {
  name: string;
  username: string;
  role: string;
  postingEligible: boolean;
}

interface AppShellProps {
  employee: ShellEmployee | null;
  account: {
    platform: string;
    market: string;
    language: string;
    apiStatus: keyof typeof API_STATUS_LABEL;
    displayName: string;
  } | null;
  /** 当前生效的品牌名；还没配置产品资料时为空 */
  brandName: string | null;
  /** 有没有发帖资格：决定导航里显不显示“运营总览” */
  canViewOverview: boolean;
  children: ReactNode;
}

/** 员工 chip 里的身份说明：管理员、有发帖资格的发布运营、其余的内容运营。 */
function roleLabel(employee: ShellEmployee | null): string {
  if (!employee) return "未命名";
  if (employee.role === "admin") return "管理员";
  return employee.postingEligible ? "发布运营" : "内容运营";
}

export function AppShell({ employee, account, brandName, canViewOverview, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  // 窄屏下把导航收起来，点按钮再展开。
  const [open, setOpen] = useState(false);

  async function logout() {
    try {
      const response = await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error("退出失败");
    } catch {
      toast.error("退出登录失败，请重试");
      return;
    }
    router.replace("/login");
    router.refresh();
  }

  const accountLine = account
    ? `${account.market} · ${account.language} · ${account.displayName || account.platform} · ${API_STATUS_LABEL[account.apiStatus]}`
    : "尚未配置发布账号";

  return (
    <div className="flex min-h-svh flex-1 flex-col md:flex-row">
      <aside className="bg-sidebar text-sidebar-foreground md:w-[215px] md:shrink-0">
        <div className="flex h-16 items-center justify-between pr-3 pl-4">
          <Link href={canViewOverview ? "/overview" : "/"} className="min-w-0 hover:opacity-90">
            <span className="block truncate text-xl leading-tight font-bold text-white">
              GEO 智能营销中台
            </span>
            <span className="block truncate text-sm leading-tight text-[#B9CAE3]">
              {brandName ?? "AIGUTTA"}
            </span>
          </Link>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-white hover:bg-sidebar-accent hover:text-white md:hidden"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-label={open ? "收起导航" : "展开导航"}
          >
            {open ? <X /> : <Menu />}
          </Button>
        </div>
        <nav aria-label="主导航" className={cn("flex-col gap-1 px-3 pb-4 md:flex", open ? "flex" : "hidden")}>
          {NAVIGATION.filter((item) => !("overviewOnly" in item) || canViewOverview).map(
            ({ href, label, prefixes }) => {
              const active = prefixes.some(
                (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
              );
              return (
                <Link
                  key={href}
                  href={href}
                  onClick={() => setOpen(false)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-9 items-center rounded-md px-3 text-sm transition-colors",
                    active
                      ? "bg-sidebar-accent font-medium text-white"
                      : "text-[#D4E2F5] hover:bg-sidebar-accent/60 hover:text-white",
                  )}
                >
                  {label}
                </Link>
              );
            },
          )}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-7">
          <div className="min-w-0">
            <p className="truncate text-[15px] leading-tight font-bold text-[#182D4B]">
              {brandName ?? "AIGUTTA"} 推广项目
            </p>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">{accountLine}</p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <DropdownMenu>
              <DropdownMenuTrigger
                className="flex h-8 items-center gap-1 rounded-full bg-[#EFF4FA] px-3 text-xs text-[#294873] hover:bg-[#E3ECF6]"
                aria-label="员工菜单"
              >
                {employee?.name ?? "未命名"} · {roleLabel(employee)}
                <ChevronDown className="size-3.5" aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="block">
                    <span className="block text-sm text-foreground">{employee?.name}</span>
                    <span className="block">@{employee?.username}</span>
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem render={<Link href="/settings" />}>
                    <Plug aria-hidden />
                    AI 接入与令牌
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={logout}>
                    <LogOut aria-hidden />
                    退出登录
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" onClick={logout}>
              退出
            </Button>
          </div>
        </header>
        <main className="flex flex-1 flex-col gap-5 p-4 md:p-7">{children}</main>
      </div>
    </div>
  );
}
