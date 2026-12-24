import {sql, type SQL} from "drizzle-orm";
import type {DB} from "@/lib/db";
import type {LineOrderNotificationInput} from "@/lib/line/types";
import {notifyNewOrder} from "@/lib/line/order-notification";

export function snapshotsEnabled(){
  return process.env.APP_ENV==="staging" && process.env.CAMI_STAGING_OPS==="true";
}
export function queueEnabled(){
  return snapshotsEnabled() && process.env.LINE_ORDER_NOTIFICATIONS_ENABLED==="true" && process.env.CAMI_WRITE_FREEZE!=="true";
}
export async function rows<T>(db: DB, statement:SQL){
  const pg=db as unknown as {execute:(q:SQL)=>Promise<{rows:T[]}>};
  return (await pg.execute(statement)).rows;
}
export async function enqueue(db:DB, input:LineOrderNotificationInput){
  await rows(db,sql`insert into line_pending(order_id,payload) values (${input.orderId},${JSON.stringify(input)}::jsonb) on conflict do nothing`);
}
export async function drain(db:DB, send=notifyNewOrder){
  if(!queueEnabled()) return;
  await rows(db,sql`update line_pending set status='failed',payload=null where status='waiting' and (expires<=now() or (attempts>=4 and due<=now()))`);
  const jobs=await rows<{payload:LineOrderNotificationInput;attempts:number;order_id:string}>(db,sql`
    update line_pending set attempts=attempts+1,due=now()+interval '2 minutes'
    where order_id in (select order_id from line_pending where status='waiting' and due<=now()
      and expires>now() and attempts<4 order by due limit 2 for update skip locked)
    returning payload,attempts,order_id`);
  await Promise.all(jobs.map(async job=>{
    const result=await send({...job.payload,createdAt:new Date(job.payload.createdAt)});
    const retry=result.status==="failed" && (result.category==="timeout" || result.category==="network" || (result.httpStatus??0)>=500);
    const status=result.status==="sent"?"sent":retry && job.attempts<4?"waiting":"failed";
    await rows(db,sql`update line_pending set status=${status},payload=case when ${status}::text='waiting' then payload else null end,
      due=now()+interval '1 minute' * (2^attempts) where order_id=${job.order_id} and attempts=${job.attempts} and status='waiting'`);
  }));
}
