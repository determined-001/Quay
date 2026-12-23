use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, BytesN, Env};

use crate::types::{DataKey, OrderState};
use crate::{QuayProtect, QuayProtectClient};

const MAX_ENTRY_TTL: u32 = 3_110_400;

fn setup<'a>() -> (Env, QuayProtectClient<'a>, BytesN<32>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.max_entry_ttl = MAX_ENTRY_TTL);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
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
    (env, client, id)
}

fn order_ttl(env: &Env, client: &QuayProtectClient, id: &BytesN<32>) -> u32 {
    env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Order(id.clone()))
    })
}

fn instance_ttl(env: &Env, client: &QuayProtectClient) -> u32 {
    env.as_contract(&client.address, || env.storage().instance().get_ttl())
}

fn advance(env: &Env, ledgers: u32) {
    env.ledger().with_mut(|l| l.sequence_number += ledgers);
}

#[test]
fn every_state_change_extends_the_order_and_the_instance() {
    let (env, client, id) = setup();
    let max = env.as_contract(&client.address, || env.storage().max_ttl());
    assert_eq!(order_ttl(&env, &client, &id), max);
    assert_eq!(instance_ttl(&env, &client), max);

    // Past the threshold, so the next change has to extend again.
    advance(&env, MAX_ENTRY_TTL - 100_000);
    client.accept(&id);
    assert_eq!(order_ttl(&env, &client, &id), max);
    assert_eq!(instance_ttl(&env, &client), max);

    advance(&env, MAX_ENTRY_TTL - 100_000);
    client.refund(&id, &1);
    assert_eq!(order_ttl(&env, &client, &id), max);
}

#[test]
fn getters_extend_nothing() {
    let (env, client, id) = setup();
    advance(&env, MAX_ENTRY_TTL - 100_000);
    let before = (order_ttl(&env, &client, &id), instance_ttl(&env, &client));
    client.get_order(&id);
    client.config();
    assert_eq!(
        (order_ttl(&env, &client, &id), instance_ttl(&env, &client)),
        before
    );
}

#[test]
fn an_archived_order_can_still_be_refunded_and_read() {
    let (env, client, id) = setup();
    advance(&env, MAX_ENTRY_TTL + 10);
    client.refund(&id, &1_000);
    assert_eq!(client.get_order(&id).state, OrderState::Refunded);
}
