import { withMemberLock } from "@/lib/orders/serialize";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { z } from "zod";

const addressSchema = z.object({
  replaceId: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(200),
  recipientName: z.string().trim().min(1).max(200),
  postalCode: z.string().trim().regex(/^\d{3}-?\d{4}$/),
  prefecture: z.string().trim().min(1).max(200),
  address1: z.string().trim().min(1).max(200),
  address2: z.string().nullable().optional(),
  phone: z.string().trim().min(1).max(200),
  isDefault: z.boolean().optional().default(false),
});

export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const data = await db
    .select()
    .from(schema.shippingAddresses)
    .where(and(eq(schema.shippingAddresses.memberId, session.user.id), isNull(schema.shippingAddresses.deletedAt)));

  return NextResponse.json(data);
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (session.user.role !== "member") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = addressSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "入力内容を確認してください" }, { status: 400 });
  }

  try {
    const { replaceId, ...values } = parsed.data;
    return await withMemberLock(session.user.id, async (tx) => {
      // Keep the original row for existing orders and delivery notes.
      if (replaceId) {
        const retired = await tx.update(schema.shippingAddresses)
          .set({ deletedAt: new Date(), isDefault: false })
          .where(and(eq(schema.shippingAddresses.id, replaceId),
            eq(schema.shippingAddresses.memberId, session.user.id), isNull(schema.shippingAddresses.deletedAt)))
          .returning({ id: schema.shippingAddresses.id });
        if (!retired.length) return NextResponse.json({ error: "配送先が変更されました。一覧を再取得してください。" }, { status: 409 });
      }
      // If setting as default, clear others
      if (values.isDefault) {
        await tx
          .update(schema.shippingAddresses)
          .set({ isDefault: false })
          .where(eq(schema.shippingAddresses.memberId, session.user.id));
      }

      const [address] = await tx
        .insert(schema.shippingAddresses)
        .values({ ...values, memberId: session.user.id })
        .returning();

      return NextResponse.json(address, { status: 201 });
    });
  } catch (e) {
    console.error("Address save error:", e);
    return NextResponse.json({ error: "配送先の保存に失敗しました" }, { status: 500 });
  }
}
