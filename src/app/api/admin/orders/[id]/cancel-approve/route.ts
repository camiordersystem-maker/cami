import { NextRequest } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { changeInventory } from "@/lib/inventory";
import { requireEditor } from "@/lib/admin-auth";
import { conflict, internalError, notFound, ok } from "@/lib/api-response";
import { withMemberLock, assertCancellable, billedMessage } from "@/lib/orders/serialize";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const authErr = requireEditor(session);
  if (authErr) return authErr;

  const [order] = await db
    .select({
      id: schema.orders.id, status: schema.orders.status, memberId: schema.orders.memberId,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, (await params).id));

  if (!order) return notFound("注文が見つかりません");

  if (order.status !== "cancel_requested") {
    return conflict("キャンセル申込中の注文ではありません");
  }

  try {
    await withMemberLock(order.memberId, async (tx) => {
      await assertCancellable(tx, order.id);
      const items = await tx
        .select({ productId: schema.orderItems.productId, boxes: schema.orderItems.boxes })
        .from(schema.orderItems)
        .where(eq(schema.orderItems.orderId, order.id));

      const updated = await tx
        .update(schema.orders)
        .set({
          status: "cancelled",
          updatedAt: new Date(),
          lastStatusChangedAt: new Date(),
          lastStatusChangedBy: session!.user.id,
        })
        .where(and(eq(schema.orders.id, order.id), eq(schema.orders.status, "cancel_requested")))
        .returning({ id: schema.orders.id });

      if (updated.length === 0) throw new Error("ORDER_UPDATE_CONFLICT");

      for (const item of items) {
        const stock = await changeInventory(tx, item.productId, item.boxes, session!.user.id);
        await tx.insert(schema.inventoryMovements).values({
          productId: item.productId,
          orderId: order.id,
          movementType: "cancellation_return",
          quantityDelta: item.boxes,
          quantityBefore: stock.before,
          quantityAfter: stock.after,
          reason: "キャンセル承認",
          actorId: session!.user.id,
          actorRole: "admin",
        });
      }

      await tx.insert(schema.orderStatusHistories).values({
        orderId: order.id,
        fromStatus: "cancel_requested",
        toStatus: "cancelled",
        reason: "キャンセル承認",
        actorId: session!.user.id,
        actorRole: "admin",
      });

      await tx.insert(schema.auditLogs).values({
        actorId: session!.user.id,
        actorRole: "admin",
        action: "cancel_approve",
        targetType: "order",
        targetId: order.id,
        beforeValue: JSON.stringify({ status: "cancel_requested" }),
        afterValue: JSON.stringify({ status: "cancelled" }),
      });
    });

    return ok({ id: order.id });
  } catch (e) {
    if (e instanceof Error && e.message === "BILLED") return conflict(billedMessage);
    console.error("cancel approve error:", e);
    if (e instanceof Error && e.message === "ORDER_UPDATE_CONFLICT") {
      return conflict("注文状態が他の操作で変更されました。再読み込みしてください。");
    }
    return internalError("キャンセル承認に失敗しました");
  }
}
