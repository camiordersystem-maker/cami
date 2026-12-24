/* eslint-disable @typescript-eslint/no-require-imports */
// Run only against a disposable initdb cluster in .qa-db, never an environment URL.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Pool } = require("pg");
const { drizzle } = require("drizzle-orm/node-postgres");
const Module = require("node:module");
const context = new (require("node:async_hooks").AsyncLocalStorage)();
const host = process.cwd() + "/.qa-db";
assert(fs.existsSync(host + "/PG_VERSION"));
process.env.LINE_SHIPPING_ALERTS_ENABLED="false";
const config = { host, port:5432, user:"cami_qa", database:"postgres" };
const root = new Pool(config);
let createdFixture=false;
const database = "qa_" + Date.now();
const pool = new Pool({...config, database});
const db = drizzle(pool);
process.env.DATABASE_URL = "postgresql://localhost/mock";
require("tsx/cjs");
const original = Module._load;
let authorize;
let sends = 0;
Module._load = function(name,...args) {
  if(name==="next-auth") return config=>{authorize=config.providers[0].options.authorize;return {}};
  if(name === "@/auth") return {auth:async()=>({user:context.getStore()})};
  if(name === "@/lib/db") return {db};
  if(name === "@/lib/orders/post-commit-notifications") return {sendOrderPostCommitNotifications:async()=>{sends++}};
  return original.call(this,name,...args);
};
const query = async (sql, values) => (await pool.query(sql,values)).rows;
async function main(){
  await root.query("CREATE DATABASE " + database);
  createdFixture=true;
  const dir = "src/lib/db/migrations/pg/";
  for(const file of fs.readdirSync(dir).filter(f=>f.endsWith(".sql")).sort())
    await pool.query(fs.readFileSync(dir+file,"utf8"));
  await query(`INSERT INTO member_ranks(id,name,rate) VALUES ('r','demo',0.5);
    INSERT INTO members(id,email,password,company_name,contact_name,phone,address,rank_id,status)
    SELECT i::text,i||'@example.invalid','disabled','demo','demo','000','demo','r','approved' FROM generate_series(1,10) i;
    INSERT INTO shipping_addresses(id,member_id,label,recipient_name,postal_code,prefecture,address1,phone)
    SELECT id,id,'demo','demo','0000000','demo','original','000' FROM members;
    INSERT INTO products(id,name) VALUES ('p','demo');
    INSERT INTO inventory(id,product_id,available_boxes) VALUES ('i','p',3);`);
  await query(fs.readFileSync("scripts/qa-staging-ops.sql","utf8"));
  process.env.APP_ENV="staging";
  process.env.CAMI_STAGING_OPS="true";
  const {proxy}=require("../src/proxy.ts");
  process.env.CAMI_WRITE_FREEZE="true";
  for(const method of ["PATCH","POST","PUT","DELETE"]) assert.equal(proxy({method}).status,503);
  await query("update cami_freeze set frozen=true");
  await assert.rejects(query("update inventory set available_boxes=0"),/CAMI_FROZEN/);
  await assert.rejects(query("delete from orders"),/CAMI_FROZEN/);
  await query("update cami_freeze set frozen=false");
  delete process.env.CAMI_WRITE_FREEZE;
  require("../src/auth.ts");
  for(const role of ["admin","member"]){
    const email=role==="admin"?"hq@example.invalid":"1@example.invalid";
    const password=crypto.randomUUID();
    const hash=await require("bcryptjs").hash(password,12);
    if(role==="admin") await query("insert into admins(id,email,name,password,role) values ('hq',$1,'qa',$2,'editor')",[email,hash]);
    else await query("update members set password=$1 where id='1'",[hash]);
    assert.equal((await authorize({email,password})).role,role);
    assert.equal(await authorize({email,password:crypto.randomUUID()}),null);
  }
  console.log("PASS: staging freeze and two disposable credentials");
  const api = (path)=>require("../src/app/api/"+path+"/route.ts");
  const call = (id,fn,data,target)=>context.run(id ? {role:"member",id} : {role:"admin",adminRole:"editor",id:"hq"},
    ()=>fn({json:async()=>data},{params:Promise.resolve({id:target})}));
  const place=api("orders").POST;
  const patch=api("admin/orders/[id]").PATCH;
  const requests=Array.from({length:10},(_,i)=>({shippingAddressId:String(i+1),items:[{productId:"p",boxes:1}],requestId:crypto.randomUUID()}));
  process.env.APP_ENV="staging";
  process.env.CAMI_FREE_AI_VERIFIED="false";
  const {requireEditor}=require("../src/lib/admin-auth.ts");
  for(const adminRole of [undefined,"other","viewer"]) assert.equal(requireEditor({user:{role:"admin",adminRole}}).status,403);
  for(const adminRole of ["editor","superadmin"]) assert.equal(requireEditor({user:{role:"admin",adminRole}}),null);
  console.log("PASS: editor allowlist and missing role denial");
  const admins=api("admin/administrators");
  const asAdmin=(role,fn,body)=>context.run({role:"admin",adminRole:role,id:"qa"},()=>fn({json:async()=>body}));
  for(const role of ["viewer","editor"]) assert.equal((await asAdmin(role,admins.GET)).status,403);
  assert.equal((await asAdmin("superadmin",admins.GET)).status,200);
  assert.equal((await asAdmin("superadmin",admins.PUT,{id:"missing",name:"test"})).status,404);
  await query("insert into admins(id,name,email,password) values ('fixture','before','demo@example.invalid','disabled')");
  await query("alter table audit_logs add constraint simulate_failure check (action <> 'update_admin')");
  assert.equal((await asAdmin("superadmin",admins.PUT,{id:"fixture",name:"after"})).status,500);
  assert.equal((await query("select name from admins where id='fixture'"))[0].name,"before");
  console.log("PASS: administrator read restrictions, missing row, audit failure rollback");
  const maintenance=api("admin/order-maintenance").POST;
  const toggle=enabled=>context.run({role:"admin",adminRole:"superadmin",id:"qa"},
    ()=>maintenance({json:async()=>({enabled})}));
  assert.equal((await call(null,maintenance,{enabled:true})).status,403);
  assert.equal((await toggle(true)).status,200);
  assert.equal((await call("1",place,requests[0])).status,409);
  assert.equal((await query("select * from orders")).length,0);
  assert.equal((await toggle(false)).status,200);
  const guide=api("manual-guide").POST;
  assert.equal((await call("1",guide,{words:["private@example.invalid"]})).status,400);
  const result=await (await call("1",guide,{words:["配送先","変更"]})).json();
  assert.equal(result.aiUsed,false);
  assert(result.slug);
  console.log("PASS: admin role, pause/resume, manual fallback and restricted input");
  const created=await call(null,api("admin/members").POST,{companyName:"QA",contactName:"demo",phone:"000",
    address:"demo",email:"pending@example.invalid",password:crypto.randomUUID(),rankId:"r"});
  assert.equal(created.status,201);
  assert.equal((await query("select status from members where email='pending@example.invalid'"))[0].status,"pending");
  const testBody=requests[0];
  for (const state of ["pending","suspended","rejected"]) {
    await query("update members set status=$1 where id='1'",[state]);
    assert.equal((await call("1",place,testBody)).status,403);
  }
  await query("update members set status='approved' where id='1'");
  assert.equal((await call("1",place,{...testBody,expectedTotal:1})).status,409);
  for(const boxes of [0,-1,1.5,2147483647]){
    assert.equal((await call("1",place,{...testBody,items:[{productId:"p",boxes}]})).status,400);
  }
  assert.equal((await query("select * from orders")).length,0);
  assert.equal(sends,0);
  console.log("PASS: pending registration, blocked account states, stale price and quantity bounds");
  const results=await Promise.all(requests.map(body=>call(body.shippingAddressId,place,body)));
  assert.equal(results.filter(r=>r.status===201).length,3);
  assert.equal(results.filter(r=>r.status===409).length,7);
  const rows=await query("select * from orders");
  assert.equal(rows.length,3);
  const [a,b,c]=rows;
  const body=requests[Number(a.member_id)-1];
  await query("update orders set created_at=now()-interval '30 seconds'");
  assert.equal((await call(a.member_id,place,body)).status,200);
  assert.equal((await call(a.member_id,place,{...body,memo:"changed"})).status,409);
  assert.equal(sends,3);
  assert.equal((await query("select available_boxes from inventory"))[0].available_boxes,0);
  for(const row of rows) assert.equal((await call(null,patch,{status:"confirmed"},row.id)).status,200);
  assert.equal((await call(null,patch,{status:"shipped",trackingNumber:"123"},a.id)).status,200);
  assert.equal((await call(null,patch,{trackingNumber:"  "},a.id)).status,400);
  assert.equal((await call(null,patch,{trackingNumber:"456"},a.id)).status,400);
  assert.equal((await call(null,patch,{trackingNumber:"456",trackingReason:"typo"},a.id)).status,200);
  const edit={replaceId:a.member_id,label:"demo",postalCode:"0000000",prefecture:"demo",address1:"new",recipientName:"demo",phone:"000"};
  assert.equal((await call(b.member_id,api("addresses").POST,edit)).status,409);
  assert.equal((await call(a.member_id,api("addresses").POST,edit)).status,201);
  const [old]=await query("select * from shipping_addresses where id=$1",[a.member_id]);
  assert(old.deleted_at && old.address1==="original");
  const issue = row => {
    const date=new Date(row.created_at.getTime()+9*3600000);
    return call(null,api("admin/invoices").POST,{year:date.getUTCFullYear(),month:date.getUTCMonth()+1,memberId:row.member_id});
  };
  const cancel=row=>call(null,patch,{status:"cancelled",cancelReason:"demo"},row.id);
  assert.equal((await issue(b)).status,201);
  const [bill]=await query("select id,note,payment_status from monthly_invoices where member_id=$1",[b.member_id]);
  const correct=body=>call(null,api("admin/invoices/[id]").PATCH,body,bill.id);
  assert.equal((await correct({paymentStatus:"paid"})).status,400);
  assert.equal((await correct({total:0,note:"invalid",expectedNote:bill.note})).status,400);
  const edits=await Promise.all(["A","B"].map(note=>correct({note,expectedNote:bill.note})));
  assert.deepEqual(edits.map(r=>r.status).sort(),[200,409]);
  assert.equal((await correct({paymentStatus:"paid",expectedPaymentStatus:bill.payment_status})).status,200);
  assert.equal((await correct({paymentStatus:"unpaid",expectedPaymentStatus:"paid"})).status,200);
  assert.equal((await correct({paymentStatus:"paid",expectedPaymentStatus:"paid"})).status,409);
  console.log("PASS: invoice correction, concurrent notes, invalid amount and stale payment");
  assert.equal((await cancel(b)).status,409);
  assert.equal((await call(b.member_id,api("orders/[id]/cancel-request").POST,{},b.id)).status,409);
  const race=await Promise.all([issue(c),cancel(c)]);
  assert.equal(race.filter(r=>r.ok).length,1);
  assert.equal((await query("select * from invoice_orders join orders on orders.id=order_id where status='cancelled'")).length,0);
  await query("update inventory set available_boxes=2");
  const extra=requests.find(r=>!rows.some(row=>row.member_id===r.shippingAddressId));
  const concurrent=await Promise.all(Array.from({length:5},()=>call(extra.shippingAddressId,place,extra)));
  assert(concurrent.every(r=>r.ok));
  const placed=await query("select * from orders where member_id=$1",[extra.shippingAddressId]);
  assert.equal(placed.length,1);
  assert.equal(sends,4);
  assert.equal((await call(extra.shippingAddressId,place,{...extra,requestId:crypto.randomUUID()})).status,409);
  assert.equal(sends,4);
  console.log("PASS: cross-device duplicate cart blocked");
  assert.equal((await issue(placed[0])).status,409);
  const shipping=api("orders/[id]/shipping");
  const event=(version,action,more={},actor=null)=>call(actor,shipping.POST,{version,action,note:"QA",...more},placed[0].id);
  const send=version=>call(null,patch,{status:"shipped",trackingNumber:"123456789012",shippingVersion:version},placed[0].id);
  assert.equal((await call(a.member_id,shipping.GET,{},placed[0].id)).status,404);
  assert.equal((await event(0,"hold",{},extra.shippingAddressId)).status,403);
  assert.equal((await event(0,"hold")).status,200);
  assert.equal((await event(0,"release")).status,409);
  assert.equal((await event(1,"release")).status,200);
  const newAddr=await call(extra.shippingAddressId,api("addresses").POST,{...edit,replaceId:undefined});
  const addrId=(await newAddr.json()).id;
  assert.equal((await event(2,"request",{address:b.member_id},extra.shippingAddressId)).status,400);
  assert.equal((await event(2,"request",{address:addrId},extra.shippingAddressId)).status,200);
  assert.equal((await call(null,patch,{status:"confirmed"},placed[0].id)).status,200);
  assert.equal((await send(3)).status,409);
  assert.equal((await event(3,"approve")).status,200);
  assert.equal((await send(3)).status,409);
  assert.equal((await event(4,"carrier",{carrier:"ヤマト運輸"})).status,200);
  assert.equal((await event(5,"incident",{issue:"破損"})).status,200);
  assert.equal((await send(6)).status,409);
  assert.equal((await event(6,"resolve")).status,200);
  const memberView=await (await call(extra.shippingAddressId,shipping.GET,{},placed[0].id)).json();
  assert.equal(memberView.events,undefined);
  assert.equal(memberView.current.carrier,"ヤマト運輸");
  let version=7;
  for(const issue of ["紛失","誤配送","配送遅延","再配送","返品","交換"]){
    assert.equal((await event(version,"incident",{issue,note:" "})).status,400);
    assert.equal((await event(version,"incident",{issue},extra.shippingAddressId)).status,403);
    assert.equal((await event(version++,"incident",{issue})).status,200);
    assert.equal((await event(version,"incident",{issue})).status,409);
    assert.equal((await send(version)).status,409);
    assert.equal((await event(version++,"resolve")).status,200);
    assert.equal((await event(version,"resolve")).status,409);
  }
  console.log("PASS: all seven incident categories, invalid reasons, role and shipping blocks");
  const both=await Promise.all([send(version),cancel(placed[0])]);
  assert.equal(both.filter(r=>r.ok).length,1);
  const mismatch=await query(`select i.id from monthly_invoices i left join invoice_orders l on i.id=l.invoice_id
    left join orders o on o.id=l.order_id group by i.id having i.total is distinct from sum(o.total)`);
  assert.equal(mismatch.length,0);
  console.log("PASS: invoice total equals linked order totals");
  const [remaining]=await query("select available_boxes from inventory");
  const [final]=await query("select status from orders where id=$1",[placed[0].id]);
  assert.equal(remaining.available_boxes,final.status==="cancelled"?2:1);
  const ops=require("../src/lib/orders/staging-ops.ts");
  const input={orderId:placed[0].id,createdAt:new Date()};
  await Promise.all([ops.enqueue(db,input),ops.enqueue(db,input)]);
  let attempts=0;
  const simulate=async()=>++attempts===1?{status:"failed",category:"network"}:{status:"sent"};
  process.env.LINE_ORDER_NOTIFICATIONS_ENABLED="true";
  await Promise.all([ops.drain(db,simulate),ops.drain(db,simulate)]);
  assert.equal(attempts,1);
  await query("update line_pending set due=now()");
  await ops.drain(db,simulate);
  await ops.drain(db,simulate);
  process.env.LINE_ORDER_NOTIFICATIONS_ENABLED="false";
  assert.equal(attempts,2);
  assert.equal((await query("select status from line_pending"))[0].status,"sent");
  const count=await query("select count(*)::int n from shipping_snapshots");
  assert(count[0].n>0);
  assert.equal(count[0].n,(await query("select count(*)::int n from audit_logs where action='shipping_event'"))[0].n);
  console.log("PASS: retry, concurrent claim, independent shipment records");
  const started=Date.now();
  await query("create temporary table qa_history as select i%10000 as order_id,i as seq,now()-i*interval '1 hour' as at from generate_series(1,100000) i");
  await query("create index on qa_history(order_id,seq desc)");
  for(let i=0;i<100;i++) assert.equal((await query("select distinct on(order_id) order_id,seq from qa_history where order_id>=$1 order by order_id,seq desc limit 100",[100*i])).length,100);
  console.log("PASS: synthetic history 100000 rows 100 pages ms",Date.now()-started);
  console.log("PASS: ten members, stock, retries, shipping, address isolation, invoicing and cancellation race");
}
async function verifyRestore(){
  const run=(cmd,args,input)=>require("node:child_process").execFileSync(cmd,["-h",host,"-p","5432","-U","cami_qa",...args],{input});
  const dest=database+"_copy";
  const dump=run("pg_dump",["-Fc",database]);
  await root.query("CREATE DATABASE "+dest);
  try {
    run("pg_restore",["--exit-on-error","-d",dest],dump);
    for(const table of ["orders","order_items","inventory","inventory_movements","monthly_invoices","invoice_orders","audit_logs","shipping_addresses","cami_freeze","line_pending","shipping_snapshots"]){
      const read=name=>run("psql",["-XAt",name,"-c","select row_to_json(t)::text from "+table+" t order by 1"]);
      assert(read(database).equals(read(dest)),table);
      console.log("PASS: restore "+table);
    }
  } finally { await root.query("DROP DATABASE "+dest); }
}
main().then(verifyRestore).catch(e=>{console.error(e.name,e.code,e.stack?.match(/test-order-qa.cjs:\d+/)?.[0],Number.isInteger(e.actual)?e.actual:"");process.exitCode=1}).finally(async()=>{
  await pool.end();
  if (createdFixture) await root.query("DROP DATABASE "+database);
  await root.end();
});
