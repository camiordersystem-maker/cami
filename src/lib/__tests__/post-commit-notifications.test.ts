import assert from "node:assert/strict";
import test from "node:test";
import { sendOrderPostCommitNotifications } from "../orders/post-commit-notifications";

const input = {
  isDuplicate: false,
  email: { to: "private@example.test", companyName: "private", orderNo: "ORD", total: 1 },
  line: { orderId: "id", orderNo: "ORD", memberCompanyName: "private", items: [], total: 1, createdAt: new Date() },
};

test("records only internal ID, channel and failure category", async () => {
  const logs: unknown[][] = [];
  await sendOrderPostCommitNotifications(input, {
    sendEmail: async () => { throw new Error(input.email.to); },
    notifyLine: async () => ({ status: "failed", category: "timeout", retryKey: "private" }),
    logger: { error: (...args) => logs.push(args) },
  });
  assert.deepEqual(logs, [
    ["order_notification_failed", { orderId: "id", channel: "email", category: "unexpected" }],
    ["order_notification_failed", { orderId: "id", channel: "line", category: "timeout" }],
  ]);
});

test("notification and logging exceptions do not escape or prevent LINE", async () => {
  let attempts = 0;
  const fail = async () => { throw new Error("private"); };
  await sendOrderPostCommitNotifications(input, {
    sendEmail: fail,
    notifyLine: fail,
    logger: { error: () => { attempts++; throw new Error("offline"); } },
  });
  assert.equal(attempts, 2);
});
