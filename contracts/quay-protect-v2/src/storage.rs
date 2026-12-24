use soroban_sdk::{panic_with_error, BytesN, Env};

use crate::errors::Error;
use crate::types::{Config, DataKey, Order, Terms};

/// Extend an entry once less than about 30 days of ledgers are left, to the network's longest.
const TTL_THRESHOLD: u32 = 518_400;

fn extend(env: &Env, key: &DataKey) {
    let max = env.storage().max_ttl();
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, max);
    env.storage().instance().extend_ttl(TTL_THRESHOLD, max);
}

pub fn save_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, env.storage().max_ttl());
}

pub fn config(env: &Env) -> Config {
    match env.storage().instance().get(&DataKey::Config) {
        Some(config) => config,
        // Unreachable once deployed: the constructor always stores it.
        None => panic_with_error!(env, Error::InvalidConfig),
    }
}

pub fn order(env: &Env, id: &BytesN<32>) -> Result<Order, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(id.clone()))
        .ok_or(Error::OrderNotFound)
}

pub fn has_order(env: &Env, id: &BytesN<32>) -> bool {
    env.storage().persistent().has(&DataKey::Order(id.clone()))
}

pub fn save_order(env: &Env, id: &BytesN<32>, order: &Order) {
    let key = DataKey::Order(id.clone());
    env.storage().persistent().set(&key, order);
    extend(env, &key);
}

pub fn terms(env: &Env, ticket: i128) -> Result<Terms, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Ticket(ticket))
        .ok_or(Error::TicketNotFound)
}

pub fn save_terms(env: &Env, ticket: i128, terms: &Terms) {
    let key = DataKey::Ticket(ticket);
    env.storage().persistent().set(&key, terms);
    extend(env, &key);
}

/// Counts one more stray payment for `id` and returns its number, from 1.
pub fn next_stray(env: &Env, id: &BytesN<32>) -> Result<u32, Error> {
    let key = DataKey::Strays(id.clone());
    let seen: u32 = env.storage().persistent().get(&key).unwrap_or(0);
    let next = seen.checked_add(1).ok_or(Error::Overflow)?;
    env.storage().persistent().set(&key, &next);
    extend(env, &key);
    Ok(next)
}
