import assert from "node:assert/strict";
import test from "node:test";
import { invoiceTotals, isBillable } from "../../app/api/admin/invoices/billing";

const order = {
  status: "confirmed", paymentStatus: "unpaid",
  subtotal: 100, taxAmount: 10, total: 110,
};

test("入金済みは出荷・配達後も再請求しない", () => {
  for (const status of ["confirmed", "shipped", "delivered"]) {
    assert.equal(isBillable({ ...order, status }), true);
    assert.equal(isBillable({ ...order, status, paymentStatus: "paid" }), false);
  }
  for (const status of ["pending", "cancel_requested", "cancelled"]) {
    assert.equal(isBillable({ ...order, status }), false);
  }
});

test("注文ごとの税額を合算し、税込上限ちょうどまで許可する", () => {
  const large = { ...order, subtotal: 1_952_257_761, taxAmount: 195_225_776, total: 2_147_483_537 };
  assert.deepEqual(invoiceTotals([large, order]), {
    subtotal: 1_952_257_861, taxAmount: 195_225_786, total: 2_147_483_647,
  });
  assert.equal(invoiceTotals([large, { ...order, subtotal: 101, total: 111 }]), null);
});

test("負数・端数・保存済み合計との不一致を拒否する", () => {
  assert.equal(invoiceTotals([{ ...order, taxAmount: -1, total: 99 }]), null);
  assert.equal(invoiceTotals([{ ...order, subtotal: 100.5, total: 110.5 }]), null);
  assert.equal(invoiceTotals([{ ...order, total: 111 }]), null);
});
