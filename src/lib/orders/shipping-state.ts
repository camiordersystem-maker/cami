import {snapshotsEnabled, rows as snapshots} from "./staging-ops";
import {sql} from "drizzle-orm";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { z } from "zod";
import { carriers, issues, labels, type Shipping } from "./shipping";

export type ShippingEvent = { state: Shipping; action: keyof typeof labels; note?: string; date: string };
export async function shippingHistory(tx: DB, id: string) {
  // Append-only snapshots. The member lock serializes version assignment, not timestamps.
  if(snapshotsEnabled()) return decodeShippingHistory(await snapshots<{value:unknown}>(tx,sql`select payload as value from shipping_snapshots where order_id=${id}`));
  const rows = await tx.select({ value: auditLogs.afterValue }).from(auditLogs)
    .where(and(eq(auditLogs.targetType,"order"), eq(auditLogs.targetId,id), eq(auditLogs.action,"shipping_event")));
  return decodeShippingHistory(rows);
}

const snapshot = z.object({
  state: z.object({
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    hold: z.boolean(),
    carrier: z.enum(carriers).optional(),
    issue: z.enum(issues).optional(),
    requested: z.string().trim().min(1).optional(),
  }).strict(),
  action: z.enum(Object.keys(labels) as [keyof typeof labels, ...(keyof typeof labels)[]]),
  date: z.string().datetime(),
  note: z.string().optional(),
});

export function decodeShippingHistory(rows: {value: unknown}[]) {
  const events: ShippingEvent[] = [];
  for (const {value} of rows) {
    let raw = value;
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); }
      catch { throw new Error("INVALID_SHIPPING_HISTORY"); }
    }
    const result = snapshot.safeParse(raw);
    if (!result.success) throw new Error("INVALID_SHIPPING_HISTORY");
    events.push(result.data);
  }
  events.sort((a,b) => b.state.version-a.state.version);
  if (events.some((event,i) => event.state.version !== events.length-i))
    throw new Error("INVALID_SHIPPING_HISTORY");
  const current: Shipping = events[0]?.state ?? {version:0, hold:false};
  return { current, events };
}
