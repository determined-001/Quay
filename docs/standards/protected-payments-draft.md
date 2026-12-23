## Preamble

```
SEP: To Be Assigned
Title: Protected and Refundable Merchant Payments
Author: (Pending maintainer attribution)
Status: Draft
Created: 2026-12-22
Discussion: (To be added after posting to stellar/stellar-protocol discussions)
Version: v0.0.1
```

> **Note:** This draft is **not** accepted, endorsed, or numbered by the Stellar Ecosystem Proposal process. It is prepared for pre-SEP community discussion.

## Simple Summary

A minimal Soroban contract interface and event schema for non-custodial protected merchant payments where a buyer's token payment is held until the seller accepts, refunded back to the paying address, reclaimed by anyone after an accept deadline, confirmed early by the buyer, or released to the seller after a release window.

## Motivation

SEP-7 lets a merchant request a payment or transaction signature, and SEP-41 defines the fungible token interface, but neither gives wallets or explorers a shared vocabulary for:

- showing a buyer that a payment can be refunded only back to their paying address,
- showing clear deadlines for seller acceptance and automatic release,
- letting anyone trigger a reclaim or release without a third-party keeper key, and
- indexing a seller's factual on-chain history across wallets and storefronts.

## Abstract

This proposal specifies an immutable, admin-free Soroban escrow contract interface (`pay`, `accept`, `refund`, `reclaim`, `confirm`, `release`, `get_order`, `config`), its five-state lifecycle, its required security invariants, a standardized `(symbol, seller, order_id)` event layout, wallet display guidance, and a SEP-7 `tx` URI example for invoking `pay`.

## Specification

### Contract Interface

#### Constructor (Required)

- `__constructor(env, token: Address, max_amount: i128, min_accept_secs: u64, max_accept_secs: u64, min_release_secs: u64, max_release_secs: u64)`
  - Sets immutable configuration once. No admin, owner, upgrade, pause, or sweep function is permitted.

#### Entry Points (Required)

- `pay(env, buyer: Address, seller: Address, order_id: BytesN<32>, amount: i128, accept_secs: u64, release_secs: u64) -> Result<(), Error>`
  - Auth: `buyer.require_auth()`.
  - Preconditions: `0 < amount <= max_amount`, windows within configured bounds, `buyer != seller`, neither equals contract address, `order_id` unused.
  - Transfers `amount` of the configured token from `buyer` into the contract and saves the order in `Held`.
- `accept(env, order_id: BytesN<32>) -> Result<(), Error>`
  - Auth: `order.seller.require_auth()`.
  - Preconditions: state is `Held`, `now <= accept_deadline`.
  - Transitions to `Accepted` and sets `release_at = now + release_secs`.
- `refund(env, order_id: BytesN<32>, amount: i128) -> Result<(), Error>`
  - Auth: `order.seller.require_auth()`.
  - Preconditions: state is `Held` or `Accepted`, `0 < amount <= order.remaining`.
  - Transfers `amount` back to stored `order.buyer`; transitions to `Refunded` when `remaining == 0`.
- `reclaim(env, order_id: BytesN<32>) -> Result<(), Error>`
  - Auth: none (permissionless).
  - Preconditions: state is `Held`, `now > accept_deadline`.
  - Transfers `order.remaining` to stored `order.buyer` and transitions to `Reclaimed`.
- `confirm(env, order_id: BytesN<32>) -> Result<(), Error>`
  - Auth: `order.buyer.require_auth()`.
  - Preconditions: state is `Accepted`.
  - Transfers `order.remaining` to stored `order.seller` and transitions to `Released`.
- `release(env, order_id: BytesN<32>) -> Result<(), Error>`
  - Auth: none (permissionless).
  - Preconditions: state is `Accepted`, `now >= release_at`.
  - Transfers `order.remaining` to stored `order.seller` and transitions to `Released`.

#### Read Methods (Required)

- `get_order(env, order_id: BytesN<32>) -> Result<Order, Error>`
- `config(env) -> Config`

### State Machine

- Initial state: `Held`
- `Held` → `Held` (partial refund), `Accepted`, `Refunded`, `Reclaimed`
- `Accepted` → `Accepted` (partial refund), `Refunded`, `Released`
- Terminal states: `Refunded`, `Reclaimed`, `Released`

### Required Invariants

1. No function moves funds except to the stored `seller` after `Accepted`, or back to the stored `buyer` via `refund` or `reclaim`.
2. No admin, owner, upgrade, pause, or sweep entry point exists.
3. Configuration (`token`, `max_amount`, window bounds) is immutable after construction.
4. For every order, `amount == remaining + refunded + released + reclaimed` in integer token units.

### Events

Every state-changing call emits a Soroban event with topics:

`(symbol, seller, order_id)`

where `symbol` is one of `paid`, `accepted`, `refunded`, `reclaimed`, `confirmed`, or `released`.

Indexers derive per-seller factual counts by grouping events by `(seller, order_id)`, deduplicating by event ID, and counting orders (not raw events) for refunds. Only orders matched to a storefront's own prepared order IDs should be counted to avoid spam from direct contract payments.

### Wallet Display Guidance

Before signing `pay`, wallets SHOULD display:

- The asset and exact amount.
- That funds are held by a contract (naming the contract address), not directly by the seller.
- The accept deadline and release window in the user's local time zone.
- That refunds and reclaims can only return funds to the paying address.
- Who can act next (`accept` by seller, `confirm` by buyer, `reclaim`/`release` by anyone after their deadlines).

### SEP-7 `tx` URI Example

```text
web+stellar:tx?xdr=<BASE64_UNSIGNED_INVOKE_HOST_FUNCTION_XDR>&network_passphrase=Test%20SDF%20Network%20%3B%20September%202015
```

Wallets decode the envelope, verify the single `InvokeHostFunction` targets the declared contract and `pay` function, and render the parameters above before prompting for a signature.

## Design Rationale

- **Why not classic claimable balances?** Claimable balances can express a time-locked reclaim back to the buyer, but they cannot express a seller `accept` step or partial refunds against a single balance.
- **Why not a multisig escrow account?** A 2-of-3 multisig account requires a third signer (arbiter/operator), which introduces a custodian and regulatory exposure that non-custodial payment tools aim to avoid.

## Security Concerns

- **Buyer risk after release with no arbiter:** Once funds are released (by buyer `confirm` or from `release_at`), no key can reverse the transfer. Wallets and checkouts must state plainly that there is no dispute resolution.
- **Token issuer controls:** Freeze, authorization, and clawback flags on the underlying asset apply to the contract's balance just as they do to any account.
- **RPC event retention:** Standard Soroban RPC nodes retain events for roughly 7 days (`getEvents` retention window). Indexers must persist their own event history and track gaps explicitly.

## Open Questions

1. Should an optional, opt-in arbiter extension be standardized separately?
2. Should a single contract instance support multiple tokens, or remain one-token-per-deployment?
3. How should contract (`C...`) and Protocol 30 (`W...`) addresses be represented as payers?
4. How should muxed (`M...`) buyer addresses be handled when recording refunds and reclaims?

## Changelog

- `v0.0.1` (2026-12-22): Initial draft for community discussion.
