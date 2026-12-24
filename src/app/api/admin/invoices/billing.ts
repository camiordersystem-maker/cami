export function billingPeriodJst(year: number, month: number) {
  return {
    periodStart: new Date(Date.UTC(year, month - 1, 1, -9)),
    periodEnd: new Date(Date.UTC(year, month, 1, -9)),
  };
}

// 旧請求の動的な内訳は発行時の注文を特定できないため判定しない。
export function hasPaymentMismatch(paymentStatus: string, orders: Pick<Order, "paymentStatus">[]) {
  if (!orders.length) return null;
  return orders.some(order => (order.paymentStatus === "paid") !== (paymentStatus === "paid"));
}

type Order = {
  status: string;
  paymentStatus: string;
  subtotal: number;
  taxAmount: number;
  total: number;
};

export function isBillable(order: Order) {
  return order.paymentStatus !== "paid" &&
    ["confirmed", "shipped", "delivered"].includes(order.status);
}

export function invoiceTotals(orders: Order[]) {
  let subtotal = 0;
  let taxAmount = 0;
  for (const order of orders) {
    if (![order.subtotal, order.taxAmount, order.total].every(
      value => Number.isSafeInteger(value) && value >= 0
    ) || order.subtotal + order.taxAmount !== order.total) return null;
    subtotal += order.subtotal;
    taxAmount += order.taxAmount;
    // PostgreSQL integer columns store signed 32-bit amounts.
    if (subtotal + taxAmount > 2_147_483_647) return null;
  }
  return { subtotal, taxAmount, total: subtotal + taxAmount };
}
