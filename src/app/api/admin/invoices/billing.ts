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
