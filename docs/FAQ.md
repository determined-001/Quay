# FAQ: who can move my money?

Short answers, each with a link to the code or document behind it, so you can
check the claim instead of trusting it. Evidence links name the symbol to
look for rather than a line range, so they do not drift.

> **Status, plainly:** direct (non-protected) payments are what Quay runs
> today. The protected-payment contract (`quay-protect`) is **not in this
> repository yet** — there is no `contracts/` tree to link to, and the
> mainnet guide says the Soroban RPC variable "is not read yet; it arrives
> with the protected-payment work"
> ([mainnet guide: "Soroban RPC"](MAINNET.md#soroban-rpc),
> [decision 0002](decisions/0002-mainnet-soroban-rpc.md)). So the answers
> below about money *held* by the contract state the design rules the
> contract must satisfy, and say so; when the contract source lands, those
> answers must be re-checked against it function by function before anyone
> relies on them.

## Who can move my money while it is held?

One answer per party, for money held by the contract by design:

- **Buyer:** can send the money back to the paying address through the
  contract's return paths (`refund` / `reclaim`), never to an address
  chosen at call time.
- **Seller:** can accept an order, after which the money can be paid out
  to the seller via `confirm` or `release` and cannot be redirected
  anywhere else.
- **Quay:** cannot move it, because Quay's API only builds unsigned
  transactions ([decision 0002](decisions/0002-mainnet-soroban-rpc.md))
  and no server-held key signs a payment
  ([`scripts/check-no-server-signing.mjs`](../scripts/check-no-server-signing.mjs),
  [README: "Custody model"](../README.md#custody-model)).
- **The contract deployer:** cannot move it, because by design there is
  no admin, owner, upgrade, pause, sweep or arbitrary-transfer function
  and config is set once in `__constructor` and cannot change.
- **Anyone else:** cannot take it, because although anyone may call
  `reclaim` or `release` (see "What if Quay disappears?" below), the
  money still goes only to the paying address or the seller, never to
  the caller.

## Can Quay change the contract?

No: by design there is no upgrade function, so a fix means deploying a new
contract ID, and old orders stay under the old rules. The review checklist
(9.18) and the contract-surface CI guard (8.35) that are meant to police
this are **not in this repository yet**, so there is nothing merged to link
for them; the closest merged equivalents are the existing CI guards and
review triggers in
[`scripts/check-no-server-signing.mjs`](../scripts/check-no-server-signing.mjs)
and the [threat model](THREAT-MODEL.md#review-triggers-and-open-work).
Until the contract source and those two guards land, "Quay cannot change
the contract" is a design rule, not a checked fact.

## Can Quay sign for me?

No. Every payment that moves a seller's funds, and every anchor login
challenge, is signed by the seller's own wallet in the browser
([`sendAnchorTransfer`, `signTransaction`](../apps/web/lib/wallet.ts)),
and the README's custody table lists every key the server holds and why
none of them can move a seller's funds
([README: "Custody model"](../README.md#custody-model)). This is enforced,
not just intended: [`scripts/check-no-server-signing.mjs`](../scripts/check-no-server-signing.mjs)
fails CI if a signing path appears under `apps/api/src` or
`packages/offramp/src` (its `SCANNED_DIRS` and `FORBIDDEN` lists).

## What if Quay disappears?

By design, held money does not need Quay: anyone can call `reclaim` or
`release` directly on the contract, and the money goes to the paying
address or the seller as the order's state dictates. The buyer guide with
the CLI example for doing this (7.44) is **not in this repository yet**, so
there is no merged example to link and this page will not invent commands
for a contract that has not landed. What exists today is the decision
record explaining that protected payments are built as unsigned calls
anyone can submit ([decision 0002](decisions/0002-mainnet-soroban-rpc.md)).
For direct payments there is nothing to recover: the money is already in
the seller's wallet (see below).

## What if the seller and I disagree?

There is no arbiter in v1. Nobody at Quay can decide the dispute, and
nobody at Quay can move the held money to either side
([`scripts/check-no-server-signing.mjs`](../scripts/check-no-server-signing.mjs),
[README: "Custody model"](../README.md#custody-model)). The buyer can use
the contract's return paths (`refund` / `reclaim`) where the order's state
allows them, and cannot force a return once the money has been released to
the seller after accept. If the seller will not refund and no return path
is open, Quay cannot fix that for you.

## Is it audited?

No. The protected-payment contract has not been audited, and it is not in
this repository yet. The design caps the mainnet contract at 50 USDC per
payment, but the deploy record that would prove the cap on a deployed
contract (9.24) does not exist yet, so there is nothing merged to link for
it. What exists is a code-level [threat model](THREAT-MODEL.md) for the
current seller-signed flow — which says of itself that it is "not an
assurance" — and the [security policy](../SECURITY.md) for reporting
problems.

## Where can I check all this?

Start with the [README custody table](../README.md#custody-model), which
lists every key the server holds with a link to the code for each row, and
the mainnet transaction linked at the top of the
[README](../README.md), which shows a buyer's wallet paying a seller's
wallet directly. Then read
[`scripts/check-no-server-signing.mjs`](../scripts/check-no-server-signing.mjs)
for the no-server-signing guard and the [threat model](THREAT-MODEL.md),
whose evidence links name the symbol behind each claim. The README proof
table (7.41) and the seller record method (7.50) are **not in this
repository yet**, so they are not linked here.

## Direct payments: where does the money go?

Straight from the buyer's wallet to the seller's own Stellar wallet, with
no intermediate account and nothing custodied in between
([README](../README.md)). The checkout page exposes the seller's own
`destination` address and buyers pay it directly from their wallet
([`toCheckoutView`](../apps/api/src/routes/links.ts),
[README: "Custody model"](../README.md#custody-model)). Quay's backend only
watches the ledger, matches the payment to the link by memo, and marks it
paid.

## Direct payments: what is a refund?

A refund is the seller paying the buyer back out of the seller's own
wallet: Quay prepares the transaction, and only the seller's wallet can
sign it, so Quay cannot refund on a seller's behalf
([merchant refunds guide](MERCHANT-REFUNDS.md)). Full and partial refunds
are supported, and the refund destination is the address the payment came
from. Plainly: refunds are built but **switched off on every deployment**
(`REFUNDS_ENABLED`, off by default) until the testnet end-to-end test
passes and a wallet-signed refund has been checked by hand
([merchant refunds guide](MERCHANT-REFUNDS.md)).

## When money can wait, or be lost

Three cases, stated plainly. These are protected-payment cases, so they
apply once the contract exists; they are written down now so nobody learns
them after paying.

1. If the buyer's USDC trustline is removed or frozen, `refund` and
   `reclaim` fail until the buyer can receive USDC again.
2. If the seller's USDC trustline is removed or frozen after accept,
   `confirm` and `release` fail and the buyer cannot reclaim, so the
   money waits until the seller can receive USDC again.
3. A plain USDC transfer sent straight to the contract address creates no
   order, and nobody can ever move it, because the contract has no sweep
   function by design.
