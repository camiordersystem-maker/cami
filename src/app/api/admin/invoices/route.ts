import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq, desc, and, gte, lt, inArray } from "drizzle-orm";
import { invoiceTotals, isBillable } from "./billing";
import { requireEditor } from "@/lib/admin-auth";
import { generateInvoiceNo, lastDayOfMonth } from "@/lib/utils";
import { withMemberLock } from "@/lib/orders/serialize";

export async function GET() {
  const session = await auth();
  if (!session || (session.user as { role: string }).role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const invoices = await db
      .select({
        id: schema.monthlyInvoices.id,
        invoiceNo: schema.monthlyInvoices.invoiceNo,
        year: schema.monthlyInvoices.year,
        month: schema.monthlyInvoices.month,
        subtotal: schema.monthlyInvoices.subtotal,
        taxAmount: schema.monthlyInvoices.taxAmount,
        total: schema.monthlyInvoices.total,
        paymentStatus: schema.monthlyInvoices.paymentStatus,
        paymentDueDate: schema.monthlyInvoices.paymentDueDate,
        issuedAt: schema.monthlyInvoices.issuedAt,
        companyName: schema.members.companyName,
        memberId: schema.monthlyInvoices.memberId,
      })
      .from(schema.monthlyInvoices)
      .leftJoin(schema.members, eq(schema.monthlyInvoices.memberId, schema.members.id))
      .orderBy(desc(schema.monthlyInvoices.issuedAt));

    return NextResponse.json(invoices);
  } catch (e) {
    console.error("invoices GET error:", e);
    return NextResponse.json({ error: "取得に失敗しました" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  const authErr = requireEditor(session);
  if (authErr) return authErr;

  const body = await req.json().catch(() => null) as { memberId: string; year: number; month: number; note?: string } | null;
  if (!body?.memberId || !Number.isInteger(body.year) || body.year < 2000 || body.year > 9999 || !Number.isInteger(body.month) || body.month < 1 || body.month > 12) {
    return NextResponse.json({ error: "memberId・year・month は必須です" }, { status: 400 });
  }

  const { memberId, year, month, note } = body;

  try {
    return await withMemberLock(memberId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(schema.monthlyInvoices)
        .where(
          and(
            eq(schema.monthlyInvoices.memberId, memberId),
            eq(schema.monthlyInvoices.year, year),
            eq(schema.monthlyInvoices.month, month)
          )
        );

      if (existing) {
        return NextResponse.json({ error: "この月の請求書はすでに発行済みです" }, { status: 409 });
      }

      const periodStart = new Date(Date.UTC(year, month - 1, 1, -9));
      const periodEnd = new Date(Date.UTC(year, month, 1, -9));

      const orders = await tx
        .select()
        .from(schema.orders)
        .where(
          and(
            eq(schema.orders.memberId, memberId),
            gte(schema.orders.createdAt, periodStart),
            lt(schema.orders.createdAt, periodEnd)
          )
        );

      if (orders.some((o: typeof orders[0]) => ["pending", "cancel_requested"].includes(o.status))) {
        return NextResponse.json({ error: "未確認またはキャンセル申込中の注文を処理してから発行してください。" }, { status: 409 });
      }
      const billableOrders = orders.filter(isBillable);

      if (billableOrders.length === 0) {
        return NextResponse.json({ error: "この月に請求対象の注文がありません" }, { status: 400 });
      }

      const [billed] = await tx.select({ id: schema.invoiceOrders.invoiceId })
        .from(schema.invoiceOrders)
        .where(inArray(schema.invoiceOrders.orderId, billableOrders.map((o: typeof orders[0]) => o.id)))
        .limit(1);
      if (billed) {
        return NextResponse.json({ error: "別の請求書に含まれる注文があります。請求履歴を確認してください。" }, { status: 409 });
      }

      const totals = invoiceTotals(billableOrders);
      if (!totals) {
        return NextResponse.json({ error: "注文金額の不整合または請求額の上限超過です。注文内訳を確認してください。" }, { status: 422 });
      }
      const { subtotal, taxAmount, total } = totals;

      const paymentDueDate = lastDayOfMonth(
        month === 12 ? year + 1 : year,
        month === 12 ? 1 : month + 1
      );

      // invoiceNo has a unique constraint; retry generation if the random
      // suffix collides with an existing invoice in the same month.
      let invoiceNo = generateInvoiceNo(year, month);
      for (let attempt = 0; attempt < 5; attempt++) {
        const [dup] = await tx
          .select({ id: schema.monthlyInvoices.id })
          .from(schema.monthlyInvoices)
          .where(eq(schema.monthlyInvoices.invoiceNo, invoiceNo))
          .limit(1);
        if (!dup) break;
        invoiceNo = generateInvoiceNo(year, month);
      }

      const [created] = await tx
        .insert(schema.monthlyInvoices)
        .values({
          invoiceNo,
          memberId,
          year,
          month,
          subtotal,
          taxAmount,
          total,
          paymentStatus: "unpaid",
          paymentDueDate,
          note: note ?? null,
        })
        .returning();

      // 発行時点の対象注文を固定する。orders.status は発行後も変わり得るため、
      // これがないと詳細画面の内訳一覧と保存済み合計金額が食い違うバグになる。
      await tx.insert(schema.invoiceOrders).values(
        billableOrders.map((o: typeof billableOrders[0]) => ({ invoiceId: created.id, orderId: o.id }))
      );

      return NextResponse.json(created, { status: 201 });
    });
  } catch (e) {
    console.error("invoice POST error:", e);
    return NextResponse.json({ error: "請求書の作成に失敗しました" }, { status: 500 });
  }
}
