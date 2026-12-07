// 按负责人串行：同一个员工的并发创建请求（生成任务、监测证据）在这里排队。
// 先锁住负责人这一行，后面的额度判断才不会两次都看到“还剩一次”。
import { authUser, type Tx } from "@geo-platform/db";
import { eq } from "drizzle-orm";

export async function lockOwner(tx: Tx, ownerId: string): Promise<void> {
  await tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.id, ownerId)).for("update");
}
