import { Pool } from "pg";

const globalForPool = globalThis as unknown as { __pgPool?: Pool };

export function getConnectionString(): string | undefined {
  // The Neon integration on Vercel sets DATABASE_URL (and POSTGRES_URL).
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  // `channel_binding` isn't supported through Neon's pooler by node-postgres.
  // pg already treats require/prefer/verify-ca as verify-full; saying so keeps
  // that (pg 9 will make them weaker) and stops a warning on every request.
  return url
    ?.replace(/([?&])channel_binding=[^&]*&?/, "$1")
    .replace(/([?&])sslmode=(?:prefer|require|verify-ca)(?=&|$)/, "$1sslmode=verify-full")
    .replace(/[?&]$/, "");
}

/** One small pool per function instance (serverless-friendly). */
export function getPool(): Pool {
  const connectionString = getConnectionString();
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  globalForPool.__pgPool ??= new Pool({ connectionString, max: 3 });
  return globalForPool.__pgPool;
}
