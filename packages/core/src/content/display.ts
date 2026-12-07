// 稿件易读状态的物化。计算规则只有 shared 里的 deriveContentDisplay 一份；
// 任何改变版本或发布任务的写入，都要在同一事务内调用这里的刷新。

import { contentTable, contentVersionTable, publishTaskTable, receiptTable, type Tx } from "@geo-platform/db";
import { deriveContentDisplay } from "@geo-platform/shared";
import { and, eq } from "drizzle-orm";

export async function refreshContentDisplay(tx: Tx, contentId: string): Promise<void> {
  const [content] = await tx
    .select({ currentVersionId: contentTable.currentVersionId })
    .from(contentTable)
    .where(eq(contentTable.id, contentId));
  if (!content?.currentVersionId) return;
  const currentVersionId: string = content.currentVersionId;

  const [version] = await tx
    .select({
      sourceType: contentVersionTable.sourceType,
      status: contentVersionTable.status,
    })
    .from(contentVersionTable)
    .where(eq(contentVersionTable.id, currentVersionId));
  if (!version) return;

  const tasks = await tx
    .select({
      status: publishTaskTable.status,
      publishMode: publishTaskTable.publishMode,
      scheduledAt: publishTaskTable.scheduledAt,
    })
    .from(publishTaskTable)
    .where(eq(publishTaskTable.versionId, currentVersionId));

  const [history] = await tx
    .select({ id: publishTaskTable.id })
    .from(publishTaskTable)
    .innerJoin(
      receiptTable,
      and(eq(receiptTable.taskId, publishTaskTable.id), eq(receiptTable.status, "valid")),
    )
    .where(and(eq(publishTaskTable.contentId, contentId), eq(publishTaskTable.status, "succeeded")))
    .limit(1);

  const display = deriveContentDisplay({
    currentVersion: version,
    tasks,
    hasPublishedHistory: Boolean(history),
  });
  await tx
    .update(contentTable)
    .set({ displayStatus: display.status, displayHint: display.hint })
    .where(eq(contentTable.id, contentId));
}
