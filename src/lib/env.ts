const PG_URL_PATTERN = /^postgres(?:ql)?:\/\//;
const SQLITE_URL_PATTERN = /^(?:sqlite:|file:)|\.db(?:$|\?)/i;

export function isPostgresUrl(url: string): boolean {
  return PG_URL_PATTERN.test(url);
}

export function isPostgresRuntime(): boolean {
  return isPostgresUrl(process.env.DATABASE_URL ?? "");
}

export function isSqliteUrl(url: string): boolean {
  return SQLITE_URL_PATTERN.test(url);
}

export function getAuthSecret(): string | undefined {
  return process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
}

export function stagingDatabaseMatches(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace("-pooler.", ".");
    return isPostgresUrl(value) && host === "ep-wild-hat-aocevpu6.c-2.ap-southeast-1.aws.neon.tech"
      && url.pathname === "/staging" && !["host","hostaddr","database","dbname","options"].some(k=>url.searchParams.has(k));
  } catch { return false; }
}

export function assertRuntimeEnv() {
  const nodeEnv = process.env.NODE_ENV;
  const vercelEnv = process.env.VERCEL_ENV;
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const isProductionRuntime = nodeEnv === "production" || vercelEnv === "production";

  if (process.env.APP_ENV === "staging" && process.env.RUNTIME_TARGET === "cloudflare-workers"
      && !stagingDatabaseMatches(databaseUrl)) throw new Error("STAGING_DB_MISMATCH");
  if (!isProductionRuntime) return;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required in production.");
  }

  if (!isPostgresUrl(databaseUrl) || isSqliteUrl(databaseUrl)) {
    throw new Error("Production DATABASE_URL must point to PostgreSQL.");
  }

  if (!getAuthSecret()) {
    throw new Error("AUTH_SECRET or NEXTAUTH_SECRET is required in production.");
  }
}

export function assertPostgresDatabaseUrl(url: string | undefined): asserts url is string {
  if (!url || !isPostgresUrl(url) || isSqliteUrl(url)) {
    throw new Error("DATABASE_URL must point to PostgreSQL.");
  }
}
