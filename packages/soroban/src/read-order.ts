// `get_order` as a simulation: nothing is built for signing and nothing is submitted.
import { fromStroops } from "@checkout/core";
import { Client } from "./generated/client";
import { OrderState } from "./generated/types";

export interface ContractOrder {
  orderId: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  buyer: string;
  seller: string;
  amount: string;
  remaining: string;
  acceptDeadline: number;
  releaseAt: number | null;
}

export interface ReadContractOrderOptions {
  contractId: string;
  networkPassphrase: string;
  rpcUrl: string;
}

const STATES = {
  [OrderState.Held]: "held",
  [OrderState.Accepted]: "accepted",
  [OrderState.Refunded]: "refunded",
  [OrderState.Reclaimed]: "reclaimed",
  [OrderState.Released]: "released",
} as const;

/** The contract's order, `null` if it has none, or "archived" if its entry expired. */
export function createContractOrderReader(options: ReadContractOrderOptions) {
  const client = new Client({ ...options, allowHttp: options.rpcUrl.startsWith("http://localhost") });
  return async (orderId: string): Promise<ContractOrder | "archived" | null> => {
    const call = await client.get_order({ order_id: Buffer.from(orderId, "hex") });
    const simulation = call.simulation;
    if (simulation && "restorePreamble" in simulation) return "archived";
    const result = call.result;
    if (result.isErr()) {
      const { message } = result.unwrapErr();
      if (/OrderNotFound/i.test(message)) return null;
      throw new Error(`get_order failed: ${message}`);
    }
    const order = result.unwrap();
    return {
      orderId,
      state: STATES[order.state],
      buyer: order.buyer,
      seller: order.seller,
      amount: fromStroops(order.amount),
      remaining: fromStroops(order.remaining),
      acceptDeadline: Number(order.accept_deadline),
      releaseAt: order.release_at === null || order.release_at === undefined ? null : Number(order.release_at),
    };
  };
}
