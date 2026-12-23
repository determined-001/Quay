# `quay-protect` — No-key-can-move-funds review

> **Draft checklist:** Blocked on `#625`–`#635` and `#638` merging `contracts/quay-protect/` on `dev`. Every `TBD` citation below must be replaced with the exact `path:line`, command output, and test name once those PRs land.
>
> **Audit status:** This contract is **not yet audited**.

Automated CI guard against new admin or upgrade functions: `#744` (`8.35`).

## 1. Complete list of entry points

Expected interface (confirm against `stellar contract info interface --wasm contracts/target/wasm32v1-none/release/quay_protect.wasm`):

- `__constructor`
- `pay`
- `accept`
- `refund`
- `reclaim`
- `confirm`
- `release`
- `get_order`
- `config`

Status: **TBD** — paste verbatim output of `stellar contract info interface` after `#625`–`#635` merge.

## 2. No upgrade path

Command to verify (must return empty):

```bash
grep -rn "update_current_contract_wasm\|deployer()" contracts/quay-protect/src
```

Status: **TBD** — paste output after `#625`–`#635` merge.

## 3. No admin or owner

- No storage key or `Config` field holds an address with admin/owner powers.
- `Config` is written only once, inside `__constructor`.

Status: **TBD** — cite the single `Config` write (`path:line`) after `#626` merges.

## 4. No pause

- No storage flag or conditional blocks `reclaim` or `release`.

Status: **TBD** — verify against `src/lib.rs` after `#630` and `#632` merge.

## 5. Every token transfer, listed

| # | Call site (`path:line`) | Source | Destination | Precondition |
| --- | --- | --- | --- | --- |
| 1 | `TBD` (`pay`) | `buyer` (arg, `require_auth`) | contract | valid amount/window, no self-payment, order unused |
| 2 | `TBD` (`refund`) | contract | `order.buyer` (storage) | `order.seller.require_auth()`, not terminal, `0 < amount <= remaining` |
| 3 | `TBD` (`reclaim`) | contract | `order.buyer` (storage) | `Held`, `now > accept_deadline` (no auth) |
| 4 | `TBD` (`confirm`) | contract | `order.seller` (storage) | `order.buyer.require_auth()`, `Accepted` |
| 5 | `TBD` (`release`) | contract | `order.seller` (storage) | `Accepted`, `now > release_at` (no auth) |

Status: **TBD** — confirm exact transfer count and `path:line` citations after `#627`–`#632` merge.

## 6. Money leaves only three ways

- To the stored seller after `accept` (via `confirm` or `release`).
- Back to the paying address (via seller `refund` or permissionless `reclaim`).
- Property test pinning conservation and destination rules: **TBD** (`#638` / `9.16`).

## 7. The deployer has no power after construction

- No entry point calls `require_auth` on a deployer or admin address.
- Status: **TBD** — confirm after `#625`–`#632` merge.

## 8. Nobody can trap funds forever

- `reclaim` and `release` are permissionless (require no signer).
- Archived contract entries can be restored (`#635` / `9.13`).
- Status: **TBD** — cite TTL/extension tests after `#635` merges.

## 9. What still applies, honestly

- Classic USDC issuer controls (authorization, freeze, and any clawback flag enabled by the issuer) apply to the contract's balance just as they apply to any Stellar account.
- If a buyer removes or freezes their USDC trustline, refunds and reclaims revert and funds stay held until the trustline can receive USDC again.
- The contract is **not yet audited**, and mainnet is capped at **50 USDC** per payment (`#646` / `9.24`).

## 10. Reviewed wasm

- Reviewed commit: **TBD**
- Wasm hash (`stellar contract info hash --wasm contracts/target/wasm32v1-none/release/quay_protect.wasm`): **TBD**
- Must match deployed contract hash (`#646` / `9.24`, `#746` / `8.37`).

## 11. Sign-off

| Reviewer | Date | Commit | Result |
| --- | --- | --- | --- |
| TBD | TBD | TBD | Pending (`#625`–`#635`, `#638`) |
