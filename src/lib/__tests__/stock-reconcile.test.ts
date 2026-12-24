import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAvailability, checkFulfillment, reconcileStock } from "../stock-reconcile";

test("AR-01: shipment consumes the reservation without a second deduction", () => {
  assert.equal(checkAvailability(10, 7, 3, 0), "OK");
  assert.equal(checkAvailability(10, 4, 3, 0), "AVAILABILITY_MISMATCH");
  assert.equal(checkAvailability(10, 8, 3, 1), "OK");
});

test("AR-09: cumulative shipments, saleable returns and refund quantities", () => {
  const line = { ordered: 5, shipments: [2, 1], returned: 2, goodReturned: 1, restocked: 1, refunded: 2 };
  assert.equal(checkFulfillment(line), "OK");
  assert.equal(checkFulfillment({ ...line, shipments: [3, 3] }), "OVER_SHIPPED");
  assert.equal(checkFulfillment({ ...line, returned: 4 }), "INVALID_RETURN");
  assert.equal(checkFulfillment({ ...line, restocked: 2 }), "RESTOCK_MISMATCH");
  assert.equal(checkFulfillment({ ...line, refunded: 1 }), "REFUND_MISMATCH");
  for (const boxes of [-1, 0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(checkFulfillment({ ...line, shipments: [2, boxes] }), "INVALID_QUANTITY");
});

test("AR-11: reservations, quarantine and assigned discrepancies", () => {
  const item = Object.freeze({ packSize: 6, availableBoxes: 2, owner: "ops" });
  const catalog = new Map([["A", item]]);
  const row = Object.freeze({ sku: "A", packSize: 6, onHandUnits: 18, reservedUnits: 6 });
  assert.equal(reconcileStock(row, catalog).status, "matched");
  assert.equal(reconcileStock({ ...row, onHandUnits: 12, reservedUnits: 0 }, catalog).status, "matched");
  for (const change of [{ sku: "B" }, { packSize: 0 }, { packSize: 3 }, { reservedUnits: 19 }])
    assert.equal(reconcileStock({ ...row, ...change }, catalog).status, "quarantine");
  const short = { ...row, onHandUnits: 17 };
  assert.deepEqual(reconcileStock(short, catalog), { status: "difference", differenceUnits: -1, owner: "ops" });
  assert.equal(reconcileStock(short, new Map([["A", { ...item, owner: "" }]])).status, "quarantine");
});
