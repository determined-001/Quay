# Seller record: what each number counts

> **Planned.** The seller record is not live yet; protected payments are switched off.

The record is a list of on-chain facts with sources. It is not a rating, a score or a proof of
honest trading.

## What is counted

One order counts at most once in each number.

| Number | An order counts when it has |
|---|---|
| Paid | a `paid` event naming this seller |
| Accepted | an `accepted` event |
| Refunded | at least one `refunded` event, full or partial |
| Reclaimed | a `reclaimed` event: the seller did not accept in time |
| Released | a `confirmed` or `released` event (one count, both pay the seller) |

## What is counted and what is not

Counted: only orders matched to the seller's own Quay links, meaning the order id was prepared for
that link and seller, amount and asset match it exactly.

Not counted: orders made directly on the public contract (anyone can pay a tiny amount to any
seller and reclaim it, which would inflate "reclaimed"), normal payments, other contract IDs, and
anything before the contract's deployment. There is one contract ID per network.

## What a count cannot prove

A seller can pay their own links from another wallet and inflate "paid" or "released". A reclaim
says the seller did not accept in time, not why.

## Time range

From the contract's deployment ledger to the latest ledger Quay has read. A testnet reset removes
testnet history.

## Check it yourself

A raw query also returns direct-on-contract orders, which the record leaves out.

1. Follow the transaction link next to a number on the record.
2. For recent events, ask an RPC with the Stellar CLI. Topics are `(name, seller, order_id)`, each
   passed as base64 XDR:

   ```sh
   echo '{"symbol":"paid"}'    | stellar xdr encode --type ScVal
   echo '{"address":"G..."}'   | stellar xdr encode --type ScVal
   stellar events --network testnet --id <contract> --topic '<paid>,<seller>,*' --start-ledger <n>
   ```

   RPC keeps events for a limited window (about 7 days by default).
3. For older history, use a block explorer's view of the contract.
