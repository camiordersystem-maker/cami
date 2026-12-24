import {snapshotsEnabled,rows as snapshots} from "@/lib/orders/staging-ops";
import {sql} from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, gt, gte, inArray, lt, lte, ne, sum } from "drizzle-orm";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { orders, members, monthlyInvoices, auditLogs, products, inventory } from "@/lib/db/schema";
import { OrderPause } from "@/components/OrderPause";
import { ordersPaused } from "@/lib/order-maintenance";
import { INVENTORY_WARNING_THRESHOLD } from "@/lib/constants";
import { formatCurrency } from "@/lib/utils";
import { stopped } from "@/lib/orders/shipping";
import { decodeShippingHistory } from "@/lib/orders/shipping-state";

type Item={id:string; label:string};
async function shippingIncidents() {
  const incidents: Item[] = [];
  const filter = and(eq(auditLogs.action,"shipping_event"),eq(auditLogs.targetType,"order"));
  const size = 100;
  let cursor: string | undefined;
  // Page by order so a version chain never straddles batches.
  for (;;) {
    const ids = db.select({id:orders.id}).from(orders).innerJoin(auditLogs,eq(orders.id,auditLogs.targetId))
      .where(and(filter,ne(orders.status,"cancelled"),cursor === undefined ? undefined : gt(orders.id,cursor)))
      .groupBy(orders.id).orderBy(orders.id).limit(size);
    const rows = snapshotsEnabled()?await snapshots<{id:string;label:string;value:unknown}>(db,sql`
      with batch as (select o.id,o.order_no from orders o where o.status<>'cancelled' and o.id>${cursor??""}
        and exists(select 1 from shipping_snapshots s where s.order_id=o.id) order by o.id limit 100)
      select b.id,b.order_no as label,s.payload as value from batch b join shipping_snapshots s on s.order_id=b.id order by b.id`)
      : await db.select({id:orders.id,label:orders.orderNo,value:auditLogs.afterValue})
      .from(auditLogs).innerJoin(orders,eq(orders.id,auditLogs.targetId))
      .where(and(filter,inArray(orders.id,ids))).orderBy(orders.id);
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = groups.get(row.id);
      if (group) group.push(row);
      else groups.set(row.id,[row]);
    }
    for (const [id,history] of groups) {
      cursor = id;
      const {label} = history[0];
      try {
        const {current:s} = decodeShippingHistory(history);
        if (stopped(s)) incidents.push({id,label:label+" "+[s.issue,s.requested&&"住所変更",s.hold&&"保留"].filter(Boolean).join("・")});
      } catch (error) {
        if (!(error instanceof Error && error.message === "INVALID_SHIPPING_HISTORY")) throw error;
        incidents.push({id,label:label+" 配送履歴異常・要確認"});
      }
    }
    if (groups.size < size) return incidents;
  }
}
function Queue({title,href,rows}:{title:string;href:string;rows:Item[]}) {
  return <section className="min-w-0 border-t py-4">
    <h2 className="font-semibold">{title}（{rows.length}）</h2>
    {rows.length>4 && <p className="text-sm text-slate-600">一覧をスクロールすると続きが表示されます。</p>}
    <ul className="max-h-64 overflow-auto">{rows.map(r=><li key={r.id}>
      <Link href={href.replace(":id",encodeURIComponent(r.id))} className="block break-words py-3 text-sm text-blue-700 underline">{r.label}</Link>
    </li>)}</ul>
  </section>;
}
export default async function Operations({searchParams}:{searchParams:Promise<{month?:string}>}) {
  const session=await auth();
  if(session?.user.role!=="admin") redirect("/login");
  const selected=(await searchParams).month;
  const month=selected && /^20\d{2}-(0[1-9]|1[0-2])$/.test(selected)?selected:new Date(new Date().getTime()+32400000).toISOString().slice(0,7);
  const start=new Date(month+"-01T00:00:00+09:00");
  const [year,m]=month.split("-").map(Number);
  const end=new Date(Date.UTC(year,m,1,-9));
  const [pending,shipping,bills,stock,sales,incidents,paused]=await Promise.all([
    db.select({id:members.id,label:members.companyName}).from(members).where(eq(members.status,"pending")),
    db.select({id:orders.id,label:orders.orderNo}).from(orders).where(inArray(orders.status,["pending","confirmed"])).orderBy(orders.createdAt),
    db.select({id:monthlyInvoices.id,label:monthlyInvoices.invoiceNo}).from(monthlyInvoices).where(ne(monthlyInvoices.paymentStatus,"paid")),
    db.select({id:products.id,label:products.name}).from(inventory).innerJoin(products,eq(products.id,inventory.productId))
      .where(and(eq(products.isActive,true),lte(inventory.availableBoxes,INVENTORY_WARNING_THRESHOLD))),
    db.select({id:members.id,name:members.companyName,total:sum(orders.total)}).from(orders).innerJoin(members,eq(orders.memberId,members.id))
      .where(and(eq(orders.status,"delivered"),gte(orders.deliveredAt,start),lt(orders.deliveredAt,end))).groupBy(members.id,members.companyName).orderBy(desc(sum(orders.total))),
    shippingIncidents(),
    ordersPaused()
  ]);
  return <main className="space-y-5">
    <h1 className="text-2xl font-bold">本部業務管理</h1>
    <div className="flex flex-wrap gap-x-5 text-blue-700 underline">
      <Link className="py-3" href="/admin/members/new">代理店を登録</Link>
      <Link className="py-3" href="/admin/members">審査・停止・取引条件</Link>
      <Link className="py-3" href="/admin/help">操作マニュアル</Link>
    </div>
    <p className="text-sm">面談結果と掛け率を確認してから承認してください。初期募集は10社までです。</p>
    <div className="grid gap-x-6 sm:grid-cols-2">
      <Queue title="配送対応待ち" href="/admin/orders/:id" rows={incidents}/>
      <Queue title="審査待ち" href="/admin/members/:id" rows={pending}/>
      <Queue title="未発送" href="/admin/orders/:id" rows={shipping}/>
      <Queue title="未入金の請求書" href="/admin/invoices" rows={bills}/>
      <Queue title={"在庫残り"+INVENTORY_WARNING_THRESHOLD+"箱以下"} href="/admin/inventory" rows={stock}/>
    </div>
    <section className="border-t pt-4"><h2 className="font-semibold">代理店別売上（配達完了月・日本時間）</h2>
      <form className="my-3 flex flex-wrap gap-2"><input aria-label="売上対象月" type="month" name="month" defaultValue={month} className="min-h-11 rounded border px-2"/><button className="min-h-11 rounded bg-blue-700 px-4 text-white">集計</button></form>
      {!sales.length && <p>この月の配達完了はありません。</p>}
      {sales.map((row:{id:string;name:string;total:string|null})=><div key={row.id} className="flex justify-between gap-3 border-b py-2"><span className="break-all">{row.name}</span><strong>{formatCurrency(Number(row.total))}</strong></div>)}
    </section>
    {process.env.APP_ENV==="staging" && <section className="space-y-2 border-t pt-4"><h2>検証環境：新規受注{paused?"停止中":"受付中"}</h2>
      {(session.user as {adminRole?:string}).adminRole==="superadmin" && <OrderPause paused={paused}/>}</section>}
  </main>;
}
