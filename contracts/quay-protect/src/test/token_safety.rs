//! Token safety tests for `quay-protect` (issue 9.26 / #648).
//!
//! Drafted ahead of #625–#632 and #636 merging `contracts/quay-protect/`.
//! Once the crate lands:
//!   1. Add `#![deny(clippy::arithmetic_side_effects)]` at the crate root in
//!      `src/lib.rs` (allow it on test modules) and replace any raw `+`/`-`/`*`
//!      on amounts and timestamps with `checked_*` returning `Error::Overflow`.
//!   2. Wire `mod token_safety;` into `src/test/mod.rs`.
//!   3. Run `cd contracts && cargo test token_safety`, `cargo clippy --all-targets -- -D warnings`,
//!      and `cargo fmt --check`.
//!
//! Received-amount decision (item 6):
//!   `pay` does NOT add two extra `token.balance()` reads around the SAC
//!   transfer, because Stellar Asset Contracts always credit the exact
//!   transferred amount (no fee-on-transfer). Avoiding those reads saves ledger
//!   I/O and fees on every buyer payment; the constructor + deploy preflight
//!   enforce that `config.token` is the expected USDC SAC.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env};

use crate::errors::Error;
use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000; // 100 USDC (7 decimals)
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;

fn setup<'a>() -> (Env, QuayProtectClient<'a>, TokenClient<'a>, Address, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_id = sac.address();
    let admin = StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    admin.mint(&buyer, &5_000_000_000);

    let contract = env.register(
        QuayProtect,
        (&token_id, &CAP, &MIN_ACCEPT, &MAX_ACCEPT, &MIN_RELEASE, &MAX_RELEASE),
    );
    let client = QuayProtectClient::new(&env, &contract);

    (env, client, token, contract, buyer, seller)
}

#[test]
fn extreme_amounts_are_rejected_without_state_change() {
    let (env, client, token, contract, buyer, seller) = setup();
    let id = BytesN::from_array(&env, &[1; 32]);
    let buyer_before = token.balance(&buyer);

    for bad in [i128::MIN, -1, 0] {
        assert_eq!(
            client.try_pay(&buyer, &seller, &id, &bad, &MIN_ACCEPT, &MIN_RELEASE),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &i128::MAX, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::AmountAboveCap))
    );
    assert_eq!(token.balance(&buyer), buyer_before);
    assert_eq!(token.balance(&contract), 0);
    assert_eq!(client.try_get_order(&id), Err(Ok(Error::OrderNotFound)));

    client.pay(&buyer, &seller, &id, &500, &MIN_ACCEPT, &MIN_RELEASE);
    for bad in [i128::MIN, -1, 0] {
        assert_eq!(client.try_refund(&id, &bad), Err(Ok(Error::InvalidAmount)));
    }
    assert_eq!(
        client.try_refund(&id, &i128::MAX),
        Err(Ok(Error::RefundExceedsRemaining))
    );
    assert_eq!(client.get_order(&id).remaining, 500);
}

#[test]
fn timestamp_near_u64_max_returns_overflow_without_state_change() {
    let (env, client, token, contract, buyer, seller) = setup();
    let id = BytesN::from_array(&env, &[2; 32]);
    env.ledger().set_timestamp(u64::MAX - 10);

    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &500, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(token.balance(&contract), 0);
    assert_eq!(client.try_get_order(&id), Err(Ok(Error::OrderNotFound)));
}

#[test]
fn constructor_rejects_max_amount_above_i64_max() {
    let env = Env::default();
    let issuer = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    let too_large: i128 = (i64::MAX as i128) + 1;

    let res = env.try_register(
        QuayProtect,
        (&token_id, &too_large, &MIN_ACCEPT, &MAX_ACCEPT, &MIN_RELEASE, &MAX_RELEASE),
    );
    assert!(res.is_err());
}
