//! Unit tests for `get_order` and `config` (issue 9.12 / #634).
//!
//! Drafted ahead of #625, #626, #627, and #636 merging on `dev`.

use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, BytesN, Env};

use crate::errors::Error;
use crate::types::OrderState;
use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000;
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;

fn setup<'a>() -> (Env, QuayProtectClient<'a>, Address, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_id = sac.address();
    let admin = StellarAssetClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    admin.mint(&buyer, &5_000_000_000);

    let contract = env.register(
        QuayProtect,
        (&token_id, &CAP, &MIN_ACCEPT, &MAX_ACCEPT, &MIN_RELEASE, &MAX_RELEASE),
    );
    let client = QuayProtectClient::new(&env, &contract);

    (env, client, token_id, buyer, seller)
}

#[test]
fn config_returns_constructor_arguments_with_no_auth_or_events() {
    let (env, client, token_id, _buyer, _seller) = setup();
    let cfg = client.config();

    assert_eq!(cfg.token, token_id);
    assert_eq!(cfg.max_amount, CAP);
    assert_eq!(cfg.min_accept_secs, MIN_ACCEPT);
    assert_eq!(cfg.max_accept_secs, MAX_ACCEPT);
    assert_eq!(cfg.min_release_secs, MIN_RELEASE);
    assert_eq!(cfg.max_release_secs, MAX_RELEASE);
    assert!(env.auths().is_empty());
    assert!(env.events().all().is_empty());
}

#[test]
fn get_order_returns_stored_order_and_not_found_for_unknown_id() {
    let (env, client, _token_id, buyer, seller) = setup();
    let unknown = BytesN::from_array(&env, &[99; 32]);
    assert_eq!(client.try_get_order(&unknown), Err(Ok(Error::OrderNotFound)));
    assert!(env.auths().is_empty());

    let id = BytesN::from_array(&env, &[1; 32]);
    client.pay(&buyer, &seller, &id, &500, &MIN_ACCEPT, &MIN_RELEASE);
    let order = client.get_order(&id);

    assert_eq!(order.buyer, buyer);
    assert_eq!(order.seller, seller);
    assert_eq!(order.amount, 500);
    assert_eq!(order.remaining, 500);
    assert_eq!(order.state, OrderState::Held);
    assert!(env.auths().is_empty());
}
