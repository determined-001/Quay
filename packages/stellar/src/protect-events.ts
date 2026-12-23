import { fromStroops, MAX_STROOPS } from "@checkout/core";
import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

// Decodes `quay-protect` contract events. Topics are (name, seller, order_id).
//
// | contract field          | ProtectEvent field | kinds    |
// |-------------------------|--------------------|----------|
// | topic[0] name           | kind               | all      |
// | topic[1] seller         | seller             | all      |
// | topic[2] order_id       | orderId (hex)      | all      |
// | data.buyer              | buyer              | all      |
// | data.amount (i128)      | amount (decimal)   | all      |
// | data.remaining (i128)   | remaining (decimal)| all      |
// | data.accept_deadline    | acceptDeadline     | paid     |
// | data.release_at         | releaseAt          | accepted |

export const PROTECT_EVENT_KINDS = [
  "paid",
  "accepted",
  "refunded",
  "reclaimed",
  "confirmed",
  "released",
] as const;
export type ProtectEventKind = (typeof PROTECT_EVENT_KINDS)[number];

interface ProtectEventBase {
  id: string;
  ledger: number;
  /** Ledger close time, epoch ms. */
  closedAt: number;
  txHash: string;
  seller: string;
  orderId: string;
  buyer: string;
  amount: string;
  remaining: string;
}

export type ProtectEvent =
  | (ProtectEventBase & { kind: "paid"; acceptDeadline: number })
  | (ProtectEventBase & { kind: "accepted"; releaseAt: number })
  | (ProtectEventBase & { kind: "refunded" | "reclaimed" | "confirmed" | "released" });

export class ProtectEventDecodeError extends Error {
  constructor(
    readonly eventId: string,
    readonly field: string,
    detail: string,
  ) {
    super(`Cannot decode protect event ${eventId}: ${field} ${detail}`);
    this.name = "ProtectEventDecodeError";
  }
}

export function decodeProtectEvent(
  raw: rpc.Api.EventResponse,
  { contractIds }: { contractIds: readonly string[] },
): ProtectEvent | null {
  const fail = (field: string, detail: string): never => {
    throw new ProtectEventDecodeError(raw.id, field, detail);
  };

  const contractId = raw.contractId?.toString();
  if (!contractId || !contractIds.includes(contractId)) {
    fail("contractId", `"${contractId}" is not a watched contract`);
  }
  // A failed call changed nothing. Newer RPC versions omit the flag.
  if (raw.inSuccessfulContractCall === false) return null;

  if (raw.topic.length !== 3) fail("topic", `has ${raw.topic.length} entries, expected 3`);
  const [nameVal, sellerVal, orderVal] = raw.topic as [xdr.ScVal, xdr.ScVal, xdr.ScVal];
  if (nameVal.switch() !== xdr.ScValType.scvSymbol()) fail("name", "is not a symbol");
  const kind = nameVal.sym().toString() as ProtectEventKind;
  if (!PROTECT_EVENT_KINDS.includes(kind)) return null;

  if (sellerVal.switch() !== xdr.ScValType.scvAddress()) fail("seller", "is not an address");
  if (orderVal.switch() !== xdr.ScValType.scvBytes()) fail("orderId", "is not bytes");
  const orderId = orderVal.bytes();
  if (orderId.length !== 32) fail("orderId", `has ${orderId.length} bytes, expected 32`);

  if (raw.value.switch() !== xdr.ScValType.scvMap()) fail("value", "is not a map");
  const data = new Map<string, xdr.ScVal>();
  for (const entry of raw.value.map() ?? []) {
    const key = String(scValToNative(entry.key()));
    if (data.has(key)) fail(key, "appears twice");
    data.set(key, entry.val());
  }

  const extra = kind === "paid" ? "accept_deadline" : kind === "accepted" ? "release_at" : null;
  const expected = ["buyer", "amount", "remaining", ...(extra ? [extra] : [])];
  for (const key of data.keys()) if (!expected.includes(key)) fail(key, "is not expected");

  const field = (name: string, type: xdr.ScValType): xdr.ScVal => {
    const value = data.get(name) ?? fail(name, "is missing");
    if (value.switch() !== type) fail(name, `has type ${value.switch().name}`);
    return value;
  };
  const amountField = (name: string): bigint => {
    const units = scValToNative(field(name, xdr.ScValType.scvI128())) as bigint;
    if (units < 0n || units > MAX_STROOPS) fail(name, `is out of range: ${units}`);
    return units;
  };
  const timeField = (name: string): number => {
    const seconds = scValToNative(field(name, xdr.ScValType.scvU64())) as bigint;
    if (seconds > BigInt(Number.MAX_SAFE_INTEGER)) fail(name, "is not a safe integer");
    return Number(seconds);
  };

  const buyer = Address.fromScVal(field("buyer", xdr.ScValType.scvAddress())).toString();
  const amount = amountField("amount");
  const remaining = amountField("remaining");
  if (kind === "accepted" && amount !== 0n) fail("amount", "must be 0 on accepted");
  if (kind === "paid" && remaining !== amount) fail("remaining", "must equal amount on paid");
  if ((kind === "reclaimed" || kind === "confirmed" || kind === "released") && remaining !== 0n) {
    fail("remaining", `must be 0 on ${kind}`);
  }

  const closedAt = Date.parse(raw.ledgerClosedAt);
  if (Number.isNaN(closedAt)) fail("ledgerClosedAt", `is not a date: "${raw.ledgerClosedAt}"`);

  const base: ProtectEventBase = {
    id: raw.id,
    ledger: raw.ledger,
    closedAt,
    txHash: raw.txHash,
    seller: Address.fromScVal(sellerVal).toString(),
    orderId: orderId.toString("hex"),
    buyer,
    amount: fromStroops(amount),
    remaining: fromStroops(remaining),
  };
  if (kind === "paid") return { ...base, kind, acceptDeadline: timeField("accept_deadline") };
  if (kind === "accepted") return { ...base, kind, releaseAt: timeField("release_at") };
  return { ...base, kind };
}
