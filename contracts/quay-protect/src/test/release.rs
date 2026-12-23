use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, BytesN, Env};

use crate::errors::Error;
use crate::types::{Order, OrderState};
use crate::{QuayProtect, QuayProtectClient};

const RELEASE_AT: u64 = 1_000;

fn setup(
    state: OrderState,
    remaining: i128,
) -> (Env, QuayProtectClient<'static>, Address, Address) {
    let env = Env::default();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let contract = env.register(
        QuayProtect,
        (token.clone(), 1_000i128, 60u64, 86_400u64, 60u64, 86_400u64),
    );
    let seller = Address::generate(&env);
    env.mock_all_auths();
    token::StellarAssetClient::new(&env, &token).mint(&contract, &remaining);
    env.set_auths(&[]);
    env.as_contract(&contract, || {
        crate::storage::save_order(
            &env,
            &id(&env),
            &Order {
                buyer: Address::generate(&env),
                seller: seller.clone(),
                amount: 100,
                remaining,
                state,
                created_at: 0,
                accept_deadline: 500,
                release_secs: 500,
                release_at: Some(RELEASE_AT),
            },
        );
    });
    let client = QuayProtectClient::new(&env, &contract);
    (env, client, token, seller)
}

fn id(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[7; 32])
}

#[test]
fn releases_at_exactly_release_at_without_any_auth() {
    // `remaining` below `amount`: only the rest goes out after a partial refund.
    let (env, client, token, seller) = setup(OrderState::Accepted, 60);

    env.ledger().set_timestamp(RELEASE_AT - 1);
    assert_eq!(client.try_release(&id(&env)), Err(Ok(Error::ReleaseNotDue)));

    env.ledger().set_timestamp(RELEASE_AT);
    client.release(&id(&env));
    assert!(env.auths().is_empty());
    assert_eq!(token::TokenClient::new(&env, &token).balance(&seller), 60);
    assert_eq!(client.try_release(&id(&env)), Err(Ok(Error::NotAccepted)));
}

#[test]
fn refuses_every_other_state() {
    for state in [
        OrderState::Held,
        OrderState::Refunded,
        OrderState::Reclaimed,
    ] {
        let (env, client, _, _) = setup(state, 100);
        env.ledger().set_timestamp(10_000);
        assert_eq!(client.try_release(&id(&env)), Err(Ok(Error::NotAccepted)));
    }
}

#[test]
fn refuses_an_unknown_order() {
    let (env, client, _, _) = setup(OrderState::Accepted, 100);
    let other = BytesN::from_array(&env, &[8; 32]);
    assert_eq!(client.try_release(&other), Err(Ok(Error::OrderNotFound)));
}
