import {test} from "node:test";
import assert from "node:assert/strict";
import {canSchedule,scheduled} from "../orders/staging-cron";
const env={APP_ENV:"staging",RUNTIME_TARGET:"cloudflare-workers",CAMI_STAGING_OPS:"true",
  NEXT_PUBLIC_SITE_URL:"https://cami-order-system-staging.cami-order-system.workers.dev",
  DATABASE_URL:"postgresql://ep-wild-hat-aocevpu6.c-2.ap-southeast-1.aws.neon.tech/staging",
  LINE_ORDER_NOTIFICATIONS_ENABLED:"true",LINE_CHANNEL_ACCESS_TOKEN:"mock",LINE_ORDER_NOTIFICATION_GROUP_ID:"mock"};
test("scheduled jobs are staging only",async()=>{
  assert.equal(canSchedule(env),true);
  for(const change of [{APP_ENV:"production"},{CAMI_WRITE_FREEZE:"true"},{CAMI_STAGING_OPS:"false"},{LINE_ORDER_NOTIFICATIONS_ENABLED:"false"}]){
    assert.equal(canSchedule({...env,...change}),false);
    await scheduled(null,{...env,...change});
  }
  for(const change of [{DATABASE_URL:"postgresql://other.invalid/staging"},{LINE_CHANNEL_ACCESS_TOKEN:""},{NEXT_PUBLIC_SITE_URL:"https://other.invalid"}])
    assert.throws(()=>canSchedule({...env,...change}),/STAGING_CRON_CONFIGURATION/);
});

test("staging deployment keeps the scheduler isolated and both external notifications off",async()=>{
  const {readFileSync}=await import("node:fs");
  const config=JSON.parse(readFileSync("wrangler.staging.json","utf8"));
  assert.equal(config.name,"cami-order-system-staging");
  assert.equal(config.account_id,"94e1c3350f8f37c6e0c5e14f39a3e4c5");
  assert.equal(config.main,"scripts/staging-worker.mjs");
  assert.deepEqual(config.triggers.crons,["17 * * * *"]);
  assert.equal(config.vars.APP_ENV,"staging");
  assert.equal(config.vars.NEXT_PUBLIC_SITE_URL,env.NEXT_PUBLIC_SITE_URL);
  assert.equal(config.vars.CAMI_STAGING_OPS,"true");
  assert.equal(config.vars.LINE_ORDER_NOTIFICATIONS_ENABLED,"false");
  assert.equal(config.vars.LINE_SHIPPING_ALERTS_ENABLED,"false");
  await scheduled(null,config.vars);
});
