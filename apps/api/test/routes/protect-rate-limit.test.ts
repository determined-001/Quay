import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { protectPrepareLimit, sellerRecordLimit } from "../../src/middleware/protect-rate-limit";
import { MemoryStore, rateLimit } from "../../src/middleware/rate-limit";

const options = () => ({ windowMs: 60_000, max: 2, store: new MemoryStore(), trustProxyHops: 1 });
const from = (ip: string) => ({ headers: { "x-forwarded-for": ip } });

describe("seller record limiter", () => {
  it("returns 429 past its budget without touching the strict bucket", async () => {
    const shared = options();
    const app = new Hono();
    app.use("/sellers/*", sellerRecordLimit(shared));
    app.use("/links", rateLimit({ ...shared, name: "strict" }));
    app.get("/sellers/a", (c) => c.text("ok"));
    app.get("/links", (c) => c.text("ok"));

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await app.request("/sellers/a", from("1.1.1.1"))).status);
    expect(statuses).toEqual([200, 200, 429]);
    expect((await app.request("/links", from("1.1.1.1"))).status).toBe(200);
  });
});

describe("prepare limiter", () => {
  const app = () => {
    const hono = new Hono();
    hono.use("/links/:id/prepare", protectPrepareLimit(options()));
    hono.get("/links/:id/prepare", (c) => c.text("ok"));
    return hono;
  };

  it("limits one link across many addresses", async () => {
    const hono = app();
    const statuses = [];
    for (let i = 1; i <= 3; i++) {
      statuses.push((await hono.request("/links/a/prepare", from(`1.1.1.${i}`))).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });

  it("keeps different links apart", async () => {
    const hono = app();
    for (let i = 0; i < 3; i++) await hono.request("/links/a/prepare", from("1.1.1.1"));
    expect((await hono.request("/links/b/prepare", from("1.1.1.1"))).status).toBe(200);
  });
});
