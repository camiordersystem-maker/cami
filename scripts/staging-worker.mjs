import app from "../.open-next/worker.js";
import { scheduled } from "../src/lib/orders/staging-cron";
export * from "../.open-next/worker.js";

const worker = { ...app, scheduled };
export default worker;
