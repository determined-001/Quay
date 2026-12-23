//! Unit tests for `refund` (issue 9.7 / #629).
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
fn full_refund_while_held_returns_funds_to_buyer_only() {
    let (env, client, token, contract, buyer, seller, third) = setup();
    let id = BytesN::from_array(&env, &[1; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);

    let buyer_before = token.balance(&buyer);
    let seller_before = token.balance(&seller);
    let third_before = token.balance(&third);

    client.refund(&id, &1_000);

    let order = client.get_order(&id);
    assert_eq!(order.state, OrderState::Refunded);
    assert_eq!(order.remaining, 0);
    assert_eq!(token.balance(&contract), 0);
    assert_eq!(token.balance(&buyer), buyer_before + 1_000);
    assert_eq!(token.balance(&seller), seller_before);
    assert_eq!(token.balance(&third), third_before);
}

#[test]
fn three_partial_refunds_end_in_refunded_and_fourth_fails() {
    let (env, client, _token, _contract, buyer, seller, _third) = setup();
    let id = BytesN::from_array(&env, &[2; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);

    client.refund(&id, &300);
    client.refund(&id, &300);
    assert_eq!(
        client.try_refund(&id, &401),
        Err(Ok(Error::RefundExceedsRemaining))
    );
    client.refund(&id, &400);

    assert_eq!(client.get_order(&id).state, OrderState::Refunded);
    assert_eq!(client.try_refund(&id, &1), Err(Ok(Error::OrderClosed)));
}

#[test]
fn rejects_invalid_amounts_and_terminal_orders() {
    let (env, client, _token, _contract, buyer, seller, _third) = setup();
    let id = BytesN::from_array(&env, &[3; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);

    assert_eq!(client.try_refund(&id, &0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(client.try_refund(&id, &-1), Err(Ok(Error::InvalidAmount)));

    client.accept(&id);
    client.refund(&id, &250);
    client.refund(&id, &750);
    assert_eq!(client.try_refund(&id, &1), Err(Ok(Error::OrderClosed)));
}
