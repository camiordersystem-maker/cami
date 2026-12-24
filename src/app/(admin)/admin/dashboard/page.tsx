import { auth } from "@/auth";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eq, count, sum, desc, gte, and, lte, lt, ne } from "drizzle-orm";
import { redirect } from "next/navigation";
import Link from "next/link";
import { formatCurrency, formatDate, ORDER_STATUS_LABEL, ORDER_STATUS_COLOR, MEMBER_STATUS_COLOR, MEMBER_STATUS_LABEL, PAYMENT_STATUS_LABEL, PAYMENT_STATUS_COLOR } from "@/lib/utils";
import { INVENTORY_WARNING_THRESHOLD, FEATURE_FLAGS } from "@/lib/constants";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const metadata = { title: "管理ダッシュボード" };

function jstMonth(date: Date) {
  return new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 7);
}

export default async function AdminDashboardPage() {
  const session = await auth();
  if (!session) redirect("/login");

  const [totalOrders] = await db.select({ value: count() }).from(schema.orders);
  const [pendingOrders] = await db
    .select({ value: count() })
    .from(schema.orders)
    .where(eq(schema.orders.status, "pending"));
  const [pendingMembers] = await db
    .select({ value: count() })
    .from(schema.members)
    .where(eq(schema.members.status, "pending"));
  const [totalRevenue] = await db
    .select({ value: sum(schema.orders.total) })
    .from(schema.orders)
    .where(eq(schema.orders.status, "delivered"));

  const [unpaidInvoices] = await db
    .select({ value: sum(schema.monthlyInvoices.total) })
    .from(schema.monthlyInvoices)
    .where(eq(schema.monthlyInvoices.paymentStatus, "unpaid"))
    .catch(() => [null]);

  const paymentOverdueAlertsEnabled = await isFeatureEnabled(FEATURE_FLAGS.PAYMENT_OVERDUE_ALERTS).catch(() => null);
  const overdueInvoices = paymentOverdueAlertsEnabled
    ? await db
        .select({
          id: schema.monthlyInvoices.id,
          invoiceNo: schema.monthlyInvoices.invoiceNo,
          total: schema.monthlyInvoices.total,
          paymentDueDate: schema.monthlyInvoices.paymentDueDate,
          companyName: schema.members.companyName,
        })
        .from(schema.monthlyInvoices)
        .leftJoin(schema.members, eq(schema.monthlyInvoices.memberId, schema.members.id))
        .where(
          and(
            ne(schema.monthlyInvoices.paymentStatus, "paid"),
            lt(schema.monthlyInvoices.paymentDueDate, new Date())
          )
        )
        .catch(() => null)
    : [];

  // Monthly sales for last 6 months
  const [year, month] = jstMonth(new Date()).split("-").map(Number);
  const monthStart = (offset: number) => new Date(Date.UTC(year, month - 1 + offset, 1, -9));
  const monthlySalesRaw = await db
    .select({
      total: schema.orders.total,
      deliveredAt: schema.orders.deliveredAt,
    })
    .from(schema.orders)
    .innerJoin(schema.members, eq(schema.orders.memberId, schema.members.id))
    .where(
      and(
        gte(schema.orders.deliveredAt, monthStart(-5)),
        lt(schema.orders.deliveredAt, monthStart(1)),
        eq(schema.orders.status, "delivered")
      )
    );

  const monthlyMap: Record<string, number> = {};
  for (let i = 5; i >= 0; i--) {
    monthlyMap[jstMonth(monthStart(-i))] = 0;
  }
  for (const row of monthlySalesRaw) {
    if (!row.deliveredAt) continue;
    const key = jstMonth(row.deliveredAt);
    if (key in monthlyMap) monthlyMap[key] += row.total;
  }

  const recentOrders = await db
    .select({
      id: schema.orders.id,
      orderNo: schema.orders.orderNo,
      status: schema.orders.status,
      total: schema.orders.total,
      paymentStatus: schema.orders.paymentStatus,
      createdAt: schema.orders.createdAt,
      companyName: schema.members.companyName,
    })
    .from(schema.orders)
    .leftJoin(schema.members, eq(schema.orders.memberId, schema.members.id))
    .orderBy(desc(schema.orders.createdAt))
    .limit(8)
    .catch(() => null);

  const recentMembers = await db
    .select()
    .from(schema.members)
    .orderBy(desc(schema.members.createdAt))
    .limit(5);

  const inventoryWarnings = await db
    .select({
      productId: schema.inventory.productId,
      availableBoxes: schema.inventory.availableBoxes,
      productName: schema.products.name,
    })
    .from(schema.inventory)
    .leftJoin(schema.products, eq(schema.inventory.productId, schema.products.id))
    .where(lte(schema.inventory.availableBoxes, INVENTORY_WARNING_THRESHOLD))
    .catch(() => null);

  const maxMonthly = Math.max(...Object.values(monthlyMap), 1);

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-slate-900">ダッシュボード</h1>
        <Link href="/admin/operations" className="inline-flex min-h-11 items-center text-blue-700 underline">本部業務管理・対応待ち一覧</Link>
        <p className="text-slate-500 text-sm mt-1">Cami 本部管理システム</p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {[
          { label: "総注文数", value: `${totalOrders?.value ?? 0} 件`, sub: "全期間", color: "blue" },
          { label: "確認待ち注文", value: `${pendingOrders?.value ?? 0} 件`, sub: "要対応", color: "amber", href: "/admin/orders" },
          { label: "審査待ち会員", value: `${pendingMembers?.value ?? 0} 件`, sub: "要審査", color: "amber", href: "/admin/members" },
          { label: "累計売上（配達完了）", value: formatCurrency(Number(totalRevenue?.value ?? 0)), sub: "配達完了分", color: "green" },
        ].map((stat) => (
          <div key={stat.label} className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-xs font-medium text-slate-500 mb-1">{stat.label}</div>
            <div className={`text-xl font-bold ${stat.color === "amber" ? "text-amber-600" : stat.color === "green" ? "text-green-600" : "text-slate-900"}`}>
              {stat.value}
            </div>
            {stat.href ? (
              <Link href={stat.href} className="text-xs text-blue-600 hover:underline mt-1 inline-flex min-h-11 items-center">
                {stat.sub} →
              </Link>
            ) : (
              <div className="text-xs text-slate-400 mt-1">{stat.sub}</div>
            )}
          </div>
        ))}
      </div>

      {/* Unpaid invoices alert */}
      {!unpaidInvoices ? (
        <p role="alert" className="mb-6 text-sm text-amber-800">未収合計を取得できませんでした。</p>
      ) : Number(unpaidInvoices.value ?? 0) > 0 && (
        <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl px-5 py-4 flex items-center justify-between">
          <div>
            <div className="font-semibold text-amber-800 text-sm">未払い請求書があります</div>
            <div className="text-amber-700 text-sm mt-0.5">
              未収合計：<span className="font-bold">{formatCurrency(Number(unpaidInvoices?.value ?? 0))}</span>
            </div>
          </div>
          <Link href="/admin/invoices" className="inline-flex min-h-11 items-center text-sm text-amber-700 border border-amber-300 bg-white hover:bg-amber-50 px-4 py-2 rounded-lg transition-colors">
            請求書管理 →
          </Link>
        </div>
      )}

      {/* Payment overdue alert (feature flag: payment_overdue_alerts) */}
      {paymentOverdueAlertsEnabled === null || overdueInvoices === null ? (
        <p role="alert" className="mb-6 text-sm text-amber-800">支払期限超過の有無を確認できませんでした。</p>
      ) : overdueInvoices.length > 0 && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="font-semibold text-red-800 text-sm">⏰ 支払期限超過（{overdueInvoices.length}件）</div>
            <Link href="/admin/invoices" className="inline-flex min-h-11 items-center text-sm text-red-700 border border-red-300 bg-white hover:bg-red-50 px-3 py-1.5 rounded-lg transition-colors">
              請求書管理 →
            </Link>
          </div>
          <div className="divide-y divide-red-100">
            {overdueInvoices.map((inv: (typeof overdueInvoices)[number]) => (
              <Link
                key={inv.id}
                href={`/admin/invoices/${inv.id}`}
                className="py-2 flex items-center justify-between text-sm hover:bg-red-100/40 -mx-2 px-2 rounded transition-colors"
              >
                <span className="text-red-800 font-medium">{inv.companyName ?? "—"}（{inv.invoiceNo}）</span>
                <span className="text-red-600 font-bold">
                  期限 {inv.paymentDueDate ? formatDate(inv.paymentDueDate) : "—"} ／ {formatCurrency(inv.total)}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Inventory Warnings */}
      {inventoryWarnings === null ? (
        <p role="alert" className="mb-6 bg-amber-50 border border-amber-200 rounded-xl px-5 py-3 text-sm text-amber-900">
          在庫警告：不明（取得失敗）。時間をおいて再読み込みしてください。
        </p>
      ) : inventoryWarnings.length > 0 ? (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="font-semibold text-red-800 text-sm">⚠️ 在庫警告（{inventoryWarnings.length}件）</div>
            <Link href="/admin/inventory" className="inline-flex min-h-11 items-center text-sm text-red-700 border border-red-300 bg-white hover:bg-red-50 px-3 py-1.5 rounded-lg transition-colors">
              在庫管理 →
            </Link>
          </div>
          <div className="divide-y divide-red-100">
            {inventoryWarnings.map((item: (typeof inventoryWarnings)[number]) => (
              <div key={item.productId} className="py-2 flex items-center justify-between text-sm">
                <span className="text-red-800 font-medium">{item.productName ?? item.productId}</span>
                <span className={`font-bold ${item.availableBoxes === 0 ? "text-red-600" : "text-amber-600"}`}>
                  残 {item.availableBoxes} 箱
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="mb-6 bg-green-50 border border-green-200 rounded-xl px-5 py-3">
          <span className="text-sm text-green-800">✅ 在庫に問題はありません（全商品 {INVENTORY_WARNING_THRESHOLD}箱超）</span>
        </div>
      )}

      {/* Monthly Sales Chart */}
      <div className="bg-white rounded-xl border border-slate-200 p-6 mb-8">
        <h2 className="font-semibold text-slate-900 mb-6">月次売上（当月を含む6か月・配達完了月基準／JST）</h2>
        <div className="flex items-end gap-3 h-48">
          {Object.entries(monthlyMap).map(([key, val]) => {
            const [y, m] = key.split("-");
            const heightPct = maxMonthly > 0 ? (val / maxMonthly) * 100 : 0;
            return (
              <div key={key} className="flex-1 flex flex-col items-center gap-1">
                <div className="text-xs font-medium text-slate-600 text-center">{formatCurrency(val)}</div>
                <div className="w-full flex items-end" style={{ height: "96px" }}>
                  <div
                    className="w-full bg-blue-500 rounded-t-md transition-all hover:bg-blue-600"
                    style={{ height: `${Math.max(4, heightPct)}%` }}
                  />
                </div>
                <div className="text-xs text-slate-500 font-medium">{m}月</div>
                <div className="text-xs text-slate-400">{y}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Orders */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">最近の注文</h2>
            <Link href="/admin/orders" className="inline-flex min-h-11 items-center text-sm text-blue-600 hover:underline">すべて見る →</Link>
          </div>
          {recentOrders === null ? (
            <p role="alert" className="py-12 text-center text-amber-800 text-sm">最近の注文を取得できませんでした。</p>
          ) : recentOrders.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm">注文がありません</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentOrders.map((order: (typeof recentOrders)[number]) => (
                <Link
                  key={order.id}
                  href={`/admin/orders/${order.id}`}
                  className="flex items-center justify-between px-6 py-3.5 hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-slate-900">{order.orderNo}</div>
                    <div className="text-xs text-slate-500 mt-0.5 truncate">
                      {order.companyName} · {formatDate(order.createdAt)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 ml-4 shrink-0">
                    <span className="font-medium text-sm text-slate-800">{formatCurrency(order.total)}</span>
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${ORDER_STATUS_COLOR[order.status]}`}>
                      {ORDER_STATUS_LABEL[order.status]}
                    </span>
                    <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${PAYMENT_STATUS_COLOR[order.paymentStatus] ?? "bg-gray-100 text-gray-600"}`}>
                      {PAYMENT_STATUS_LABEL[order.paymentStatus] ?? "—"}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Recent Members */}
        <div className="bg-white rounded-xl border border-slate-200">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">最近の登録申請</h2>
            <Link href="/admin/members" className="inline-flex min-h-11 items-center text-sm text-blue-600 hover:underline">すべて →</Link>
          </div>
          {recentMembers.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm">申請がありません</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentMembers.map((m: typeof recentMembers[0]) => (
                <Link
                  key={m.id}
                  href={`/admin/members/${m.id}`}
                  className="flex items-center justify-between px-6 py-3.5 hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-slate-900 truncate">{m.companyName}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{formatDate(m.createdAt)}</div>
                  </div>
                  <span className={`text-xs font-medium px-2 py-1 rounded-full shrink-0 ml-2 ${MEMBER_STATUS_COLOR[m.status]}`}>
                    {MEMBER_STATUS_LABEL[m.status]}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
