// 登录后的应用外壳：左侧导航、顶部当前项目与账号、右上角员工菜单。
import { AppShell } from "@/components/app/app-shell";
import { getShellContext, requirePageActor } from "@/lib/server/pages";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const actor = await requirePageActor();
  const context = await getShellContext(actor);
  const employee = context.employee;
  return (
    <AppShell
      employee={
        employee && {
          name: employee.name,
          username: employee.username,
          role: employee.role,
          postingEligible: employee.postingEligible,
        }
      }
      account={context.account}
      brandName={context.brandName}
      canViewOverview={actor.scopes.includes("publish:confirm")}
    >
      {children}
    </AppShell>
  );
}
