use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env};

use crate::errors::Error;
use crate::types::OrderState;
use crate::{QuayProtect, QuayProtectClient};

const START: u64 = 1_700_000_000;

struct Setup<'a> {
    env: Env,
    client: QuayProtectClient<'a>,
    token: TokenClient<'a>,
    buyer: Address,
    seller: Address,
    id: BytesN<32>,
}

fn held<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &1_000);
    let contract = env.register(
        QuayProtect,
        (sac.address(), 1_000i128, 60u64, 86_400u64, 60u64, 86_400u64),
    );
    let client = QuayProtectClient::new(&env, &contract);
    let id = BytesN::from_array(&env, &[1; 32]);
    client.pay(&buyer, &seller, &id, &1_000, &600, &900);
    Setup {
        env,
        client,
        token,
        buyer,
        seller,
        id,
    }
}

#[test]
fn accepts_at_the_deadline_and_starts_the_release_window() {
    let s = held();
    s.env.ledger().set_timestamp(START + 600);
    s.client.accept(&s.id);

    let order = s.client.get_order(&s.id);
    assert_eq!(order.state, OrderState::Accepted);
    assert_eq!(order.release_at, Some(START + 600 + 900));
    assert_eq!(s.token.balance(&s.buyer), 0);
    assert_eq!(s.token.balance(&s.seller), 0);
    assert_eq!(s.token.balance(&s.client.address), 1_000);
}

#[test]
fn refuses_one_second_after_the_deadline() {
    let s = held();
    s.env.ledger().set_timestamp(START + 601);
    assert_eq!(
        s.client.try_accept(&s.id),
        Err(Ok(Error::AcceptDeadlinePassed))
    );
    assert_eq!(s.client.get_order(&s.id).state, OrderState::Held);
}

#[test]
fn refuses_a_second_accept_and_an_unknown_order() {
    let s = held();
    s.client.accept(&s.id);
    assert_eq!(s.client.try_accept(&s.id), Err(Ok(Error::NotHeld)));
    let unknown = BytesN::from_array(&s.env, &[9; 32]);
    assert_eq!(s.client.try_accept(&unknown), Err(Ok(Error::OrderNotFound)));
}
