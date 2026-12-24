import {queueEnabled,enqueue,drain} from "@/lib/orders/staging-ops";
import { ordersPaused, pauseKey } from "@/lib/order-maintenance";
import { NextRequest } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq, desc, and, gte, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { generateOrderNo, TAX_RATE } from "@/lib/utils";
import { conflict, forbidden, internalError, notFound, ok, unauthorized, validationError } from "@/lib/api-response";
import { isPostgresRuntime } from "@/lib/env";
import { sendOrderPostCommitNotifications } from "@/lib/orders/post-commit-notifications";
import { changeInventory } from "@/lib/inventory";
import { managedProfileIncomplete } from "@/lib/managed-auth";

const orderItemSchema = z.object({
  productId: z.string(),
  boxes: z.number().int().min(1),
});

const createOrderSchema = z.object({
  expectedTotal: z.number().int().nonnegative().optional(),
  requestId: z.string().uuid().optional(),
  shippingAddressId: z.string(),
  items: z.array(orderItemSchema).min(1),
  memo: z.string().max(500).optional(),
});

export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();

  const memberId = session.user.id;
  const role = (session.user as { role: string }).role;
  if (role !== "member") return forbidden();

  try {
    const data = await db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.memberId, memberId))
      .orderBy(desc(schema.orders.createdAt));
    return Response.json(data);
  } catch (e) {
    console.error("orders GET error:", e);
    return internalError("注文履歴の取得に失敗しました");
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();

  const role = (session.user as { role: string }).role;
  if (role !== "member") return forbidden();

  const body = await req.json().catch(() => null);
  if (!body) return validationError("リクエストが不正です");

  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    return validationError();
  }

  const memberId = session.user.id;
  const { shippingAddressId, items, memo } = parsed.data;

  if (new Set(items.map(i => i.productId)).size !== items.length) return validationError("同じ商品の箱数をまとめてください");
  const key = parsed.data.requestId;
  const digest = key && await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([memberId, key])));
  const operationId = digest ? "op-" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") : undefined;
  const signature = (rows: { productId: string; boxes: number }[]) =>
    JSON.stringify(rows.map(i => [i.productId, i.boxes]).sort());
  async function replay(tx: typeof db) {
    if (!operationId) return;
    const [prior] = await tx.select().from(schema.orders)
      .where(and(eq(schema.orders.memberId, memberId), eq(schema.orders.id, operationId)));
    if (!prior) return;
    const lines = await tx.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, prior.id));
    if (shippingAddressId !== prior.shippingAddressId || (memo ?? null) !== prior.memo || signature(lines) !== signature(items))
      throw new Error("KEY_CONFLICT");
    return { id: prior.id, orderNo: prior.orderNo, isDuplicate: true as const };
  }

  try {
    const previous = await replay(db);
    if (previous) return ok({ orderId: previous.id, orderNo: previous.orderNo }, "受付済みの注文です");
    if (await ordersPaused()) return conflict("メンテナンスのため新規受注を一時停止しています。時間をおいてお試しください。");
    const [member] = await db
      .select({ id: schema.members.id, email: schema.members.email, companyName: schema.members.companyName, contactName: schema.members.contactName, phone: schema.members.phone, address: schema.members.address, rankId: schema.members.rankId })
      .from(schema.members)
      .where(eq(schema.members.id, memberId));

    if (!member) return notFound("会員が見つかりません");
    if (session.user.managedAuth && managedProfileIncomplete(member)) {
      return conflict("注文前に、本部へ店舗名・担当者・電話番号・住所の登録をご依頼ください。");
    }

    const [rank] = await db
      .select()
      .from(schema.memberRanks)
      .where(eq(schema.memberRanks.id, member.rankId));

    if (!rank) return internalError("ランク情報が見つかりません");

    const [shippingAddress] = await db
      .select({ id: schema.shippingAddresses.id })
      .from(schema.shippingAddresses)
      .where(
        and(
          eq(schema.shippingAddresses.id, shippingAddressId),
          eq(schema.shippingAddresses.memberId, memberId),
          isNull(schema.shippingAddresses.deletedAt)
        )
      );
    if (!shippingAddress) return validationError("配送先が正しくありません");

    const rate = typeof rank.rate === "string" ? parseFloat(rank.rate) : rank.rate;

    const [publishedTerms] = await db
      .select()
      .from(schema.terms)
      .where(eq(schema.terms.isPublished, true))
      .orderBy(desc(schema.terms.version))
      .limit(1);

    if (publishedTerms) {
      const [consent] = await db
        .select()
        .from(schema.memberTermsConsents)
        .where(eq(schema.memberTermsConsents.memberId, memberId))
        .orderBy(desc(schema.memberTermsConsents.agreedAt))
        .limit(1);
      if (consent?.termsId !== publishedTerms.id) {
        return conflict("最新の約款に同意してから注文してください。");
      }
    }

    let subtotal = 0;
    const orderItemValues: typeof schema.orderItems.$inferInsert[] = [];

    for (const item of items) {
      const [product] = await db.select().from(schema.products).where(eq(schema.products.id, item.productId));
      if (!product || !product.isActive) {
        return notFound(`商品が見つかりません: ${item.productId}`);
      }

      // Stock is checked atomically after acquiring the member lock and replaying retries.
      const unitPricePerBox = Math.round(product.retailPrice * product.bottlesPerBox * rate);
      const itemSubtotal = unitPricePerBox * item.boxes;
      subtotal += itemSubtotal;

      orderItemValues.push({
        orderId: "",
        productId: product.id,
        productName: product.name,
        boxes: item.boxes,
        bottlesPerBox: product.bottlesPerBox,
        unitPricePerBox,
        rateApplied: rate,
        subtotal: itemSubtotal,
      });
    }

    const taxAmount = Math.round(subtotal * TAX_RATE);
    const total = subtotal + taxAmount;
    if (!Number.isSafeInteger(total) || total < 0 || total > 2147483647) return validationError("注文金額が範囲外です。箱数をご確認ください。");
    if (parsed.data.expectedTotal !== undefined && parsed.data.expectedTotal !== total)
      return conflict("金額が変更されました。再読み込みして価格を確認してください。");

    let orderNo = generateOrderNo();

    // 同一会員の同時多重送信（ダブルクリック・ネットワーク再送）で同じ内容の
    // 注文が複数作成されるのを防ぐため、会員単位のアドバイザリロックで
    // 注文作成トランザクションを直列化し、直近の同一内容注文があれば
    // 新規作成せずその注文を返す。
    const run = isPostgresRuntime()
      ? <T>(fn: (tx: typeof db) => Promise<T>) => db.transaction(async (tx: typeof db) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${memberId}))`);
          return fn(tx);
        })
      : <T>(fn: (tx: typeof db) => Promise<T>) => fn(db);

    const itemSignature = [...items]
      .sort((a, b) => a.productId.localeCompare(b.productId))
      .map((i) => `${i.productId}:${i.boxes}`)
      .join(",");

    const order = await run(async (tx) => {
      const previous = await replay(tx);
      if (previous) return previous;
      // Share the maintenance lock while committing; pausing takes the exclusive lock.
      if (process.env.APP_ENV === "staging") {
        if (isPostgresRuntime()) await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${pauseKey}))`);
        if (await ordersPaused(tx)) throw new Error("PAUSED");
      }
      const [account] = await tx.select({ status: schema.members.status, rankId: schema.members.rankId })
        .from(schema.members).where(eq(schema.members.id, memberId));
      if (account?.status !== "approved") throw new Error("NOT_APPROVED");
      if (account.rankId !== member.rankId) throw new Error("RANK_CHANGED");
      const [activeAddress] = await tx.select({ id: schema.shippingAddresses.id }).from(schema.shippingAddresses)
        .where(and(eq(schema.shippingAddresses.id, shippingAddressId), eq(schema.shippingAddresses.memberId, memberId),
          isNull(schema.shippingAddresses.deletedAt)));
      if (!activeAddress) throw new Error("STALE_ADDRESS");
      // A second device can generate another key for the same cart.
      {
        const duplicateWindowStart = new Date(Date.now() - 10_000);
        const recentOrders = await tx
          .select({ id: schema.orders.id, orderNo: schema.orders.orderNo })
          .from(schema.orders)
          .where(
            and(
              eq(schema.orders.memberId, memberId),
              eq(schema.orders.shippingAddressId, shippingAddressId),
              eq(schema.orders.total, total),
              gte(schema.orders.createdAt, duplicateWindowStart)
            )
          )
          .orderBy(desc(schema.orders.createdAt));

        for (const candidate of recentOrders) {
          const candidateItems = await tx
            .select({ productId: schema.orderItems.productId, boxes: schema.orderItems.boxes })
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, candidate.id));
          const candidateSignature = candidateItems
            .sort((a: { productId: string; boxes: number }, b: { productId: string; boxes: number }) => a.productId.localeCompare(b.productId))
            .map((i: { productId: string; boxes: number }) => `${i.productId}:${i.boxes}`)
            .join(",");
          if (candidateSignature === itemSignature) {
            if (operationId) throw new Error("DUPLICATE_CART");
            return { ...candidate, isDuplicate: true as const };
          }
        }
      }
      const insertOrder = () => tx
        .insert(schema.orders)
        .values({
          id: operationId,
          orderNo,
          memberId,
          shippingAddressId,
          status: "pending",
          subtotal,
          taxRate: String(TAX_RATE),
          taxAmount,
          total,
          memo: memo ?? null,
          lastStatusChangedAt: new Date(),
          lastStatusChangedBy: memberId,
        })
        .onConflictDoNothing({ target: schema.orders.orderNo })
        .returning();

      let [created] = await insertOrder();
      for (let attempt = 0; !created && attempt < 5; attempt++) {
        orderNo = generateOrderNo();
        [created] = await insertOrder();
      }
      if (!created) throw new Error("ORDER_NUMBER_BUSY");

      await tx.insert(schema.orderItems).values(
        orderItemValues.map((item) => ({ ...item, orderId: created.id }))
      );

      for (const item of [...items].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const stock = await changeInventory(tx, item.productId, -item.boxes, memberId);

        await tx.insert(schema.inventoryMovements).values({
          productId: item.productId,
          orderId: created.id,
          movementType: "order_allocation",
          quantityDelta: -item.boxes,
          quantityBefore: stock.before,
          quantityAfter: stock.after,
          reason: "注文作成",
          actorId: memberId,
          actorRole: "member",
        });
      }

      await tx.insert(schema.orderStatusHistories).values({
        orderId: created.id,
        fromStatus: null,
        toStatus: "pending",
        reason: "注文作成",
        actorId: memberId,
        actorRole: "member",
      });

      await tx.insert(schema.auditLogs).values({
        actorId: memberId,
        actorRole: "member",
        action: "create_order",
        targetType: "order",
        targetId: created.id,
        afterValue: JSON.stringify({ orderNo, total }),
      });

      if(queueEnabled()) await enqueue(tx,{
          orderId: created.id,
          orderNo: created.orderNo,
          memberCompanyName: member.companyName,
          items: orderItemValues.map((item) => ({
            productName: item.productName,
            boxes: item.boxes,
          })),
          total: created.total,
          createdAt: created.createdAt,
        });
      return { ...created, isDuplicate: false as const };
    });

    if (!order.isDuplicate) {
      await sendOrderPostCommitNotifications({
        isDuplicate: false,
        email: {
          to: member.email,
          companyName: member.companyName,
          orderNo: order.orderNo,
          total: order.total,
        },
        line: {
          orderId: order.id,
          orderNo: order.orderNo,
          memberCompanyName: member.companyName,
          items: orderItemValues.map((item) => ({
            productName: item.productName,
            boxes: item.boxes,
          })),
          total: order.total,
          createdAt: order.createdAt,
        },
      }, queueEnabled()?{notifyLine:async()=>({status:"skipped" as const,reason:"disabled" as const})}:{});
      if(queueEnabled()) await drain(db).catch(()=>console.error("queue_drain_failed"));
    }

    return ok({ orderId: order.id, orderNo: order.orderNo }, "注文を作成しました", { status: 201 });
  } catch (e) {
    if (e instanceof Error && e.message === "NOT_APPROVED") return forbidden();
    if (e instanceof Error && e.message === "RANK_CHANGED") return conflict("取引条件が変わりました。再読み込みしてください。");
    if (e instanceof Error && e.message === "PAUSED") return conflict("新規受注は一時停止中です。");
    if (e instanceof Error && e.message === "DUPLICATE_CART") return conflict("同じ内容の注文を受け付けた直後です。注文履歴を確認してください。");
    if (e instanceof Error && e.message === "KEY_CONFLICT") return conflict("受付済みの注文と内容が異なります。履歴をご確認ください。");
    if (e instanceof Error && e.message === "STALE_ADDRESS") return conflict("配送先が変更されました。選び直してください。");
    if (e instanceof Error && (e.message === "INSUFFICIENT_STOCK" || e.message === "INVENTORY_CONFLICT")) {
      return conflict("在庫が不足しました。注文は作成されていません。");
    }
    console.error("create order error", e instanceof Error ? e.name : "unknown");
    return internalError("受付結果を確認できません。再注文せず履歴をご確認ください。");
  }
}
