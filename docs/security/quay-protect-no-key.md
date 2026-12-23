# `quay-protect` — No-key-can-move-funds review

> **Evidence filled in from the merged contract, not yet signed off.** A second person still has to
> check each item (section 11).
>
> **Audit status:** This contract is **not yet audited**.

Automated CI guard against new admin or upgrade functions: `#744` (`8.35`).

## 1. Complete list of entry points

`stellar contract info interface` lists exactly these functions:
`__constructor`, `pay`, `accept`, `refund`, `reclaim`, `confirm`, `release`, `get_order`, `config`.

## 2. No upgrade path

Command to verify (must return empty):

```bash
grep -rn "update_current_contract_wasm\|deployer()" contracts/quay-protect/src
```

Status: `grep -rn "update_current_contract_wasm\|deployer()" contracts/quay-protect/src` returns nothing.

## 3. No admin or owner

- No storage key or `Config` field holds an address with admin/owner powers.
- `Config` is written only once, inside `__constructor`.

Status: `Config` is written by `save_config` (`src/storage.rs:36`), called from `__constructor` (`src/lib.rs:44`) only.

## 4. No pause

- No storage flag or conditional blocks `reclaim` or `release`.

Status: `reclaim.rs` and `release.rs` check only the order state and the ledger time.

## 5. Every token transfer, listed

| # | Call site (`path:line`) | Source | Destination | Precondition |
| --- | --- | --- | --- | --- |
| 1 | `src/pay.rs:69` (`pay`) | `buyer` (arg, `require_auth`) | contract | valid amount/window, no self-payment, order unused |
| 2 | `src/refund.rs:43` (`refund`) | contract | `order.buyer` (storage) | `order.seller.require_auth()`, not terminal, `0 < amount <= remaining` |
| 3 | `src/reclaim.rs:41` (`reclaim`) | contract | `order.buyer` (storage) | `Held`, `now > accept_deadline` (no auth) |
| 4 | `src/confirm.rs:31` (`confirm`) | contract | `order.seller` (storage) | `order.buyer.require_auth()`, `Accepted` |
| 5 | `src/release.rs:32` (`release`) | contract | `order.seller` (storage) | `Accepted`, `now >= release_at` (no auth) |

Status: five `transfer` calls, one per row above.

## 6. Money leaves only three ways

- To the stored seller after `accept` (via `confirm` or `release`).
- Back to the paying address (via seller `refund` or permissionless `reclaim`).
- Conservation and single-terminal-state property test: `conserves_money_and_reaches_one_terminal_state` (`src/test/properties.rs:110`).

## 7. The deployer has no power after construction

- No entry point calls `require_auth` on a deployer or admin address.
- Status: `require_auth` appears only for the buyer (`pay.rs:27`, `confirm.rs:19`) and the seller (`accept.rs:18`, `refund.rs:23`).

## 8. Nobody can trap funds forever

- `reclaim` and `release` are permissionless (require no signer).
- Archived contract entries can be restored (`#635` / `9.13`).
- Status: TTL extension is covered by `every_state_change_extends_the_order_and_the_instance` (`src/test/ttl.rs:46`).

## 9. What still applies, honestly

- Classic USDC issuer controls (authorization, freeze, and any clawback flag enabled by the issuer) apply to the contract's balance just as they apply to any Stellar account.
- If a buyer removes or freezes their USDC trustline, refunds and reclaims revert and funds stay held until the trustline can receive USDC again.
- The contract is **not yet audited**, and mainnet is capped at **50 USDC** per payment (`#646` / `9.24`).

## 10. Reviewed wasm

- Source commit of the testnet deployment: `c2ca7294202f5a2e93009dcd5c78522a56aacba3`
- Wasm hash: `c914d96908976c8bd7876a11ce31fd0da71a061675fc7df6c679409a72e87759`, the same for a local build
  and for `deployments/testnet.json`.
- No mainnet deployment exists.

## 11. Sign-off

| Reviewer | Date | Commit | Result |
| --- | --- | --- | --- |
| | | | Pending a human reviewer |
