//! Unit tests for `pay` (issue 9.5 / #627).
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

    (env, client, token, contract, buyer, seller)
}

#[test]
fn pay_happy_path_moves_tokens_and_stores_held_order() {
    let (env, client, token, contract, buyer, seller) = setup();
    let id = BytesN::from_array(&env, &[1; 32]);
    let before = token.balance(&buyer);

    client.pay(&buyer, &seller, &id, &CAP, &MIN_ACCEPT, &MAX_RELEASE);

    assert_eq!(token.balance(&buyer), before - CAP);
    assert_eq!(token.balance(&contract), CAP);

    let order = client.get_order(&id);
    assert_eq!(order.buyer, buyer);
    assert_eq!(order.seller, seller);
    assert_eq!(order.amount, CAP);
    assert_eq!(order.remaining, CAP);
    assert_eq!(order.state, OrderState::Held);
    assert_eq!(order.created_at, 1_700_000_000);
    assert_eq!(order.accept_deadline, 1_700_000_000 + MIN_ACCEPT);
    assert_eq!(order.release_secs, MAX_RELEASE);
    assert_eq!(order.release_at, None);
}

#[test]
fn pay_rejects_cap_window_amount_and_self_payment_violations() {
    let (env, client, _token, contract, buyer, seller) = setup();
    let id = BytesN::from_array(&env, &[2; 32]);

    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &0, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &-1, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &(CAP + 1), &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::AmountAboveCap))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &100, &(MIN_ACCEPT - 1), &MIN_RELEASE),
        Err(Ok(Error::AcceptWindowOutOfBounds))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &100, &(MAX_ACCEPT + 1), &MIN_RELEASE),
        Err(Ok(Error::AcceptWindowOutOfBounds))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &100, &MIN_ACCEPT, &(MIN_RELEASE - 1)),
        Err(Ok(Error::ReleaseWindowOutOfBounds))
    );
    assert_eq!(
        client.try_pay(&buyer, &seller, &id, &100, &MIN_ACCEPT, &(MAX_RELEASE + 1)),
        Err(Ok(Error::ReleaseWindowOutOfBounds))
    );
    assert_eq!(
        client.try_pay(&buyer, &buyer, &id, &100, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::SelfPayment))
    );
    assert_eq!(
        client.try_pay(&contract, &seller, &id, &100, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::SelfPayment))
    );
    assert_eq!(
        client.try_pay(&buyer, &contract, &id, &100, &MIN_ACCEPT, &MIN_RELEASE),
        Err(Ok(Error::SelfPayment))
    );
}

#[test]
fn pay_rejects_duplicate_order_id_without_overwriting() {
    let (env, client, _token, _contract, buyer, seller) = setup();
    let other_buyer = Address::generate(&env);
    let other_seller = Address::generate(&env);
    let id = BytesN::from_array(&env, &[3; 32]);

    client.pay(&buyer, &seller, &id, &500, &MIN_ACCEPT, &MIN_RELEASE);
    let original = client.get_order(&id);

    assert_eq!(
        client.try_pay(
            &other_buyer,
            &other_seller,
            &id,
            &700,
            &MIN_ACCEPT,
            &MIN_RELEASE
        ),
        Err(Ok(Error::OrderExists))
    );
    assert_eq!(client.get_order(&id), original);
}

#[test]
fn pay_with_insufficient_balance_reverts_and_stores_no_order() {
    let (env, client, _token, _contract, _buyer, seller) = setup();
    let broke_buyer = Address::generate(&env);
    let id = BytesN::from_array(&env, &[4; 32]);

    assert!(client
        .try_pay(&broke_buyer, &seller, &id, &500, &MIN_ACCEPT, &MIN_RELEASE)
        .is_err());
    assert_eq!(client.try_get_order(&id), Err(Ok(Error::OrderNotFound)));
}
