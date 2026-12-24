import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { stagingDatabaseMatches } from "../env";
import type {DB} from "../db";
import {drain,queueEnabled} from "./staging-ops";

type Env = Record<string,string|undefined>;
export function canSchedule(env:Env) {
  if(env.APP_ENV!=="staging" || env.RUNTIME_TARGET!=="cloudflare-workers" ||
    env.CAMI_STAGING_OPS!=="true" || env.LINE_ORDER_NOTIFICATIONS_ENABLED!=="true" ||
    env.CAMI_WRITE_FREEZE==="true") return false;
  if(env.NEXT_PUBLIC_SITE_URL!=="https://cami-order-system-staging.cami-order-system.workers.dev" ||
    !stagingDatabaseMatches(env.DATABASE_URL??"") || !env.LINE_CHANNEL_ACCESS_TOKEN ||
    !env.LINE_ORDER_NOTIFICATION_GROUP_ID) throw new Error("STAGING_CRON_CONFIGURATION");
  return true;
}

export async function scheduled(_event:unknown,env:Env){
  if(!canSchedule(env)) return;
  if(!queueEnabled() || process.env.DATABASE_URL!==env.DATABASE_URL ||
    process.env.LINE_CHANNEL_ACCESS_TOKEN!==env.LINE_CHANNEL_ACCESS_TOKEN ||
    process.env.LINE_ORDER_NOTIFICATION_GROUP_ID!==env.LINE_ORDER_NOTIFICATION_GROUP_ID)
    throw new Error("STAGING_CRON_BINDINGS");
  try {
    const client=drizzle(neon(env.DATABASE_URL!));
    await drain(client as unknown as DB);
  } catch {
    throw new Error("STAGING_CRON_FAILED");
  }
}
