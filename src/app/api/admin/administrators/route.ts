import { withMemberLock } from "@/lib/orders/serialize";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { requireSuperAdmin } from "@/lib/admin-auth";

const createSchema = z.object({
  name: z.string().min(1, "名前は必須です"),
  email: z.string().email("有効なメールアドレスを入力してください"),
  password: z.string().min(8, "パスワードは8文字以上にしてください"),
  role: z.enum(["superadmin", "editor", "viewer"]),
});

const updateSchema = z.object({
  id: z.string(),
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  password: z.string().min(8).optional(),
  role: z.enum(["superadmin", "editor", "viewer"]).optional(),
  isActive: z.boolean().optional(),
});

export async function GET() {
  const session = await auth();
  const denied = requireSuperAdmin(session);
  if (denied) return denied;

  try {
    const admins = await db
      .select({
        id: schema.admins.id,
        name: schema.admins.name,
        email: schema.admins.email,
        role: schema.admins.role,
        isActive: schema.admins.isActive,
        createdAt: schema.admins.createdAt,
        updatedAt: schema.admins.updatedAt,
      })
      .from(schema.admins)
      .orderBy(schema.admins.createdAt);

    return NextResponse.json(admins);
  } catch (e) {
    console.error("administrators GET error:", e instanceof Error ? e.name : "unknown");
    return NextResponse.json({ error: "管理者一覧の取得に失敗しました" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  const authErr = requireSuperAdmin(session);
  if (authErr) return authErr;

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = Object.values(parsed.error.flatten().fieldErrors)[0]?.[0];
    return NextResponse.json({ error: first ?? "入力内容を確認してください" }, { status: 400 });
  }

  const { name, email, password, role } = parsed.data;

  try {
    const existing = await db
      .select({ id: schema.admins.id })
      .from(schema.admins)
      .where(eq(schema.admins.email, email));

    if (existing.length > 0) {
      return NextResponse.json({ error: "このメールアドレスはすでに使用されています" }, { status: 409 });
    }

    const hashed = await bcrypt.hash(password, 12);
    return await withMemberLock("admin-management", async tx => {
      const [admin] = await tx
        .insert(schema.admins)
        .values({ name, email, password: hashed, role, isActive: true })
        .returning({ id: schema.admins.id, name: schema.admins.name, email: schema.admins.email, role: schema.admins.role });

      await tx.insert(schema.auditLogs).values({
        actorId: session!.user.id,
        actorRole: "admin",
        action: "create_admin",
        targetType: "admin",
        targetId: admin.id,
        afterValue: JSON.stringify({ name, email, role }),
      });

      return NextResponse.json(admin, { status: 201 });
    });
  } catch (e) {
    console.error("administrators POST error:", e instanceof Error ? e.name : "unknown");
    return NextResponse.json({ error: "管理者の作成に失敗しました" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const session = await auth();
  const authErr = requireSuperAdmin(session);
  if (authErr) return authErr;

  const parsed = updateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "入力内容を確認してください" }, { status: 400 });
  }

  const { id, password, ...rest } = parsed.data;

  if (id === session!.user.id && rest.isActive === false) {
    return NextResponse.json({ error: "自分自身を無効化することはできません" }, { status: 400 });
  }
  if (id === session!.user.id && rest.role && rest.role !== "superadmin") {
    return NextResponse.json({ error: "自分自身のロールを変更することはできません" }, { status: 400 });
  }

  try {
    return await withMemberLock("admin-management", async tx => {
      const [before] = await tx
        .select({ name: schema.admins.name, email: schema.admins.email, role: schema.admins.role, isActive: schema.admins.isActive })
        .from(schema.admins)
        .where(eq(schema.admins.id, id));

      if (!before) return NextResponse.json({error:"対象が存在しません"},{status:404});
      const updates: Record<string, unknown> = { ...rest, updatedAt: new Date() };
      if (password) {
        updates.password = await bcrypt.hash(password, 12);
      }

      const changed = await tx.update(schema.admins).set(updates).where(eq(schema.admins.id, id)).returning({id:schema.admins.id});
      if (changed.length !== 1) throw new Error("ADMIN_CONFLICT");

      // パスワードは平文はもちろんハッシュ値も監査ログへ残さない
      await tx.insert(schema.auditLogs).values({
        actorId: session!.user.id,
        actorRole: "admin",
        action: password ? "update_admin_password" : "update_admin",
        targetType: "admin",
        targetId: id,
        beforeValue: before ? JSON.stringify(before) : null,
        afterValue: JSON.stringify(rest),
      });

      return NextResponse.json({ ok: true });
    });
  } catch (e) {
    console.error("administrators PUT error:", e instanceof Error ? e.name : "unknown");
    return NextResponse.json({ error: "管理者の更新に失敗しました" }, { status: 500 });
  }
}
