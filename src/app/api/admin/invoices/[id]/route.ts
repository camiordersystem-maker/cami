import { NextRequest, NextResponse } from "next/server";
import { billingPeriodJst, hasPaymentMismatch } from "../billing";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq, and, gte, lt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { requireEditor } from "@/lib/admin-auth";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { FEATURE_FLAGS, NOTIFICATION_TYPES } from "@/lib/constants";
import { sendPaymentOverdueAlert } from "@/lib/email";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session || (session.user as { role: string }).role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [invoice] = await db
      .select()
      .from(schema.monthlyInvoices)
      .where(eq(schema.monthlyInvoices.id, (await params).id));

    if (!invoice) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const [member] = await db
      .select({
        id: schema.members.id,
        companyName: schema.members.companyName,
        contactName: schema.members.contactName,
        email: schema.members.email,
        address: schema.members.address,
        phone: schema.members.phone,
      })
      .from(schema.members)
      .where(eq(schema.members.id, invoice.memberId));

    // 発行時点で固定した対象注文（invoice_orders）を優先する。
    // レコードが無い場合は、この仕組み導入前に発行された請求書なので、
    // 従来どおり期間+ステータスで動的に再集計する（後方互換のフォールバック）。
    const snapshotRows = await db
      .select({ orderId: schema.invoiceOrders.orderId })
      .from(schema.invoiceOrders)
      .where(eq(schema.invoiceOrders.invoiceId, invoice.id));

    let billableOrders: (typeof schema.orders.$inferSelect)[];
    if (snapshotRows.length > 0) {
      const orderIds = snapshotRows.map((r: { orderId: string }) => r.orderId);
      billableOrders = await db.select().from(schema.orders).where(inArray(schema.orders.id, orderIds));
    } else {
      const { periodStart, periodEnd } = billingPeriodJst(invoice.year, invoice.month);
      const orders = await db
        .select()
        .from(schema.orders)
        .where(
          and(
            eq(schema.orders.memberId, invoice.memberId),
            gte(schema.orders.createdAt, periodStart),
            lt(schema.orders.createdAt, periodEnd)
          )
        );
      billableOrders = orders.filter((o: typeof orders[0]) =>
        ["confirmed", "shipped", "delivered"].includes(o.status)
      );
    }

    const ordersWithItems = await Promise.all(
      billableOrders.map(async (order: typeof billableOrders[0]) => {
        const items = await db
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.orderId, order.id));
        return { ...order, items };
      })
    );

    return NextResponse.json({
      ...invoice,
      paymentMismatch: snapshotRows.length === billableOrders.length
        ? hasPaymentMismatch(invoice.paymentStatus, billableOrders)
        : null,
      member: member ?? null,
      orders: ordersWithItems,
    });
  } catch (e) {
    console.error("invoice GET error:", e);
    return NextResponse.json({ error: "取得に失敗しました" }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const authErr = requireEditor(session);
  if (authErr) return authErr;

  const body = await req.json().catch(() => null);
  const parsed = z
    .object({
      expectedPaymentStatus: z.enum(["unpaid", "paid", "overdue"]).optional(),
      paymentStatus: z.enum(["unpaid", "paid", "overdue"]).optional(),
      note: z.string().max(500).optional(),
      expectedNote: z.string().nullable().optional(),
    })
    .strict()
    .refine(data => data.paymentStatus !== undefined || data.note !== undefined)
    .refine(data => (data.paymentStatus !== undefined) === (data.expectedPaymentStatus !== undefined))
    .refine(data => (data.note !== undefined) === (data.expectedNote !== undefined))
    .safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "入力内容を確認してください" }, { status: 400 });
  }

  try {
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.paymentStatus) updates.paymentStatus = parsed.data.paymentStatus;
    if (parsed.data.note !== undefined) updates.note = parsed.data.note;

    const [invoice] = await db
      .select({ id: schema.monthlyInvoices.id, memberId: schema.monthlyInvoices.memberId, invoiceNo: schema.monthlyInvoices.invoiceNo, paymentStatus: schema.monthlyInvoices.paymentStatus, total: schema.monthlyInvoices.total })
      .from(schema.monthlyInvoices)
      .where(eq(schema.monthlyInvoices.id, (await params).id));

    if (!invoice) return NextResponse.json({ error: "請求書が見つかりません" }, { status: 404 });

    const [updated] = await db
      .update(schema.monthlyInvoices)
      .set(updates as Partial<typeof schema.monthlyInvoices.$inferInsert>)
      .where(and(
        eq(schema.monthlyInvoices.id, invoice.id),
        parsed.data.expectedPaymentStatus ? eq(schema.monthlyInvoices.paymentStatus, parsed.data.expectedPaymentStatus) : undefined,
        parsed.data.expectedNote === undefined ? undefined : parsed.data.expectedNote === null
          ? isNull(schema.monthlyInvoices.note) : eq(schema.monthlyInvoices.note, parsed.data.expectedNote)
      ))
      .returning({ id: schema.monthlyInvoices.id });
    if (!updated) {
      return NextResponse.json({ error: "請求書が変更されました。再読み込みしてください。" }, { status: 409 });
    }

    if (invoice.paymentStatus !== "overdue" && parsed.data.paymentStatus === "overdue") {
      const overdueAlertsEnabled = await isFeatureEnabled(FEATURE_FLAGS.PAYMENT_OVERDUE_ALERTS).catch(() => false);
      if (overdueAlertsEnabled) {
        await db.insert(schema.notifications).values({
          memberId: invoice.memberId,
          type: NOTIFICATION_TYPES.PAYMENT_OVERDUE,
          message: `請求書のお支払い期限が過ぎています（${invoice.invoiceNo}）`,
        }).catch(() => {});

        const [member] = await db
          .select({ email: schema.members.email, companyName: schema.members.companyName })
          .from(schema.members)
          .where(eq(schema.members.id, invoice.memberId));
        if (member) {
          await sendPaymentOverdueAlert({
            to: member.email,
            companyName: member.companyName,
            invoiceNo: invoice.invoiceNo,
            total: invoice.total,
          }).catch((e) => console.error("sendPaymentOverdueAlert failed:", e));
        }
      }
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("invoice PATCH error:", e);
    return NextResponse.json({ error: "更新に失敗しました" }, { status: 500 });
  }
}
