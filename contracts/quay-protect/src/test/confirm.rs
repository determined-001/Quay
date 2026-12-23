//! Unit tests for `confirm` (issue 9.9 / #631).
//!

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env};

use crate::errors::Error;
use crate::types::OrderState;
use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000;
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;

fn setup<'a>() -> (
    Env,
    QuayProtectClient<'a>,
    TokenClient<'a>,
    Address,
    Address,
    Address,
    Address,
) {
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
    let third = Address::generate(&env);
    admin.mint(&buyer, &5_000_000_000);

    let contract = env.register(
        QuayProtect,
        (
            &token_id,
            &CAP,
            &MIN_ACCEPT,
            &MAX_ACCEPT,
            &MIN_RELEASE,
            &MAX_RELEASE,
        ),
    );
    let client = QuayProtectClient::new(&env, &contract);

    (env, client, token, contract, buyer, seller, third)
}

#[test]
fn confirm_after_accept_releases_remaining_to_seller_only() {
    let (env, client, token, contract, buyer, seller, third) = setup();
    let id = BytesN::from_array(&env, &[1; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
    client.accept(&id);
    client.refund(&id, &300);

    let buyer_before = token.balance(&buyer);
    let seller_before = token.balance(&seller);
    let third_before = token.balance(&third);

    client.confirm(&id);

    let order = client.get_order(&id);
    assert_eq!(order.state, OrderState::Released);
    assert_eq!(order.remaining, 0);
    assert_eq!(token.balance(&contract), 0);
    assert_eq!(token.balance(&seller), seller_before + 700);
    assert_eq!(token.balance(&buyer), buyer_before);
    assert_eq!(token.balance(&third), third_before);

    // Calling confirm again fails with NotAccepted.
    assert_eq!(client.try_confirm(&id), Err(Ok(Error::NotAccepted)));
}

#[test]
fn confirm_works_after_release_at_and_rejects_held_or_terminal() {
    let (env, client, token, _contract, buyer, seller, _third) = setup();
    let start = env.ledger().timestamp();

    let held = BytesN::from_array(&env, &[2; 32]);
    client.pay(&buyer, &seller, &held, &500, &3_600, &3_600);
    assert_eq!(client.try_confirm(&held), Err(Ok(Error::NotAccepted)));

    let late = BytesN::from_array(&env, &[3; 32]);
    client.pay(&buyer, &seller, &late, &500, &3_600, &3_600);
    client.accept(&late);
    env.ledger().set_timestamp(start + 10_000);
    let seller_before = token.balance(&seller);
    client.confirm(&late);
    assert_eq!(token.balance(&seller), seller_before + 500);
}
