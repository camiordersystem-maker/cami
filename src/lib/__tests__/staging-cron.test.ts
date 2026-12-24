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
