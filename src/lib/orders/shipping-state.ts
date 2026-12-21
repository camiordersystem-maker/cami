import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import type { Shipping, labels } from "./shipping";

export type ShippingEvent = { state: Shipping; action: keyof typeof labels; note?: string; date: string };
export async function shippingHistory(tx: DB, id: string) {
  // Append-only snapshots. The member lock serializes version assignment, not timestamps.
  const rows = await tx.select({ value: auditLogs.afterValue }).from(auditLogs)
    .where(and(eq(auditLogs.targetType,"order"), eq(auditLogs.targetId,id), eq(auditLogs.action,"shipping_event")));
  const events = rows.map((r: {value: unknown}) => {
    const event = (typeof r.value === "string" ? JSON.parse(r.value) : r.value) as ShippingEvent;
    if (!Number.isSafeInteger(event.state.version)) throw new Error("INVALID_SHIPPING_HISTORY");
    return event;
  }).sort((a: ShippingEvent,b: ShippingEvent) => b.state.version-a.state.version);
  const current: Shipping = events[0]?.state ?? {version:0, hold:false};
  return { current, events: events as ShippingEvent[] };
}
