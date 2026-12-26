# Changelog

All notable changes to Quay that affect operators, integrators or merchants are
recorded here. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and releases will follow [Semantic Versioning](https://semver.org/) once the
first one is cut.

Quay has not cut a release yet: the repo has no git tags and the packages are at
`0.1.0`. Everything below is therefore under **Unreleased**, grouped from the
merged history of `dev`. The first release moves this section under a dated
version heading (see "Changelog and releases" in [`CONTRIBUTING.md`](./CONTRIBUTING.md)).

Bug fixes are also tracked, with their root cause and regression test, in
[`docs/FIXLOG.md`](./docs/FIXLOG.md). Only the ones that change behaviour an
operator or integrator can observe are repeated here.

## [Unreleased]

### Breaking changes

- **`POST /links/:id/submit` refuses a transaction that can outlive an expiring
  link** with `400 payment_outlives_link`. The checkout now builds its payments
  to end no later than the link does. **Upgrade:** if you build and sign the
  transaction yourself, set `timeBounds.maxTime` to no later than the link's
  `expiresAt`. Links without an expiry are unaffected.
- **Every seller is now their own customer at the anchor** (`fbd262f`). With
  `OFFRAMP=testanchor|anchor`, Quay no longer logs in to the anchor with one
  platform keypair. Previously every seller shared one Stellar account at the
  anchor, so one seller's SEP-12 KYC could overwrite another's and withdrawals
  ran as the platform.
  - Each seller must press **Connect to anchor** in the dashboard before KYC or
    cash-out. Their wallet signs the anchor's SEP-10 challenge in the browser;
    the resulting JWT is stored per seller (encrypted, table `anchor_sessions`)
    and never returned by the API.
  - `KycPort` and `OffRampPort` take an `AnchorCustomer { sellerId, account }`
    instead of using a shared account. KYC records and off-ramp jobs record the
    account they belong to, and are keyed by (seller, anchor). Legacy
    shared-account rows are never reused.
  - `DEFAULT_SELLER_SECRET` is no longer used to authenticate to the anchor.
  - Cash-out and KYC calls from a seller with no live anchor session fail with
    `403 anchor_auth_required` (the circuit breaker does not count it).
  - **Upgrade:** existing sellers reconnect once from the dashboard. Rows from
    the old shared account are reported and can be cleaned up with the legacy
    shared-account procedure in [`docs/RUNBOOK.md`](./docs/RUNBOOK.md).
- **The on-chain leg of a withdrawal is now signed by the seller**
  (`OffRampInitiation` kind `"transfer"`). `POST /links/:id/cash-out` can return
  a `transfer` object (`destination`, `amount`, `asset`, `memo`, `memoType`)
  instead of `interactiveUrl`; the dashboard builds the payment and the seller's
  wallet signs and submits it. Integrators that only handled `interactiveUrl`
  must handle `transfer` too. See [`docs/API.md`](./docs/API.md).
- **`OFFRAMP=none` now answers `501 offramp_disabled`** on the cash-out routes,
  and the unmounted, incorrect `GET /offramp/info` route was removed.

### New or changed environment variables

- `RESEND_API_KEY` and `ALERT_EMAIL_FROM` (both optional, set both or neither): email
  alerts for sellers.
- `OFFRAMP_INTEL_URL` (API), https only and unset by default. Required with
  `OFFRAMP_RATE_SOURCE=intel`.
- `REFUNDS_ENABLED` (API) and `NEXT_PUBLIC_REFUNDS_ENABLED` (web), both default
  **off** (`1` or `true` turns them on). Seller-signed refunds are being built
  over several PRs; while the flag is off every refund route answers
  `501 refunds_disabled` and the dashboard hides the refund UI. `main` keeps it
  off until the testnet end-to-end refund test passes (issue 5.46).

- `KYC_ENCRYPTION_KEY` is **required** whenever `OFFRAMP` is `testanchor` or
  `anchor` (the API refuses to boot without it). `KYC_ENCRYPTION_KEY_PREVIOUS`
  is optional, for key rotation.
- `OFFRAMP_TYPE` (optional): fallback SEP-6 withdrawal type, for example
  `bank_account`. testanchor lists more than one USDC withdrawal type and the
  adapter refuses to guess, so set it for testanchor.
- `ANCHOR_CLIENT_DOMAIN` (default `false`): ask the anchor for a SEP-10
  `client_domain` challenge and co-sign it so the anchor can attribute sellers
  to this deployment.
- `OFFRAMP_RATE_SOURCE`, `OFFRAMP_RATE`, `OFFRAMP_RATE_EXPIRES_AT`,
  `OFFRAMP_RATE_CURRENCY`, `OFFRAMP_RATE_SOURCE_ASSET`, `OFFRAMP_RATE_URL`,
  `OFFRAMP_RATE_JSON_PATH` (all optional): quote an anchor that has no SEP-38
  from a configured rate.
- `OFFRAMP_PROTOCOL` (`auto` default, `sep6`, `sep24`): which anchor protocol
  carries a withdrawal. `auto` uses SEP-6 when the anchor declares it, else
  SEP-24. Together with `ANCHOR_URL`, `ANCHOR_HOME_DOMAIN`, `OFFRAMP_TYPE` and
  `OFFRAMP_RATE_SOURCE` it only seeds the new `anchors` table on first boot.
- `ANCHOR_KYC_TYPE` and `ANCHOR_KYC_TYPE_ORGANIZATION` (optional): the SEP-12
  customer `type` sent to anchors that key their KYC requirements on it.
- `TELEMETRY_TOKEN` now also gates `GET /telemetry/pii-audit`.
- `OFFRAMP_INTERACTIVE_TIMEOUT_MS` (default 1 hour): how long a SEP-24 job may
  sit at `incomplete` before it is failed as abandoned.
- `REFUND_POLL_INTERVAL_MS` (default `15000`): how often the refund
  confirmation poller asks Horizon whether a submitted refund's transaction
  landed. The poller only runs when `REFUNDS_ENABLED` is on.
- `KYC_RETENTION_DAYS` (default 730) for the KYC and profile data retention
  purge; `SHUTDOWN_TIMEOUT_MS` (default 5000) now bounds graceful shutdown.
- `pnpm secrets:mainnet` no longer generates `DEFAULT_SELLER_*` keys.
- `STELLAR_NETWORK` is no longer read by the web app; the explorer follows
  `NEXT_PUBLIC_STELLAR_NETWORK`.
- `PATH_PAYMENTS_SOURCE_ASSETS` (default `native`) and `PATH_QUOTE_TTL_MS`
  (default `30000`, a whole number from `1000` to `300000`): which assets a
  buyer may be quoted in by `GET /links/:id/pay-options`, as a comma-separated
  list of `native` and `CODE:ISSUER`, and how long such a quote stands. A
  malformed value stops the API from booting.

The authoritative list is [`.env.example`](./.env.example); `pnpm
docs:check-env-docs` keeps it in step with the code.

### Added

- **`quay-protect-v2`, a contract for buyers on another chain** (testnet only, not
  audited, not used by the site yet). Refunds go back to the buyer's own chain
  through Circle, and an optional referee can split a disputed order between its
  buyer and its seller. See [its README](contracts/quay-protect-v2/README.md).
- **Protected payments, end to end in the browser** (off unless
  `PROTECTED_PAYMENTS_ENABLED` and `NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED` are
  on). A buyer pays a protected link from their wallet, follows the order on the
  same page, takes the money back if the seller does not accept in time, or
  confirms delivery. A seller accepts, refunds and collects from the dashboard's
  Protected view. On testnet the create form also offers windows of 1 and 10
  minutes. A protected link no longer shows the plain QR code, which would have
  paid the seller directly.
- **The public seller record shows totals only by default.** Transactions are listed
  only if the seller turns that on in Settings; until then the API leaves them out
  too (`403 transactions_private` on `/sellers/:address/record/:kind`). Orders the
  buyer confirmed are now counted apart from orders collected when the time ran out
  (`counts.confirmedByBuyer`). New: `GET` and `PUT /seller/settings`.
- **Receipts for protected payments.** `/r/:reference` now works from the moment the
  contract holds the money, and shows where every part of it went, with the
  transaction behind each step. Buyers reach it from the checkout, and can pay the
  seller early or go and take their money back from it ([#706](https://github.com/determined-001/Quay/issues/706)).
  `GET /r/:reference` gains `linkId`, `null` on an ordinary receipt. The page also
  tells a missing receipt from an API that is down, prints correctly from the dark
  theme, and shows dates in the reader's time zone.
- **Email alerts for sellers**, off unless `RESEND_API_KEY` and `ALERT_EMAIL_FROM` are
  set. A seller adds an address in Settings and confirms it with a code, then hears
  about new protected orders, accept deadlines, refunds, reclaims and payments. New:
  `/seller/alerts`, table `seller_alerts`. The privacy notice is now `2026.2`: it
  names the email provider.
- **The embedded checkout reports protected payments.** `quay:paid` now fires when
  the contract holds the money and carries `protection` (order id, state and accept
  deadline). Held is not settled: accept the order before the deadline.
- The Stellar package now detects protected-payment event cursors older than
  the RPC retention window, records the missing ledger range, and can replay
  archived contract events with the beta `queryEvents` method. It never skips
  directly to the latest ledger (issue #665).
- `DELETE /invoices/:id/client-data` (issue #616), only while `INVOICES_ENABLED` is on: erases
  the client's name, email and address from one invoice and keeps the accounting record.
- A shared Countdown component for accept and release deadlines ([#712](https://github.com/determined-001/Quay/issues/712), [#760](https://github.com/determined-001/Quay/pull/760)):
  it shows the label, time left (days/hours, or `m:ss` below an hour) and the
  absolute deadline with its time zone, and its polite screen-reader
  announcement is only on while urgent. The pure formatting helpers accept a
  deadline in ledger seconds and match the contract's exact-second boundaries.
  Protected payments are not yet wired up on `dev` (behind
  `PROTECTED_PAYMENTS_ENABLED`, off by default, when enabled).
- Protected-payment preflight helper in `@checkout/stellar` ([#668](https://github.com/determined-001/Quay/issues/668), [#753](https://github.com/determined-001/Quay/pull/753)):
  `preflightProtectedPay` checks buyer and seller accounts, USDC trustlines,
  buyer balance, XLM fee headroom, and self-payments before the buyer signs a
  protected pay call. Not yet wired into the checkout flow (protected payments
  will sit behind `PROTECTED_PAYMENTS_ENABLED`, off by default).
- Mainnet Soroban RPC provider decision and probe script ([#745](https://github.com/determined-001/Quay/issues/745), [#762](https://github.com/determined-001/Quay/pull/762)):
  adds `docs/decisions/0002-mainnet-soroban-rpc.md`, updates `docs/MAINNET.md`,
  and adds `scripts/rpc-provider-probe.mjs` to measure RPC health, event
  retention, latency, and `getEvents` support (with optional
  `RPC_PROBE_HEADER` auth header).
- `OFFRAMP_RATE_SOURCE=intel`: indicative cash-out quotes from Stellar Intel's
  rate comparison, for the anchor being cashed out through, with a fallback to
  the `static` or `http` settings. A market reference is labelled as one, and
  no payout figure is shown when Intel publishes no fee.
- `invoice.overdue` webhook (issue #562), only while `INVOICES_ENABLED` is on:
  when an issued invoice passes its due date unpaid, the seller's webhooks get
  one `invoice.overdue` event, queued like any link event and shown in the
  payment link's delivery history. It carries the invoice id, number, link id,
  total, amount paid, asset and due date, and no client name, email or address.
  It never fires for a draft, void or paid invoice, and a payment confirmed in
  the same watcher tick prevents it. Migration `0011` adds an index for the sweep
  to the `invoices` table. See [`docs/API.md`](./docs/API.md).
- Refund status on the link page and the receipt (issue #541), only while
  `REFUNDS_ENABLED` is on: `GET /links/:id/detail` returns the link's `refunds`,
  `GET /r/:reference` returns `refundedAmount` and the confirmed `refunds`
  (`amount` and `txHash` only), and the web shows a "Refunded" or "Part refunded"
  badge, refund events in the timeline and a "Refunded" line on the receipt.
- A submitted refund is now confirmed from the ledger (issue #538): the API
  polls Horizon for its transaction, marks it `confirmed` when the payment
  matches the prepared destination, asset, amount and memo, and marks it
  `failed` with Horizon's result code, `ledger_mismatch`, or
  `not_found_on_ledger` (after ten minutes) otherwise. Sellers no longer see a
  refund stay `submitted` forever.

- Widget: `Quay.open({ payWith: "link-asset" })`, or
  `data-quay-pay-with="link-asset"` on a button, hides the asset choice for that
  checkout (issue 5.49). The embed layout is tighter so the choice and the pay
  button fit 440x680.

- Checkout shows the buyer the other assets they could pay with when path
  payments are enabled (issue 5.47): the link asset first, then each quote with
  its "about" and "at most" figures and a countdown, re-quoting when the quote
  expires. **Choosing another asset is not payable yet**: paying with one says
  so and names the link asset to use instead, until the path payment itself is
  built (5.48). The QR code still pays in the link asset.

- The network a deployment settles on is now stated on the checkout masthead,
  the dashboard, the link detail header and the demo page: `Mainnet`, or
  `Testnet: no real money`. On mainnet the demo storefront keeps the product
  and the integration snippet but explains that the live widget needs a real
  payment link (with a link to the dashboard) instead of showing a dead button
  and a `pnpm demo:seed` hint. The landing links now say what `/demo` is.

- Seller anchor session routes under `/seller/anchor-auth`, and SEP-10
  `client_domain` co-signing (`b1fa907`).
- Seller-signed cash-out transfer step in the dashboard, a SEP-7 pay URI and QR
  for it, resuming an unsent transfer after the modal closes, and SEP-24
  `pending_user_transfer_start` returned as non-custodial transfer instructions.
- Cash-out split into quote, confirm and initiate steps in the dashboard; SEP-38
  quotes now return target-per-source rates, and SEP-24 `/info` fees and limits
  appear in the quote.
- SEP-12: binary fields (multipart), callback URL for status push updates
  (`POST /anchor-callbacks/sep12/:anchorDomain/:token`), cached short-TTL
  `GET /seller/kyc`, and per-anchor KYC disclosure view.
- Reusable seller profile (`seller_profile`, encrypted per field), data-subject
  export `GET /seller/profile/export` and erasure `DELETE /seller/profile`, and
  a KYC and profile retention policy for inactive sellers.
- Reconciliation report for withdrawals, transfers and anchor payouts; sellers
  can report the on-chain transfer hash with
  `POST /links/:id/cash-out/transfer-sent`.
- Per-field validation hints from SEP-9 types in the dashboard; cash-out polling
  of interactive jobs with abandonment detection; `last poll error` surfaced on
  the link detail and timeline.
- Circuit breaker and health tracked per anchor.
- **Anchors live in a table** (`anchors`), managed with `node scripts/anchors.mjs
  list|add|enable|disable` without a redeploy. `SelectingOffRamp` picks SEP-6 or
  SEP-24 per anchor, a cash-out is routed to the anchor serving its payout
  currency (`422 corridor_unavailable` when none does), `/seller/anchor-auth`
  takes `?anchor=`, and `GET /health` lists every anchor's breaker under
  `anchors`. See [`docs/RUNBOOK.md`](./docs/RUNBOOK.md#switching-anchors).
- SEP-24 withdrawals end to end: interactive URL in the cash-out response, form
  prefill limited to fields the seller consented to share with that anchor
  (`GET`/`PUT /seller/kyc/prefill-consent`), and abandonment detection.
- **PII access audit log** (`pii_audit`): every read or write of a seller's
  identity data records the actor, action and field names (never values),
  readable with `GET /telemetry/pii-audit` and kept for two years.
- Metrics: `anchor_auth_required_total`, `offramp_jobs_by_external_status`,
  `offramp_jobs_awaiting_anchor_auth`, `pii_audit_write_failures_total`,
  `rate_limit_store_errors_total`, and `offramp_circuit_breaker_state` per
  anchor.
- Nightly anchor probe now also runs a full seller-signed cash-out against
  testanchor (auth, KYC, quote, withdraw, transfer, settlement).
- Playwright payment-loop end-to-end tests and the `pnpm sweep` pre-entry ritual.
- Widget API and `postMessage` contract docs; `apps/web` README.
- `GET /links/:id/pay-options?account=G...`: what a buyer's account can pay a
  link with besides the link's own asset, and how much of each, quoted for the
  outstanding amount. It answers `501 path_payments_disabled` unless paying
  with another asset is switched on, which it is not by default.

### Changed

- The docs now call the product **Quay** and describe the current web app: the
  dashboard is at `/dashboard` (`/` is the landing page), with a route list, a
  theming guide, the brand guide and new screenshots.
- `PATH_PAYMENTS_MAX_PRICE_IMPACT_BPS` is now enforced: `GET /links/:id/pay-options`
  leaves out paths on a market too thin for the amount, and answers
  `"reason": "no_path"` when none survives (issue 2.18).
- **Uptime checks and `pnpm e2e:live` now default to mainnet only.** Testnet is
  checked only when `UPTIME_TESTNET_API_URL` (or `UPTIME_API_URL`) is set, the
  README badges read the mainnet checks, and a cold API gets one 60 s retry.
- **Documentation updated for mainnet dashboard and retired testnet API**:
  updated `docs/PROPOSAL.md` to point the live demo at the mainnet dashboard
  with payments marked real and cash-out directed to local testnet, updated
  `docs/RUNBOOK.md` to mark the testnet `quay-api` service as retired (and noted
  that default uptime checks against it will fail), and updated `docs/MAINNET.md`
  with Circle's active USDC contract addresses link.
- **README updated for mainnet dashboard and retired testnet API**: removed
  references and links to the retired testnet API (`quay-api.onrender.com`),
  clarified that the public dashboard ([quay-web.vercel.app](https://quay-web.vercel.app))
  runs on mainnet with real payments, directed users to run Quay locally on
  testnet with `OFFRAMP=testanchor` to test cash-out without real funds, and
  updated quickstart `curl` examples to use `$QUAY_API_URL` with
  `http://localhost:8787` as the local default.

- **Database schema is now managed by Drizzle migrations** instead of boot-time
  DDL. Existing databases are stamped with a baseline on first boot. New
  scripts: `pnpm db:generate`, `db:migrate`, `db:status`, `db:check`.
- A failed cash-out can be retried from `offramp_failed`.
- `PUT /seller/kyc` bounds its input (at most 50 fields, names matching
  `^[a-z0-9_.]{1,64}$`, values up to 1,000 characters; violations are `400
  invalid_body`), and `GET`/`PUT /seller/kyc` return `providedFields: {}` to API
  keys: only a signed-in session sees the stored values.
- Anchor limit, withdraw-type and other 400/403/422 rejections now return `422`
  and no longer trip the circuit breaker; anchor 502 bodies are sanitised and
  unhandled errors return JSON.
- Anchor calls (SEP-10, SEP-12, SEP-24, quote and withdraw) time out instead of
  hanging; SEP-6 withdraw sends only declared, non-reserved fields; SEP-6
  withdraw responses and amounts are validated.
- Seller anchor sessions are revoked on logout and wallet change, expired
  sessions are swept hourly, and cash-out polling skips sellers whose session
  lapsed.
- `POST /links/:id/submit` also relays a strict-receive path payment while
  paying with another asset is switched on. It refuses one whose source asset
  is not on `PATH_PAYMENTS_SOURCE_ASSETS`, that does not expire with its quote,
  or whose `sendMax` is above twice the allowed slippage over the current
  price, and answers `503 horizon_unavailable` when it cannot get that price.
  With the switch off the endpoint behaves as before.

### Fixed

- Rate limits: each limiter now counts on its own. They shared one counter per client, so ordinary traffic could use up the receipt and sign-in limits and answer `429 rate_limited` too early.
- Uptime checks no longer report a missing API key as downtime. Mainnet gets a
  read-only authenticated probe (`mainnet-synthetic`: `GET /links?limit=1` with
  a `links:read` key), and a probe whose key is not configured reports
  `NOT CONFIGURED` and leaves its uptime figure and badges untouched. The
  synthetic write check stays opt-in on mainnet, under
  `mainnet-synthetic-write`. See `docs/RUNBOOK.md` "Uptime monitoring" for the
  owner procedure to create `UPTIME_MAINNET_API_KEY`.
- Cash-out is claimed atomically so concurrent requests cannot start two
  withdrawals, and overlapping poll ticks no longer fire duplicate webhooks.
- Link amounts of zero or out of range are rejected; trustline limits are
  compared in stroops.
- Webhook delivery: SSRF guard rejects CGNAT and reserved IPv4 ranges, replays
  reset the attempts budget, and deliveries for deleted webhooks or undecryptable
  secrets are dead-lettered.
- The rate limiter falls back to an in-memory store if Redis fails.
- Preflight failures (for example a missing trustline) are no longer cached, so
  a seller can retry after fixing them.
- Embedded checkout now posts `quay:paid`, `quay:error` and `quay:closed`.

### Security

- Removed dormant server-key signing paths; CI runs `pnpm check:no-server-signing`.
- Anchor JWT claims are validated before a seller session is stored.
- Cleared HIGH advisories in `next`, `sharp`, `source-map-js`, `follow-redirects`
  and `zod`.

[Unreleased]: https://github.com/determined-001/Quay/commits/dev
