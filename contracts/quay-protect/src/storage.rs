// The helpers are used by the entry points, which arrive in later issues.
#![allow(dead_code)]

use soroban_sdk::{BytesN, Env};

use crate::types::{DataKey, Order};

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
