import { afterEach, describe, expect, it } from "vitest";
import { getConnectionString } from "../../api/_lib/db";

const saved = process.env.DATABASE_URL;
afterEach(() => {
  process.env.DATABASE_URL = saved;
});

describe("getConnectionString", () => {
  it("asks for full certificate checks and drops channel_binding (Neon's URL)", () => {
    process.env.DATABASE_URL = "postgresql://u:p@ep-x-pooler.neon.tech/db?sslmode=require&channel_binding=require";
    expect(getConnectionString()).toBe("postgresql://u:p@ep-x-pooler.neon.tech/db?sslmode=verify-full");
  });
  it("leaves other settings alone", () => {
    process.env.DATABASE_URL = "postgresql://u:p@localhost:5432/db";
    expect(getConnectionString()).toBe("postgresql://u:p@localhost:5432/db");
    process.env.DATABASE_URL = "postgresql://u:p@h/db?sslmode=disable&x=1";
    expect(getConnectionString()).toBe("postgresql://u:p@h/db?sslmode=disable&x=1");
  });
});
