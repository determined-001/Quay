# Pre-SEP Discussion: Protected and Refundable Merchant Payments

We'd like feedback on a draft standard for non-custodial, refundable merchant payments on Soroban:

- **Draft:** `docs/standards/protected-payments-draft.md` (SEP number: To Be Assigned, v0.0.1 — Draft)

## Summary

Today, SEP-7 lets a merchant request a payment signature and SEP-41 defines the token interface, but wallets and explorers have no shared way to represent a protected payment — where funds are held by a contract until the seller accepts, can be refunded partially or in full back to the paying wallet, or can be reclaimed permissionlessly after an accept deadline.

The draft defines:

- A minimal, admin-free contract interface: `pay`, `accept`, `refund`, `reclaim`, `confirm`, `release`, `get_order`, and `config`.
- A five-state lifecycle (`Held`, `Accepted`, and terminal `Refunded`, `Reclaimed`, `Released`) with no upgrade, pause, sweep, or arbiter key.
- Standardized event topics `(symbol, seller, order_id)` so wallets and indexers can track factual, auditable per-seller counts.
- Wallet display guidance (deadlines, refund destination, who can act) and a SEP-7 `tx` URI example for `pay`.

We explicitly compare this against classic claimable balances (no seller `accept` step, no partial refunds) and multisig escrow accounts (third signer is a custodian), and call out honest security boundaries: buyer risk after release with no arbiter, asset issuer controls (freeze/clawback), and ~7-day default RPC event retention.

## Open Questions

1. Should an optional arbiter extension be standardized separately?
2. Should contracts support multiple tokens per deployment or stay single-token?
3. How should contract (`C...`) and Protocol 30 (`W...`) addresses be handled as payers?
4. How should muxed (`M...`) buyer addresses be handled for refunds and reclaims?

Feedback on the interface, event layout, invariants, and wallet UX guidance is welcome before considering a formal draft PR.
