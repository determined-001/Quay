use soroban_sdk::{panic_with_error, BytesN, Env};

use crate::errors::Error;
use crate::types::{Config, DataKey, Order};

/// Extend an order only once less than about 30 days of ledgers are left, then to
/// the longest lifetime the network allows. Counted in ledgers, never converted
/// from seconds: ledger close time is not fixed.
pub const ORDER_TTL_THRESHOLD: u32 = 518_400;
/// The same rule for the contract instance, which holds the config and the code.
pub const INSTANCE_TTL_THRESHOLD: u32 = 518_400;

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, env.storage().max_ttl());
}

pub fn load_order(env: &Env, order_id: &BytesN<32>) -> Option<Order> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(order_id.clone()))
}

pub fn save_order(env: &Env, order_id: &BytesN<32>, order: &Order) {
    let key = DataKey::Order(order_id.clone());
    env.storage().persistent().set(&key, order);
    env.storage()
        .persistent()
        .extend_ttl(&key, ORDER_TTL_THRESHOLD, env.storage().max_ttl());
    // Every state change goes through here, so this covers the instance too.
    extend_instance(env);
}

/// Called once, by the constructor.
pub fn save_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
    extend_instance(env);
}

pub fn load_config(env: &Env) -> Config {
    match env.storage().instance().get(&DataKey::Config) {
        Some(config) => config,
        // Unreachable once deployed: the constructor always stores it.
        None => panic_with_error!(env, Error::InvalidConfig),
    }
}

pub fn has_order(env: &Env, order_id: &BytesN<32>) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Order(order_id.clone()))
}
