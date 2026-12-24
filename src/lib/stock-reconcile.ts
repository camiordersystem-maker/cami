function quantity(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

// One order line in boxes. Refunds here cover returned goods only.
export function checkFulfillment(line: {
  ordered: number;
  shipments: readonly number[];
  returned: number;
  goodReturned: number;
  restocked: number;
  refunded: number;
}) {
  const { ordered, shipments, returned, goodReturned, restocked, refunded } = line;
  const shipped = shipments.reduce((sum, boxes) => sum + boxes, 0);
  if (!ordered || ![ordered, shipped, returned, goodReturned, restocked, refunded].every(quantity)
    || !shipments.every(boxes => quantity(boxes) && boxes > 0)) return "INVALID_QUANTITY";
  if (shipped > ordered) return "OVER_SHIPPED";
  if (returned > shipped || goodReturned > returned) return "INVALID_RETURN";
  if (restocked !== goodReturned) return "RESTOCK_MISMATCH";
  if (refunded !== returned) return "REFUND_MISMATCH";
  return "OK";
}

// Compare a single line's effect, excluding unrelated stock movements.
export function checkAvailability(before: number, after: number, ordered: number, restocked: number) {
  if (![before, after, ordered, restocked].every(quantity) || !ordered || restocked > ordered)
    return "INVALID_QUANTITY";
  return before - after === ordered - restocked ? "OK" : "AVAILABILITY_MISMATCH";
}

export function reconcileStock(
  snapshot: { sku: string; packSize: number; onHandUnits: number; reservedUnits: number },
  catalog: ReadonlyMap<string, { packSize: number; availableBoxes: number; owner: string }>,
) {
  const { sku, packSize, onHandUnits, reservedUnits } = snapshot;
  const item = catalog.get(sku);
  if (!sku.trim() || !item) return { status: "quarantine", reason: "UNKNOWN_SKU" } as const;
  if (!quantity(packSize) || !packSize || packSize !== item.packSize)
    return { status: "quarantine", reason: "INVALID_PACK_SIZE" } as const;
  const localUnits = item.availableBoxes * packSize;
  if (![item.availableBoxes, localUnits, onHandUnits, reservedUnits].every(quantity)
    || reservedUnits > onHandUnits)
    return { status: "quarantine", reason: "INVALID_QUANTITY" } as const;
  const differenceUnits = onHandUnits - reservedUnits - localUnits;
  if (!differenceUnits) return { status: "matched" } as const;
  if (!item.owner.trim()) return { status: "quarantine", reason: "MISSING_OWNER" } as const;
  return { status: "difference", differenceUnits, owner: item.owner } as const;
}
