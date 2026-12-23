# 0003 — Escrow contract (`quay-protect`) after removing the attestation contract

## Status

Accepted (2026-12-22). Relates to `#191` / commit `fde65667` (`feat!: remove the on-chain attestation contract (#191)`).

The mainnet flag stays off until the owner's legal review (below) and technical gates are cleared.

## Context

Commit `fde65667` deleted `contracts/`, `packages/soroban`, `ATTESTATION_CONTRACT_ID`, and `SOROBAN_RPC_URL` for three concrete reasons, all of which still hold for the old attestation contract:

1. **It restated facts the ledger already held** — the payment, its memo, and the receipt hash were already on-chain in the payment transaction itself.
2. **It required a Soroban RPC, which has no free public mainnet instance** ([Stellar stack: RPC](https://developers.stellar.org/docs/learn/fundamentals/stellar-stack#rpc)), a fee per settlement, and a funded attester account.
3. **Nobody asked for the index it added.**

Protected payments introduce a different problem: a buyer paying an unknown seller has no way to recover funds if the seller never delivers or disappears, and Quay must not hold or control customer money.

## Options considered

- **Classic claimable balances** ([docs](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances)): rejected. They can express "buyer may reclaim after deadline `T`", but they have no seller `accept` step and no partial refunds.
- **Multisig escrow account**: rejected. A third signer acting as arbitrator or release key is a custodian.
- **Quay holding funds**: rejected. Violates Quay's non-custodial boundary.
- **Soroban contract with no admin (`quay-protect`)**: **chosen.** Fixed immutable configuration set once in the constructor; no admin, upgrade, pause, or sweep entry point; money moves only to the seller after accept, or back to the paying address via refund or reclaim.

## Why this differs from the attestation contract

The attestation contract restated classic ledger facts and added cost without enabling new behaviour. `quay-protect` does something the classic ledger cannot do: it holds USDC under rules that **nobody — including Quay and the deployer — can override**. It restates nothing.

## Costs

- **Soroban RPC provider:** See [0002 — Mainnet Soroban RPC provider](./0002-mainnet-soroban-rpc.md). Estimated volume is ~16,840 calls/day (~505,000/30 days). Primary choice is OnFinality's free keyed tier (**$0/month**; **$49/month** paid tier if volume outgrows it), with `https://rpc.lightsail.network/` as fallback.
- **Transaction fees:** Paid by whichever wallet signs each call (`pay`, `accept`, `refund`, `reclaim`, `confirm`, `release`), never by a Quay account.
- **No attester or keeper key in v1:** Reclaim and release are permissionless and require no Quay signer.

## Risks

- **Unpatchable contract bug:** Because there is no admin or upgrade entry point, a bug in a deployed contract can strand held funds and cannot be patched in place. Mitigations:
  - Feature ships behind `PROTECTED_PAYMENTS_ENABLED`, **off by default**.
  - Mainnet cap of **50 USDC** per payment.
  - Explicit **"not yet audited"** labels wherever protected payments appear.
  - Failure-path unit tests, property tests, and wrong-signer tests before enabling mainnet.
  - Any fix requires deploying a new contract ID; old orders stay governed by the immutable contract they were paid into.
- **RPC event retention (~7 days):** Default RPC nodes retain roughly 7–7.7 days of events (`getEvents`). The watcher persists a cursor and gaps longer than retention require explicit backfill.
- **Token issuer controls:** Freeze or clawback flags on the classic USDC asset still apply to the contract's balance just as they do to any account.

## Revisit when

- A third-party security audit of `quay-protect` is completed.
- Merchants or buyers request an optional arbiter extension.
- RPC provider pricing or retention changes materially.
- Nobody enables protected payments in practice — in which case remove it cleanly, just as `#191` removed the attestation contract.

## Custody and the regulatory question

Because `quay-protect` has no admin, upgrade, pause, or sweep path, neither Quay nor the deployer can redirect held funds: money can leave only to the stored seller after accept, or back to the paying wallet via seller refund or permissionless reclaim after the accept deadline. In that technical sense, the contract is non-custodial.

The **open legal question** is whether routing buyer funds into a smart contract deployed and surfaced by Quay counts as holding or transmitting funds in the owner's jurisdiction. **The owner's legal review is a mandatory gate before turning on the mainnet flag**, alongside the technical gates.
