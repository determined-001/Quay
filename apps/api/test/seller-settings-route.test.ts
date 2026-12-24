import { describe, expect, it } from "vitest";
import { SellerSettingsRepository } from "../src/repos/seller-settings";
import { sellerSettingsRoutes } from "../src/routes/seller-settings";
import { generateApiKey, hashApiKey } from "../src/services/api-keys";
import { createTestContainer } from "./setup";

async function harness() {
  const container = await createTestContainer();
  const app = sellerSettingsRoutes(container, new SellerSettingsRepository(container.db));
  const { seller } = container;
  const headers = {
    authorization: `Bearer ${await container.tokenFor(seller.id, seller.wallet)}`,
    "content-type": "application/json",
  };
  const put = (body: unknown, as: Record<string, string> = headers) =>
    app.request("/", { method: "PUT", headers: as, body: JSON.stringify(body) });
  return { container, app, headers, put };
}

describe("seller settings", () => {
  it("keeps transactions unlisted until the seller says otherwise", async () => {
    const { container, app, headers, put } = await harness();
    const read = async () => (await app.request("/", { headers })).json();
    expect(await read()).toEqual({ showTransactions: false });
    expect((await put({ showTransactions: true })).status).toBe(200);
    expect(await read()).toEqual({ showTransactions: true });
    container.client.close();
  });

  it("refuses a bad body, a stranger and an API key", async () => {
    const { container, app, put } = await harness();
    expect((await put({ showTransactions: "yes" })).status).toBe(400);
    expect((await app.request("/")).status).toBe(401);

    const { plaintext, prefix } = generateApiKey("test");
    await container.apiKeys.create({
      sellerId: container.seller.id,
      name: "k",
      prefix,
      hash: await hashApiKey(plaintext),
      scopes: ["links:write"],
    });
    const key = { authorization: `Bearer ${plaintext}`, "content-type": "application/json" };
    expect((await put({ showTransactions: true }, key)).status).toBe(403);
    container.client.close();
  });
});
