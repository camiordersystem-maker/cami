import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { featureFlags } from "@/lib/db/schema";

export const pauseKey = "staging_order_pause";
export async function ordersPaused(client: typeof db = db) {
  if (process.env.APP_ENV !== "staging") return false;
  const [flag] = await client.select().from(featureFlags).where(eq(featureFlags.key,pauseKey));
  return Boolean(flag?.enabled && new Date(flag.updatedAt).getTime()+3600000>Date.now());
}
