import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { orders, auditLogs, shippingAddresses as addresses } from "@/lib/db/schema";
import { withMemberLock } from "@/lib/orders/serialize";
import { shippingHistory } from "@/lib/orders/shipping-state";
import { carriers, issues, labels } from "@/lib/orders/shipping";
import { pushTextMessage } from "@/lib/line/client";

type Context = {params: Promise<{id:string}>};
const input = z.object({
  version:z.number().int().nonnegative(),
  action:z.enum(["carrier","hold","release","request","approve","reject","incident","resolve"]),
  note:z.string().trim().max(300).optional(),
  address:z.string().min(1).optional(), carrier:z.enum(carriers).optional(), issue:z.enum(issues).optional(),
});
const fail = (error:string,status=409) => NextResponse.json({error},{status});
const stale = () => fail("状態が変わりました。最新情報を再取得してください。");

async function handle(req:NextRequest, ctx:Context, write:boolean) {
  const user = (await auth())?.user;
  if (!user) return fail("ログインしてください",401);
  const admin = user.role === "admin";
  if (!admin && user.role !== "member") return fail("権限がありません",403);
  const {id} = await ctx.params;
  const [order] = await db.select().from(orders).where(eq(orders.id,id));
  if (!order || (!admin && user.id !== order.memberId)) return fail("注文が見つかりません",404);
  if (!write) {
    const {current,events} = await shippingHistory(db,id);
    const [requested] = admin && current.requested ? await db.select().from(addresses)
      .where(and(eq(addresses.id,current.requested),eq(addresses.memberId,order.memberId))) : [];
    return NextResponse.json({current, requested, events:admin ? events : undefined},
      {headers:{"Cache-Control":"private, no-store"}});
  }
  const parsed = input.safeParse(await req.json().catch(()=>null));
  if (!parsed.success) return fail("入力内容を確認してください",400);
  const {action,version,carrier,issue,address,note} = parsed.data;
  if (admin ? (!["editor","superadmin"].includes((user as {adminRole?:string}).adminRole ?? "") || action==="request") : action!=="request")
    return fail("権限がありません",403);
  if (!["request","carrier"].includes(action) && !note) return fail("理由・対応内容を入力してください",400);
  const eventId = crypto.randomUUID();
  const response = await withMemberLock(order.memberId, async tx=>{
    const [fresh] = await tx.select().from(orders).where(eq(orders.id,id));
    const {current} = await shippingHistory(tx,id);
    if (!fresh || current.version!==version) return stale();
    const next = {...current, version:version+1};
    const before = ["pending","confirmed"].includes(fresh.status);
    if (!before && !["shipped","delivered"].includes(fresh.status)) return stale();
    switch(action) {
      case "carrier":
        if (!carrier) return fail("配送会社を選択してください",400);
        next.carrier=carrier;
        break;
      case "hold": case "release":
        if (!before || current.hold === (action==="hold")) return stale();
        next.hold=action==="hold";
        break;
      case "request": case "approve": {
        const target = action==="request" ? address : current.requested;
        if (!before || !target || (action==="request" && current.requested) || target===fresh.shippingAddressId) return stale();
        const [valid] = await tx.select({id:addresses.id}).from(addresses)
          .where(and(eq(addresses.id,target),eq(addresses.memberId,fresh.memberId),isNull(addresses.deletedAt)));
        if (!valid) return fail("有効な配送先を選択してください",400);
        if (action==="request") next.requested=target;
        else {
          await tx.update(orders).set({shippingAddressId:target,trackingNumber:null,updatedAt:new Date()}).where(eq(orders.id,id));
          delete next.requested;
        }
        break;
      }
      case "reject":
        if (!before || !current.requested) return stale();
        delete next.requested;
        break;
      case "incident":
        if (!issue || current.issue) return stale();
        next.issue=issue;
        break;
      case "resolve":
        if (!current.issue) return stale();
        delete next.issue;
        break;
    }
    await tx.insert(auditLogs).values({id:eventId, actorId:user.id,actorRole:admin?"admin":"member",
      action:"shipping_event",targetType:"order",targetId:id,beforeValue:JSON.stringify(current),
      afterValue:JSON.stringify({state:next,action,note:admin?note:undefined,date:new Date().toISOString()})});
    return NextResponse.json({ok:true});
  });
  if (response.ok && (action==="incident" || action==="request")) {
    let notice = "disabled";
    if (process.env.APP_ENV==="staging" && process.env.LINE_SHIPPING_ALERTS_ENABLED==="true" &&
      process.env.LINE_SHIPPING_STAGING_TOKEN && process.env.LINE_SHIPPING_STAGING_GROUP) {
      try {
        const result = await pushTextMessage({retryKey:eventId,text:"【Cami 検証】"+labels[action]+" "+(issue??"")+" 注文 "+order.orderNo+" 本部で要確認"},
          {channelAccessToken:process.env.LINE_SHIPPING_STAGING_TOKEN,groupId:process.env.LINE_SHIPPING_STAGING_GROUP});
        notice=result.status;
      } catch { notice="failed"; }
    }
    return NextResponse.json({ok:true,notice});
  }
  return response;
}
async function safe(req:NextRequest,ctx:Context,write:boolean) {
  try { return await handle(req,ctx,write); }
  catch { return fail("処理結果を確認できません。再取得してください。",500); }
}
export const GET=(req:NextRequest,ctx:Context)=>safe(req,ctx,false);
export const POST=(req:NextRequest,ctx:Context)=>safe(req,ctx,true);
