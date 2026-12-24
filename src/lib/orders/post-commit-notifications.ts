import { sendOrderConfirmation } from "@/lib/email";
import { notifyNewOrder } from "@/lib/line/order-notification";
import type { LineNotificationResult, LineOrderNotificationInput } from "@/lib/line/types";

export type OrderEmailNotificationInput = {
  to: string;
  companyName: string;
  orderNo: string;
  total: number;
};

export type OrderPostCommitNotificationInput = {
  isDuplicate: boolean;
  email: OrderEmailNotificationInput;
  line: LineOrderNotificationInput;
};

export type OrderPostCommitNotificationDeps = {
  sendEmail?: (input: OrderEmailNotificationInput) => Promise<void>;
  notifyLine?: (input: LineOrderNotificationInput) => Promise<LineNotificationResult>;
  logger?: Pick<Console, "error">;
};

export async function sendOrderPostCommitNotifications(
  input: OrderPostCommitNotificationInput,
  deps: OrderPostCommitNotificationDeps = {}
): Promise<void> {
  if (input.isDuplicate) return;

  const sendEmail = deps.sendEmail ?? sendOrderConfirmation;
  const notifyLine = deps.notifyLine ?? notifyNewOrder;
  const logger = deps.logger ?? console;

  async function recordFailure(channel: "email" | "line", category: string) {
    try {
      await logger.error("order_notification_failed", {
        orderId: input.line.orderId,
        channel,
        category,
      });
    } catch {
      // Logging must not invalidate a committed order or block the next channel.
    }
  }

  try {
    await sendEmail(input.email);
  } catch {
    await recordFailure("email", "unexpected");
  }

  try {
    const result = await notifyLine(input.line);
    if (result.status === "failed") {
      await recordFailure("line", result.category);
    } else if (result.status === "skipped" && result.reason === "missing_env") {
      await recordFailure("line", "missing_env");
    }
  } catch {
    await recordFailure("line", "unexpected");
  }
}
