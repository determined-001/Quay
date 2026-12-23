//! Unit tests for `reclaim` (issue 9.8 / #630).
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
    env.ledger().set_timestamp(1_700_000_000);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_id = sac.address();
    let admin = StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    env.mock_all_auths();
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
fn reclaim_boundary_and_permissionless_execution() {
    let (env, client, token, contract, buyer, seller) = setup();
    let start = env.ledger().timestamp();
    let id = BytesN::from_array(&env, &[1; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);

    let buyer_before = token.balance(&buyer);

    // At exactly accept_deadline, reclaim fails.
    env.ledger().set_timestamp(start + 3_600);
    assert_eq!(
        client.try_reclaim(&id),
        Err(Ok(Error::AcceptDeadlineNotPassed))
    );

    // At accept_deadline + 1, reclaim succeeds with no auths required.
    env.mock_auths(&[]);
    env.ledger().set_timestamp(start + 3_601);
    client.reclaim(&id);
    assert!(env.auths().is_empty());

    let order = client.get_order(&id);
    assert_eq!(order.state, OrderState::Reclaimed);
    assert_eq!(order.remaining, 0);
    assert_eq!(token.balance(&buyer), buyer_before + 1_000);
    assert_eq!(token.balance(&contract), 0);

    // Second reclaim fails with NotHeld.
    assert_eq!(client.try_reclaim(&id), Err(Ok(Error::NotHeld)));
}

#[test]
fn reclaim_after_accept_fails_and_partial_refund_reclaims_remainder() {
    let (env, client, token, _contract, buyer, seller) = setup();
    let start = env.ledger().timestamp();

    let accepted = BytesN::from_array(&env, &[2; 32]);
    client.pay(&buyer, &seller, &accepted, &1_000, &3_600, &3_600);
    client.accept(&accepted);
    env.ledger().set_timestamp(start + 10_000);
    assert_eq!(client.try_reclaim(&accepted), Err(Ok(Error::NotHeld)));

    let partial = BytesN::from_array(&env, &[3; 32]);
    client.pay(&buyer, &seller, &partial, &1_000, &3_600, &3_600);
    client.refund(&partial, &350);
    let buyer_before = token.balance(&buyer);
    env.ledger().set_timestamp(start + 13_601);
    client.reclaim(&partial);
    assert_eq!(token.balance(&buyer), buyer_before + 650);
}
