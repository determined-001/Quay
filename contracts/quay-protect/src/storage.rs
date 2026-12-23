// The helpers are used by the entry points, which arrive in later issues.
#![allow(dead_code)]

use soroban_sdk::{panic_with_error, BytesN, Env};

use crate::errors::Error;
use crate::types::{Config, DataKey, Order};

pub fn load_order(env: &Env, order_id: &BytesN<32>) -> Option<Order> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(order_id.clone()))
}

pub fn save_order(env: &Env, order_id: &BytesN<32>, order: &Order) {
    env.storage()
        .persistent()
        .set(&DataKey::Order(order_id.clone()), order);
}

/// Called once, by the constructor.
pub fn save_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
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
