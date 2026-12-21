# 0002 — Mainnet Soroban RPC provider

## Status

Proposed (2026-12-21). Every price and limit below was read on that date. Prices change; check again before turning the mainnet flag on.

## Context

Protected payments need Soroban RPC on mainnet to build unsigned calls, to read contract events with a cursor, and to fill the seller record. SDF runs no free mainnet RPC ([providers](https://developers.stellar.org/docs/data/apis/rpc/providers)). An RPC node keeps events for a limited window, and the mainnet API sleeps after 15 idle minutes on Render's free plan, so the watcher catches up in bursts.

## Volume

The watcher's interval is not decided yet (#664). This uses the Horizon watcher's current `WATCH_POLL_MS` of 6 seconds, awake all day, which is the most it can be.

| Calls | Arithmetic | Per day |
|---|---|---|
| Watcher `getEvents` | 86,400 s / 6 s | 14,400 |
| Health checks | one per minute | 1,440 |
| Prepare calls (`simulateTransaction`) | assumed 1,000 protected calls a day | 1,000 |
| **Total** | | **16,840** (about 505,000 per 30 days) |

That averages 0.2 requests a second. The 1,000 prepare calls are an assumption, since nothing is live.

## Measured

`scripts/rpc-provider-probe.mjs`, filtered on the mainnet USDC contract `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` over the last 1,000 ledgers. These are **public, keyless** endpoints from one machine, so latency is indicative only.

| Endpoint | Status | Retention (ledgers) | History held (days) | Median latency (ms) | getEvents (first page) | Errors |
|---|---|---|---|---|---|---|
| soroban-rpc.mainnet.stellar.gateway.fm | healthy | 120960 | 7.7 | 246 | 100 | none |
| mainnet.sorobanrpc.com | - | - | - | - | - | getHealth: fetch failed; getNetwork: fetch failed; getLatestLedger: fetch failed |
| stellar-soroban-public.nodies.app | - | - | - | - | - | getHealth: HTTP 404; getNetwork: HTTP 404; getLatestLedger: HTTP 404 |
| stellar.api.onfinality.io | healthy | 120960 | 7.7 | 1038 | - | getNetwork: HTTP 429; getLatestLedger: HTTP 429 |
| rpc.lightsail.network | healthy | 120960 | 7.7 | 253 | 100 | none |
| archive-rpc.lightsail.network | healthy | 64 | 0.0 | 266 | - | getEvents: -32600: startLedger must be within the ledger range: 66114398 - 66114461 |
| rpc.ankr.com | healthy | 120960 | 7.7 | 898 | 100 | none |
| stellar-mainnet-soroban.gateway.tatum.io | healthy | 120960 | 7.7 | 214 | 100 | none |

The archive endpoint is not a substitute for event history: the providers page says archive currently covers `getLedgers` only, and here it refused an older `getEvents`.

## Compared

"Not published" means it was not found in the pages read, not that it does not exist.

| | OnFinality | QuickNode | Lightsail Quasar | Gateway.fm | Ankr |
|---|---|---|---|---|---|
| Free limits | 400,000 response units a day, 40 a second; `getEvents` costs 1 | No ongoing free plan reported, a one month trial | Public, "rate limits apply", figure not published | Public, figure not published | Not published |
| Paid price | $49/month (20M units, 200/s); $249/month (100M) | about $49/month and up, per third-party listings | Not published | Contact sales | Not published |
| Retention | 120,960 measured on the public endpoint | 1,036,800 (about 60 days) per its docs | 120,960 measured | 120,960 measured | 120,960 measured |
| Archive RPC | listed | docs say no | listed, `getLedgers` only | listed | listed |
| `queryEvents` | not published | not published | not published | not published | not published |
| API key | `?apikey=` in the URL, or an `apikey` header | `x-token` header or in the path | none for the public endpoint | none for the public endpoint | none for the public endpoint |
| Terms for a public project | Its docs call the public endpoint development only; use a key in production | not read | not published | Site terms forbid "excessive traffic"; they say infrastructure has separate customer terms, not read | not read |

Sources: [OnFinality pricing](https://onfinality.io/en/pricing/rpc), [OnFinality Stellar](https://documentation.onfinality.io/support/stellar), [QuickNode Stellar](https://www.quicknode.com/docs/stellar), [Quasar](https://quasar.lightsail.network/), [Gateway terms](https://gateway.fm/terms-of-service/).

## Decision

- **Primary: OnFinality with a free API key.** Its quota and next price are published, and the estimated 16,840 calls a day are about 4% of the free allowance.
- **Monthly cost: $0.** If the free plan stops being enough, $49 a month.
- **Fallback: `https://rpc.lightsail.network/`**, which needs no key and answered every probe with the full 7 day window.

**Not yet verified:** the keyed OnFinality endpoint was not probed, because that needs an account. Its public endpoint rate limited the probe (HTTP 429). Before mainnet, create the key and run:

```bash
node scripts/rpc-provider-probe.mjs --contract <quay-protect id> "<keyed URL>" https://rpc.lightsail.network/
```

The probe prints only the host, never the key.

## When the RPC is down

- Prepare endpoints answer a clear error. Nothing is signed or submitted.
- The watcher backs off and later resumes from its stored cursor. A gap under 7 days loses nothing. A longer one needs the backfill in #665.
- Buyers can still reclaim directly through any RPC or wallet; the contract does not depend on Quay's provider.

Using the fallback automatically is #761.
