# Architecture

How the pieces connect — where to look before you touch `container.ts`.

The README explains *why* the boundaries exist (off-ramp custody, ports-and-adapters).
This document is the map: the package graph, the three ports and their implementations,
the flows through them, the status machine, and the decisions that shaped all of it.

---

## Package graph

```mermaid
graph LR
  subgraph packages
    core["@checkout/core<br/>(domain — no chain SDK)"]
    stellar["@checkout/stellar<br/>(RailPort + WatcherPort)"]
    offramp["@checkout/offramp<br/>(OffRampPort)"]
    soroban["@checkout/soroban<br/>(quay-protect client bindings)"]
  end
  subgraph apps
    api["@checkout/api<br/>(Hono + Drizzle + worker)"]
    web["@checkout/web<br/>(Next.js dashboard + checkout)"]
  end
  contract["quay-protect contract<br/>(Soroban escrow, no admin)"]
  rpc["Soroban RPC"]
  wallet["Browser wallet"]

  stellar --> core
  offramp --> core
  soroban --> core
  api --> core
  api --> stellar
  api --> offramp
  api --> soroban
  api --> rpc
  web --> core
  wallet --> contract

  style core fill:#2d6a4f,color:#fff
```

- **`packages/core`** — the domain. Entities (`PaymentLink`, `Seller`, `Webhook`), the
  status machine (`domain/status.ts`), fixed-point money math (`domain/money.ts`, stroops
  as `BigInt`, never floats), the pure payment matcher (`matching/match-payment.ts`), the
  SEP-7 URI builder (`sep7/build-uri.ts`), zod request schemas (`schemas.ts`), and —
  critically — the **port interfaces** (`ports/index.ts`): `RailPort`, `WatcherPort`,
  `OffRampPort`, plus the repository ports (`LinkRepository`,
  `SellerRepository`, `WebhookRepository`, `WatcherStateRepository`).
- **`packages/stellar`** — implements `RailPort` (`StellarRail`, builds SEP-7 pay URIs)
  and `WatcherPort` (`HorizonWatcher`, polls Horizon for payments and normalizes them;
  `StreamingHorizonWatcher`, the opt-in `WATCH_MODE=stream` variant over Horizon's SSE feed).
- **[`packages/offramp`](../packages/offramp/README.md)** — implements `OffRampPort` three
  times: `MockAnchorOffRamp` (offline, fake FX rate, no money moves — the default for local
  development), `TestAnchorOffRamp` (real SEP-10 → SEP-38 → SEP-6, against
  `testanchor.stellar.org` or a production anchor via `OFFRAMP=anchor`) and `DisabledOffRamp`
  (`OFFRAMP=none`: no cash-out leg, every method throws `OffRampDisabledError`, which the
  routes translate to 501). The SEP-24 adapter (`AnchorOffRamp`, `anchor.ts`) also
  implements the port; for a real anchor `createOffRamp()` wraps both it and `TestAnchorOffRamp` in
  `SelectingOffRamp` (`select.ts`), which picks SEP-6 or SEP-24 per anchor (`OFFRAMP_PROTOCOL`, default
  `auto`: SEP-6 when the anchor's stellar.toml declares `TRANSFER_SERVER`, else SEP-24). Nothing under
  `src/` here holds a keypair any more (#207): the old SEP-10 client moved to `test/sep10.ts` as a
  test-only reference, and the SEP-24 adapter (`anchor.ts`) no longer signs a payment or a challenge — it
  uses the seller's session JWT from `anchor-session.ts` (`SellerAnchorAuth`), which verifies and
  relays a challenge for the seller's own wallet to sign.
- **`apps/api`** — the composition root. `services/container.ts` wires one `RailPort` +
  one `WatcherPort` + one `OffRampPort` + the Drizzle repositories into `LinkService` and
  `WatcherLoop`, then Hono routes call `LinkService`. This is the *only* place all three
  ports get instantiated together — which is exactly why reading it feels like reading the
  whole system, and exactly why this doc exists so you don't have to.
- **`packages/soroban`** (`@checkout/soroban`) — generated TypeScript bindings for `quay-protect`, an event reader and an order reader. Transaction builders are planned (`#642`).
- **`quay-protect` contract** (`contracts/quay-protect/`, deployed on testnet, not audited) — immutable, admin-free Soroban contract holding protected USDC payments until seller accept, refund, reclaim, confirm, or release.
- **`apps/web`** — depends only on `@checkout/core` (for shared types) and the API's HTTP
  surface (`lib/api.ts`). It never touches `packages/stellar` or `packages/offramp` — the
  dashboard and checkout page are thin clients over `docs/API.md`.

### The rule: the domain never imports a chain SDK

`packages/core` has zero dependencies on `@stellar/stellar-sdk`, `node:*` I/O modules, either
adapter package, or `@checkout/soroban` (the generated contract bindings, which import the
Stellar SDK). Chain-specific behavior (building a Stellar transaction, polling
Horizon, talking to an anchor's SEP endpoints) lives behind `RailPort` / `WatcherPort` /
`OffRampPort` in the adapter packages. The domain only ever sees the port's plain-data
shapes (`PaymentRequest`, `NormalizedPayment`, `OffRampQuote`, `OffRampJob`).

**Enforcement:** this isn't just a convention — `scripts/check-domain-boundary.mjs` walks
`packages/core/src` and fails if any file imports `@stellar/*`, any `node:*` module, either
adapter package (`@checkout/stellar`, `@checkout/offramp`) or `@checkout/soroban`. It
counts every form: `import … from`, a re-export (`export … from`), a bare `import "x"` and a
dynamic `import("x")`. `packages/core/test/exports.test.ts` pins the names the API and web
import, so a change to `index.ts` cannot drop one. It runs in CI (`pnpm docs:check-domain-boundary`, see `ci.yml`), so
a PR that violates the boundary fails the build, not just code review.

The non-custodial rule — the server never signs for a seller — has its own guard.
`scripts/check-no-server-signing.mjs` walks `apps/api/src` and `packages/offramp/src` and
fails if any file calls `.sign(`, turns a seed into a signer with `Keypair.fromSecret(`, or
builds a server-signed SEP-10 challenge with `WebAuth.buildChallengeTx(`. The files allowed
to do the last two are named, with a reason each, in the script's `ALLOWLIST`:
`services/challenge.ts` (Quay's own login challenge, signed by a key that holds no funds)
and `services/seller-wallet.ts` (config validation). It runs in CI
(`pnpm check:no-server-signing`) next to the boundary check.

---

## The ports

| Port | Method(s) | Implementation today | What it hides |
| --- | --- | --- | --- |
| `RailPort` | `buildRequest()`, `isValidDestination()` | `StellarRail` (`packages/stellar`) | How a payer is asked to pay — SEP-7 URI today, could be an EVM calldata blob or a Lightning invoice for a different chain. |
| `WatcherPort` | `latestCursor()`, `fetchSince()` | `HorizonWatcher` (polling, default) or `StreamingHorizonWatcher` (`WATCH_MODE=stream`, Horizon SSE) (`packages/stellar`) | How incoming payments are observed — both Horizon implementations satisfy the same interface with no change to `WatcherLoop`, and so would a different chain's event log. |
| `OffRampPort` | `quote()`, `initiate()`, `status()` | `MockAnchorOffRamp` (offline demo), `SelectingOffRamp` (real anchors: routes to `TestAnchorOffRamp` SEP-10→38→6 or `AnchorOffRamp` SEP-24 per anchor) or `DisabledOffRamp` (`OFFRAMP=none`, payments only) (`packages/offramp`) | How a seller's stablecoin becomes local currency — the actual anchor protocol conversation. Also wrapped by `CircuitBreakerOffRamp` (`apps/api/src/services/circuit-breaker.ts`) so a down anchor can't be hammered by every cash-out poll. |

All three are consumed only by `apps/api` (`LinkService`, `WatcherLoop`, `startCashOutPoller`)
— `packages/core`'s domain logic (the matcher, the status machine) takes their *output*
(`NormalizedPayment`, `MatchOutcome`) as plain arguments, never the ports themselves.

---

## Flows

### 1. Link creation

```mermaid
sequenceDiagram
  participant Seller
  participant Web as apps/web (dashboard)
  participant API as apps/api (POST /links)
  participant LS as LinkService
  participant Rail as StellarRail (RailPort)
  participant DB as LinkRepository (Drizzle)

  Seller->>Web: fill title + amount + asset
  Web->>API: POST /links (authenticated seller)
  API->>LS: createLink(seller.id, body)
  LS->>DB: sellers.findById(sellerId)
  LS->>LS: resolveAsset(), normalizeAmount()
  LS->>DB: links.create({ id, reference, destination: seller.wallet, ... })
  LS->>Rail: buildRequest({ destination, amount, asset, reference })
  Rail-->>LS: PaymentRequest { uri: "web+stellar:pay?...", memo }
  LS-->>API: { link, request }
  API-->>Web: 201 { link, request }
  Web-->>Seller: QR code / wallet deep-link for request.uri
```

The `reference` becomes the on-chain `MEMO_TEXT` — it's the only thing correlating a
future payment back to this link, so `RailPort.buildRequest` always embeds it.

### 2. Payment detection and matching

```mermaid
sequenceDiagram
  participant Buyer
  participant Horizon
  participant Watcher as HorizonWatcher (WatcherPort)
  participant Loop as WatcherLoop
  participant Matcher as matchPayment() (pure, packages/core)
  participant LS as LinkService
  participant Hooks as WebhookSender

  Buyer->>Horizon: pays destination with memo=reference
  loop every WATCH_POLL_MS
    Loop->>Loop: links.activeDestinations()
    Loop->>Watcher: fetchSince(account, cursor)
    Watcher->>Horizon: GET /accounts/{account}/payments?cursor=...
    Horizon-->>Watcher: raw payment records
    Watcher-->>Loop: NormalizedPayment[]
    Loop->>Matcher: matchPayment(payment, findLinkByReference)
    Matcher-->>Loop: MatchOutcome (paid | underpaid | asset_mismatch | no_memo | unknown_reference)
    alt paid or underpaid
      Loop->>LS: applyMatch(payment, outcome)
      LS->>LS: canTransition() guard, then links.save()
      LS->>Hooks: fireWebhook("link.paid" | "link.underpaid")
    end
    Loop->>Loop: state.markProcessed(txHash, operationId), state.setCursor(account, lastToken)
  end
```

Idempotency is layered on purpose: the persisted **cursor** avoids refetching old
operations, the **processed-tx ledger** guards the crash window before a cursor is saved,
and the domain's `canTransition()` guard means a duplicate payment can never double-apply
even if both of the above somehow let it through. The processed-tx ledger keys on
`(txHash, operationId)`, not `txHash` alone — a transaction can carry more than one
payment operation, and each dedupes independently (issue 4.11).

### 3. Cash-out — SEP-10 → SEP-38 → SEP-6 (`TestAnchorOffRamp`, the SEP-6 arm of `SelectingOffRamp`)

For security boundaries, attack paths and the failure branches of this flow, see the [seller-signed anchor threat model](THREAT-MODEL.md).

The anchor's customer is always the **seller**, identified by their own wallet.
Every signature that moves value is the seller's: their wallet signs the
anchor's SEP-10 challenge (once, ahead of time) and the USDC transfer that funds
the withdrawal. The server holds no key that can move a seller's funds. With
`ANCHOR_CLIENT_DOMAIN` on it adds one signature of its own, a SEP-10
`client_domain` co-signature on the sequence-0 challenge, so anchors can
attribute the seller to Quay; a sequence-0 transaction cannot be submitted, so
that key cannot move anything (see `apps/api/src/services/client-domain-signer.ts`
and `scripts/check-no-server-signing.mjs`). `SellerAnchorAuth`
(`packages/offramp/src/anchor-session.ts`) verifies and relays the challenge and
keeps the resulting JWT per seller in `anchor_sessions`, encrypted at rest.
Sensitive seller payout fields (`sellers.payout_fields_encrypted`) and SEP-12
KYC records (`seller_kyc.fields_encrypted`) are likewise encrypted at rest using
AES-256-GCM via `KYC_ENCRYPTION_KEY`.

**KYC status push (SEP-12 callback).** KYC status is otherwise only learned by polling `GET /customer`. After a
seller submits KYC, `TestAnchorKyc` registers `<public origin>/anchor-callbacks/sep12/<anchor>/<token>` with the anchor
(`PUT /customer/callback`) using the seller's own anchor session, and stores only the token's hash on the
`seller_kyc` row. The anchor's POST is accepted by `apps/api/src/routes/anchor-callbacks.ts` only after the token
resolves to a record *for that anchor*, the signature verifies against that anchor's `SIGNING_KEY`
(`packages/offramp/src/sep12-callback.ts`) and the body's customer id matches. The stellar.toml is fetched only for an
anchor Quay itself registered with, never for a domain taken from the request.

```mermaid
sequenceDiagram
  participant Wallet as Seller's wallet (browser)
  participant API as apps/api
  participant Auth as SellerAnchorAuth
  participant LS as LinkService
  participant Anchor as TestAnchorOffRamp (OffRampPort)
  participant Testanchor as anchor (SEP-10/12/38/6)

  Note over Wallet,Testanchor: Once per seller (dashboard → Connect to anchor)
  Wallet->>API: POST /seller/anchor-auth/challenge
  API->>Auth: challenge({ sellerId, account: seller.wallet })
  Auth->>Testanchor: GET /auth?account=seller.wallet (+ &client_domain=quay when enabled)
  Auth->>Auth: readChallengeTx: anchor SIGNING_KEY, our network, this account, client_domain op
  API-->>Wallet: challenge XDR
  Wallet->>Wallet: sign (never submitted)
  Wallet->>API: POST /seller/anchor-auth { transaction }
  API->>Auth: complete(customer, signed)
  Auth->>Auth: sign client_domain (Quay's SIGNING_KEY; seq-0 challenge only)
  Auth->>Testanchor: POST /auth { transaction + Quay signature }
  Testanchor-->>Auth: { token } (sub = seller.wallet)
  Auth->>Auth: anchor_sessions.save(sellerId, token encrypted)

  Note over Wallet,Testanchor: Cash-out
  Wallet->>API: POST /links/:id/cash-out { targetCurrency, payoutFields }
  API->>LS: triggerCashOut(linkId, body)
  LS->>Anchor: kyc.status(customer) → must be ACCEPTED
  LS->>Anchor: quote({ ..., customer })
  Anchor->>Testanchor: POST /sep38/quote (seller's JWT)
  LS->>Anchor: initiate({ linkId, quoteId, payout, customer })
  Anchor->>Testanchor: GET /sep6/withdraw?account=seller.wallet (seller's JWT)
  Testanchor-->>Anchor: { id, account_id, memo_type, memo }
  Anchor-->>LS: { kind: "transfer", jobId, transfer }
  API-->>Wallet: { job, transfer }
  Wallet->>Wallet: build + sign payment to account_id with memo
  Wallet->>Testanchor: submit to Horizon (from the seller's account)

  loop cash-out poller (startCashOutPoller)
    LS->>Anchor: status(jobId)  // job row carries sellerId + account
    Anchor->>Testanchor: GET /sep6/transaction?id=jobId (seller's JWT)
    alt settled
      LS->>LS: link.status = "offramp_settled", fireWebhook("offramp.settled")
    else failed
      LS->>LS: link.status = "offramp_failed", fireWebhook("offramp.failed")
    end
  end
```

If `/sep6/withdraw` came back without `account_id` (SEP-6 allows this while the
anchor is still reviewing), `initiate()` returns `kind: "fields"` and the modal
tells the seller the send step will follow. The poller keeps reading
`/sep6/transaction`; when the status reaches `pending_user_transfer_start` it
carries `withdraw_anchor_account`, `withdraw_memo`, `withdraw_memo_type` and
`amount_in`, and `status()` returns them as `OffRampJob.transfer`. They are
stored on the job row (`offramp_jobs.transfer_json`; the sold asset and amount
are in `sell_asset_code`, `sell_asset_issuer`, `sell_amount`) and the first
appearance logs `cashout.transfer_required` (without the memo). An unknown
`withdraw_memo_type` is rejected rather than guessed. Quay only relays the
instructions; the seller's wallet still signs and sends.

A seller with no live anchor session gets `403 anchor_auth_required` (and the
circuit breaker does not count it — it says nothing about the anchor's health).

Every `CircuitBreakerOffRamp` call is instrumented (`anchor_calls_total`,
`anchor_call_duration_seconds` — see `docs/API.md#get-metrics`) and trips open after 3
consecutive failures, so a down anchor gets a 30s cooldown instead of being hit by every
poll tick.

### 4. Cash-out — SEP-24 interactive variant (chosen per anchor by `SelectingOffRamp`)

```mermaid
sequenceDiagram
  participant Seller
  participant API as apps/api
  participant LS as LinkService
  participant Anchor as AnchorOffRamp (SEP-24)
  participant Dashboard
  participant AnchorUI as Anchor's interactive KYC/bank-details UI

  Seller->>API: POST /links/:id/cash-out
  API->>LS: triggerCashOut(...)
  LS->>Anchor: initiate(...)
  Anchor-->>LS: OffRampInitiation { kind: "interactive", jobId, url }
  LS-->>API: job (OffRampInitiation is a discriminated union: fields | interactive | transfer)
  API-->>Dashboard: { kind: "interactive", url }
  Dashboard->>AnchorUI: open url in a popup
  Seller->>AnchorUI: complete KYC / bank details in the anchor's own UI
  AnchorUI-->>Anchor: webhook / redirect on completion
  loop cash-out poller
    LS->>Anchor: status(jobId)
    Anchor-->>LS: OffRampJob { status }
  end
```

**Built.** The `{ kind: "interactive"; jobId; url }` arm of `OffRampInitiation`
(`packages/core/src/ports/index.ts`), the SEP-24 client (`packages/offramp/src/sep24.ts`)
and the `AnchorOffRamp` adapter that uses it (`packages/offramp/src/anchor.ts`, running on
the seller's own anchor session, no server key), the API's `interactiveUrl` field on
`POST /links/:id/cash-out` (`apps/api/src/routes/links.ts`), and the dashboard's popup
handling in `CashOutModal`. SEP-24 form prefill sends only fields the seller consented to share
with that anchor (`/seller/kyc/prefill-consent`, see `docs/API.md`), and each read is recorded in the
PII audit log.

**Selection.** `SelectingOffRamp` (`packages/offramp/src/select.ts`) is wired by `createOffRamp()` in
`apps/api/src/services/container.ts` for every real anchor. New work (`quote`, `initiate`) follows the
anchor's `protocol` setting (`OFFRAMP_PROTOCOL` seeds it; `auto` reads the anchor's SEP-1 declaration and
prefers SEP-6), while `status()` follows the job (a SEP-24 job id carries a `#sep24` marker on its stored
`anchor`), so flipping the preference never strands an in-flight withdrawal. See
[`docs/decisions/0001-sep6-vs-sep24.md`](decisions/0001-sep6-vs-sep24.md).

---

### 5. Protected payment

The contract, the event watcher and the read side exist. The prepare and submit steps below are planned: the API has no route for them yet.

Quay never signs a protected payment call: the API builds and simulates an unsigned Soroban transaction, and the buyer's or seller's wallet signs it directly.

```mermaid
sequenceDiagram
  participant Buyer as Buyer Wallet
  participant Web as @checkout/web
  participant API as @checkout/api
  participant RPC as Soroban RPC
  participant Contract as quay-protect
  participant Seller as Seller Wallet

  Buyer->>Web: Click "Pay protected"
  Web->>API: Prepare pay call
  API->>RPC: Simulate unsigned pay()
  RPC-->>API: Simulation + resource fee
  API-->>Web: Unsigned XDR
  Web->>Buyer: Request signature
  Buyer-->>Web: Signed XDR (only signer)
  Web->>API: Submit signed XDR
  API->>RPC: Broadcast tx
  RPC->>Contract: Execute pay() — state: Held
  RPC-->>API: paid event (watcher cursor)

  Seller->>Web: Accept order
  Web->>API: Prepare accept()
  API-->>Web: Unsigned XDR
  Seller-->>Web: Signed XDR (only signer)
  Web->>API: Submit signed XDR
  API->>RPC: Broadcast tx -> state: Accepted

  alt Buyer confirms early or release window elapses
    Buyer->>Contract: confirm() (buyer signs) OR release() (permissionless)
    Contract-->>Seller: Transfer remaining USDC -> state: Released
  else Accept deadline passes with no accept
    Buyer->>Contract: reclaim() (permissionless, no signer key required)
    Contract-->>Buyer: Transfer remaining USDC -> state: Reclaimed
  end
```

---

## State diagram — `LINK_STATUSES` / `TRANSITIONS`

Generated from `TRANSITIONS` in `packages/core/src/domain/status.ts` by
`scripts/gen-status-diagram.mjs` — **do not hand-edit the diagram below.** Run
`pnpm docs:status-diagram` after changing `TRANSITIONS` and paste the new output here;
`pnpm docs:check-status-diagram` (wired into CI) fails the build if `status.ts` and
`docs/generated/status-diagram.mmd` disagree, so this can't silently drift.

```mermaid
stateDiagram-v2
  [*] --> active
  active --> paid
  active --> underpaid
  active --> expired
  active --> cancelled
  underpaid --> paid
  underpaid --> underpaid
  underpaid --> expired
  underpaid --> cancelled
  paid --> offramp_pending
  offramp_pending --> offramp_settled
  offramp_pending --> offramp_failed
  offramp_failed --> offramp_pending
  offramp_settled --> [*]
  expired --> [*]
  cancelled --> [*]
```

Note the CI check only catches drift between `status.ts` and the `.mmd` file — it can't
verify you also updated *this* pasted copy. If you touch `TRANSITIONS`, update both.

The cash-out sub-state is **not** part of this diagram. While a link is `offramp_pending`,
`link.offrampStatus` (typed `OffRampLinkStatus`) says what the anchor is waiting for:
`awaiting_transfer` (the seller has not yet sent the USDC leg; SEP-6 `pending_user_transfer_start`
or `incomplete`), `pending` (the anchor has it and is paying out), then `settled` or `failed`.
`pollCashOuts()` refreshes it on every poll, not only on a terminal state, and the dashboard pill,
the link timeline and the CSV export (`offramp_status`) all read it. No extra link transition is needed.

### Protected order states

Generated from `PROTECTED_ORDER_TRANSITIONS` in `packages/core/src/domain/protected-order.ts`
into `docs/generated/protected-order-diagram.mmd` by `scripts/gen-status-diagram.mjs`:

```mermaid
stateDiagram-v2
  [*] --> held
  held --> held
  held --> accepted
  held --> refunded
  held --> reclaimed
  accepted --> accepted
  accepted --> refunded
  accepted --> released
  refunded --> [*]
  reclaimed --> [*]
  released --> [*]
```

- `held --> held` is a partial refund while the order is still awaiting seller acceptance.
- `accepted --> accepted` is a partial refund after the seller has accepted the order.
- There is no dispute state: v1 has no arbiter.

---

## How to add a new chain / anchor / rail

The seam you need depends on what's actually changing:

**A new settlement chain** (e.g. an EVM chain instead of Stellar):
1. Implement `RailPort` (`buildRequest`, `isValidDestination`) for the new chain's
   payment-request format in a new `packages/<chain>` package.
2. Implement `WatcherPort` (`latestCursor`, `fetchSince`) against that chain's equivalent
   of Horizon — a JSON-RPC log poller, a block explorer API, whatever's available.
   `fetchSince` must return `NormalizedPayment[]` — same shape, chain-agnostic.
3. Wire both into `createContainer()` in `apps/api/src/services/container.ts` in place of
   `StellarRail` / `HorizonWatcher`. Nothing in `packages/core`, `LinkService`, or
   `WatcherLoop` changes — that's the point of the port.

**A new off-ramp anchor** (e.g. a licensed Nigerian anchor instead of the testnet sandbox):
1. Implement `OffRampPort` (`quote`, `initiate`, `status`) in a new file under
   `packages/offramp/src/`. `packages/offramp/src/testanchor.ts` is the reference shape —
   fork it. Its own header comment explains why it picked SEP-6 over SEP-24 (see
   Decisions, below) and what would need to change to support SEP-24 instead.
2. Swap it in via `createOffRamp()` in `container.ts` (currently returns `DisabledOffRamp`
   for `OFFRAMP=none`, `MockAnchorOffRamp` when no anchor is wired, and a `SelectingOffRamp`
   over `TestAnchorOffRamp` (SEP-6) and `AnchorOffRamp` (SEP-24) otherwise — add a case for the new adapter).
3. **Validate the anchor will actually onboard and pay out before building further.**
   See the README's "Before you go live" section — this is the step every anchor
   integration actually lives or dies on, not the adapter code.

**A second anchor that speaks the same SEPs** needs no code: add a row to the `anchors`
table (`node scripts/anchors.mjs add`). `AnchorRegistry` (`apps/api/src/services/anchor-registry.ts`)
builds that anchor's discovery, per-seller auth, KYC and circuit-broken off-ramp once, picks
the anchor for a cash-out by payout currency and the anchor for a poll by the job's stored
`anchor`, and keeps polling a disabled anchor's jobs.

**A new rail variant on the same chain** (e.g. a different memo scheme, or SEP-31 direct
send instead of a payment link): usually doesn't need a new port at all — check whether
`RailPort`/`OffRampPort`'s existing method shapes already cover it before adding one.

---

## Decisions

**Why an escrow contract (`quay-protect`) after removing the attestation contract.** The attestation contract removed in `#191` (`fde65667`) restated facts the classic ledger already held; `quay-protect` enforces rules the classic ledger cannot (admin-free escrow with accept deadline, partial refunds, and permissionless reclaim). It ships off by default, capped at 50 USDC on mainnet, and **not yet audited**, and waits on the owner's legal review before mainnet enablement. See [docs/decisions/0003-escrow-contract-after-attestation.md](./decisions/0003-escrow-contract-after-attestation.md).

**Why polling is the default watcher.** `HorizonWatcher` polls
(`WATCH_POLL_MS`, default 6s) instead of subscribing to Horizon's SSE stream. Polling is
restart-safe by construction — the persisted cursor means a crashed process picks up
exactly where it left off, with no reconnect/backoff/dedup logic to get subtly wrong.
`WatcherPort`'s interface (`latestCursor` + `fetchSince(account, cursor)`) doesn't assume
polling, and a streaming implementation now exists: `StreamingHorizonWatcher`, selected with
`WATCH_MODE=stream`, keeps one SSE subscription per watched account and buffers events for
`fetchSince`. It stays opt-in; reach for it once the per-account poll loop stops scaling
(see item 4 of the README's "Before you go live").

**Why `seller_initiated` off-ramp mode only, never `inline`.** `OffRampPort.mode` already
models both, but `inline` (value routed through the anchor mid-flight, seller receives
local currency directly) is what makes this a money-transmission business — custody
crosses from "seller's own wallet" to "in flight through us." `seller_initiated` keeps
custody at the edges: the seller already holds the stablecoin, and cash-out is a separate,
explicitly authorized action. Flip to `inline` only with a licensed anchor relationship and
a real compliance story — see the README's boundary note.

**Why SEP-6 is preferred, with SEP-24 as the per-anchor alternative.** Both protocols are
supported — `OffRampInitiation`'s `interactive` arm, the API's `interactiveUrl`, and the dashboard's
popup handling all exist — and `SelectingOffRamp` chooses the protocol per anchor from its
SEP-1 capabilities, preferring SEP-6 when both are declared (`OFFRAMP_PROTOCOL=auto`; `sep6` or
`sep24` force one). The full trade-offs and the decision live in
[`docs/decisions/0001-sep6-vs-sep24.md`](decisions/0001-sep6-vs-sep24.md).
Since #207 the SEP-24 adapter (`AnchorOffRamp`) holds no key: it runs
every anchor call with the seller's own session JWT and returns the send leg as transfer
instructions for the seller's wallet to sign.

**Why path-payment settlement is parked** (decided 2026-07-18, see `MAINTAINER.md`).
Evaluated settling sellers in NGNC on-chain via Stellar path payments (buyer pays USDC,
seller receives NGNC directly, no anchor call in the checkout path at all). Ran a liquidity
check against mainnet Horizon's `/paths/strict-receive` (NGNC issuer from ngnc.online,
USDC Circle issuer):

| Destination | Best path | Implied rate | Verdict |
| --- | --- | --- | --- |
| ₦10,000 | 11.22 USDC | 891 NGN/USD | ~40%+ worse than the real rate (~1,500+) |
| ₦50,000 | 75.34 USDC | 664 NGN/USD | >100% worse |
| ₦500,000 | — | — | **no paths at all** |

The NGNC/USDC orderbook is effectively empty (one thin ask level, near-zero bids) — the DEX
can't carry real checkout volume. USDC settlement + anchor redemption (today's architecture)
stays the flagship path; a licensed anchor's SEP-24 adapter is the actual depth story.
Revisit path payments only after a real anchor relationship exists and *they* have a reason
to market-make the pair — this repo's off-ramp telemetry is the leverage for that ask.
