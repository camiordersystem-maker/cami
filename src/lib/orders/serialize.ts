import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceOrders, orders } from "@/lib/db/schema";
import { isPostgresRuntime } from "@/lib/env";

export const billedMessage = "請求書発行済み、または入金済みです。取消前に本部で精算をご確認ください。";

// Same transaction-scoped lock as order placement, before reading invoice candidates.
export async function withMemberLock<T>(memberId: string, work: (tx: typeof db) => Promise<T>): Promise<T> {
  if (!isPostgresRuntime()) return work(db);
  return db.transaction(async (tx: typeof db) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${memberId}))`);
    return work(tx);
  });
}

export async function assertCancellable(tx: typeof db, id: string) {
  const [invoice] = await tx.select({ id: invoiceOrders.invoiceId }).from(invoiceOrders)
    .where(eq(invoiceOrders.orderId, id)).limit(1);
  const [current] = await tx.select({ payment: orders.paymentStatus }).from(orders).where(eq(orders.id, id));
  if (invoice || current?.payment === "paid") throw new Error("BILLED");
}
