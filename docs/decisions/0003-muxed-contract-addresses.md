# 0003: muxed contract (`W`) addresses

## Status

Open. Network versions are recorded; the wallet tests are not done, so there is no decision yet.

## Context

`W` addresses could let money sent to a contract carry an identifier. Quay's protected payments
call `pay` on a contract, and this asks whether a `W` address could play any part.

## Findings

Checked on 2026-12-23.

| Question | Result | How |
|---|---|---|
| Mainnet protocol version | 30 (ledger 66144730) | `GET https://horizon.stellar.org/` `current_protocol_version`; RPC `getNetwork` on `mainnet.sorobanrpc.com` |
| Testnet protocol version | 30 (ledger 6398282) | `GET https://horizon-testnet.stellar.org/`; RPC `getNetwork` on `soroban-testnet.stellar.org` |
| USDC to a `W` address from Freighter's Send screen | not tested | |
| SAC `transfer` to a `W` destination, signed in Freighter | not tested | |
| The same two in xBull | not tested | |
| `@stellar/stellar-sdk` upgrade from 16.2.0 | not tested | |

## Decision

None yet. Do not adopt on the strength of this record.

## Consequences

Whatever the wallet results:

- A `W` address cannot replace calling `pay`.
- Money sent straight to the contract is lost for good, by design.
- Quay never shows the contract address as a place to send money.
