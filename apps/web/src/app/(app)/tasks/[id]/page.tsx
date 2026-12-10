// 发布任务详情页（PRD 3.4.8 / 4.4；交互原型 04）：读取一条任务和发布账号，办理都在页面里进行。
// 带推广入口的任务在页头多一个“查看推广漏斗”的入口。

import { getCore, isDomainError } from "@geo-platform/core";
import { AccessRestricted } from "@/components/app/access-restricted";
import { Panel } from "@/components/app/panel";
import { TaskDetail } from "@/components/app/task-detail";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "发布任务详情" };

export default async function TaskPage({ params }: PageProps<"/tasks/[id]">) {
  const { id } = await params;
  const actor = await requirePageActor(`/tasks/${id}`);
  const core = getCore();

  const task = await core.publishing.getTask(actor, id).catch((error: unknown) => {
    // 别人的任务和根本不存在的任务是同一种结果，页面只说无法访问。
    if (isDomainError(error) && error.code === "NOT_FOUND") return null;
    // 没有发帖资格的员工：页面照常打开，只给一句说明。
    if (isDomainError(error) && error.code === "FORBIDDEN") return "forbidden";
    throw error;
  });

  if (task === null) return <AccessRestricted returnHref="/tasks" />;
  if (task === "forbidden") {
    return (
      <Panel>
        <p className="text-sm text-muted-foreground">你的账号没有发帖资格，不能查看或办理发布任务。</p>
      </Panel>
    );
  }

  // 按任务关联的渠道账号匹配对应配置；账号没读到时页面照常打开，只是改期时选不了自动发帖。
  const [accounts, promotion] = await Promise.all([
    core.catalog.listChannelAccounts().catch(() => []),
    // 按普通内容发布的任务没有漏斗；读不到（例如没有发帖资格）时同样不显示入口。
    core.promotion
      .getFunnel(actor, id)
      .then((funnel) => (funnel ? { entryType: funnel.entry.type, entryCode: funnel.entry.code } : null))
      .catch(() => null),
  ]);
  const account = accounts.find((a) => a.id === task.account.id) ?? accounts[0] ?? null;
  return <TaskDetail key={task.id} task={task} account={account} promotion={promotion} />;
}
