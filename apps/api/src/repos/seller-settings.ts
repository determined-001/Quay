import { eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { sellers, sellerSettings } from "../db/schema";

export interface SellerSettings {
  /** Whether the public seller page lists each transaction, or only the counts. */
  showTransactions: boolean;
}

export const DEFAULT_SELLER_SETTINGS: SellerSettings = { showTransactions: false };

export class SellerSettingsRepository {
  constructor(private readonly db: DB) {}

  async get(sellerId: string): Promise<SellerSettings> {
    const [row] = await this.db
      .select({ showTransactions: sellerSettings.showTransactions })
      .from(sellerSettings)
      .where(eq(sellerSettings.sellerId, sellerId))
      .limit(1);
    return row ?? DEFAULT_SELLER_SETTINGS;
  }

  /** The settings of whoever owns this wallet; the defaults when nobody here does. */
  async getByWallet(wallet: string): Promise<SellerSettings> {
    const [row] = await this.db
      .select({ showTransactions: sellerSettings.showTransactions })
      .from(sellerSettings)
      .innerJoin(sellers, eq(sellers.id, sellerSettings.sellerId))
      .where(eq(sellers.wallet, wallet))
      .limit(1);
    return row ?? DEFAULT_SELLER_SETTINGS;
  }

  async save(sellerId: string, settings: SellerSettings): Promise<void> {
    const values = { ...settings, updatedAt: Date.now() };
    await this.db
      .insert(sellerSettings)
      .values({ sellerId, ...values })
      .onConflictDoUpdate({ target: sellerSettings.sellerId, set: values });
  }
}
