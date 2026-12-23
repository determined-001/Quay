//! Property-based tests for `quay-protect` (issue 9.16 / #638).
//!

use std::collections::BTreeMap;
use std::vec::Vec;

use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env};

use crate::types::{Order, OrderState};
use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000; // 100 USDC (7 decimals)
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;
const INITIAL_BALANCE: i128 = 10_000_000_000;

#[derive(Clone, Debug)]
enum Action {
    Pay {
        buyer: usize,
        seller: usize,
        order: u8,
        amount: i128,
        accept_secs: u64,
        release_secs: u64,
    },
    Accept(u8),
    Refund(u8, i128),
    Reclaim(u8),
    Confirm(u8),
    Release(u8),
    Advance(u64),
}

#[derive(Clone, Debug)]
struct ModelOrder {
    buyer: usize,
    seller: usize,
    amount: i128,
    refunded: i128,
    released: i128,
    terminal_snapshot: Option<Order>,
}

fn is_terminal(state: OrderState) -> bool {
    matches!(
        state,
        OrderState::Refunded | OrderState::Reclaimed | OrderState::Released
    )
}

fn amount_strategy() -> impl Strategy<Value = i128> {
    prop_oneof![Just(1i128), Just(CAP), Just(CAP + 1), 1i128..=CAP,]
}

fn accept_window_strategy() -> impl Strategy<Value = u64> {
    prop_oneof![Just(MIN_ACCEPT), Just(MAX_ACCEPT), MIN_ACCEPT..=MAX_ACCEPT,]
}

fn release_window_strategy() -> impl Strategy<Value = u64> {
    prop_oneof![
        Just(MIN_RELEASE),
        Just(MAX_RELEASE),
        MIN_RELEASE..=MAX_RELEASE,
    ]
}

fn action_strategy(
    n_buyers: usize,
    n_sellers: usize,
    n_orders: u8,
) -> impl Strategy<Value = Action> {
    prop_oneof![
        (
            0..n_buyers,
            0..n_sellers,
            0..n_orders,
            amount_strategy(),
            accept_window_strategy(),
            release_window_strategy()
        )
            .prop_map(
                |(buyer, seller, order, amount, accept_secs, release_secs)| Action::Pay {
                    buyer,
                    seller,
                    order,
                    amount,
                    accept_secs,
                    release_secs,
                }
            ),
        (0..n_orders).prop_map(Action::Accept),
        (0..n_orders, amount_strategy()).prop_map(|(o, a)| Action::Refund(o, a)),
        (0..n_orders).prop_map(Action::Reclaim),
        (0..n_orders).prop_map(Action::Confirm),
        (0..n_orders).prop_map(Action::Release),
        (0u64..=MAX_RELEASE).prop_map(Action::Advance),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn conserves_money_and_reaches_one_terminal_state(
        n_buyers in 2usize..=3,
        n_sellers in 2usize..=3,
        n_orders in 1u8..=6,
        actions in prop::collection::vec(action_strategy(3, 3, 6), 1..=40),
    ) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);

        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let token_id = sac.address();
        let admin = StellarAssetClient::new(&env, &token_id);
        let token = TokenClient::new(&env, &token_id);

        let buyers: Vec<Address> = (0..n_buyers).map(|_| Address::generate(&env)).collect();
        let sellers: Vec<Address> = (0..n_sellers).map(|_| Address::generate(&env)).collect();
        for b in &buyers {
            admin.mint(b, &INITIAL_BALANCE);
        }

        let contract = env.register(
            QuayProtect,
            (&token_id, &CAP, &MIN_ACCEPT, &MAX_ACCEPT, &MIN_RELEASE, &MAX_RELEASE),
        );
        let client = QuayProtectClient::new(&env, &contract);

        let total_supply: i128 = INITIAL_BALANCE * (n_buyers as i128);
        let mut model: BTreeMap<u8, ModelOrder> = BTreeMap::new();
        let mut prev_buyers: Vec<i128> = buyers.iter().map(|a| token.balance(a)).collect();
        let mut prev_sellers: Vec<i128> = sellers.iter().map(|a| token.balance(a)).collect();

        for action in &actions {
            match *action {
                Action::Pay { buyer, seller, order, amount, accept_secs, release_secs } => {
                    let b = buyer % n_buyers;
                    let s = seller % n_sellers;
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    if client.try_pay(&buyers[b], &sellers[s], &id, &amount, &accept_secs, &release_secs).is_ok() {
                        model.insert(o, ModelOrder {
                            buyer: b,
                            seller: s,
                            amount,
                            refunded: 0,
                            released: 0,
                            terminal_snapshot: None,
                        });
                    }
                }
                Action::Accept(order) => {
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    let _ = client.try_accept(&id);
                }
                Action::Refund(order, amount) => {
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    if client.try_refund(&id, &amount).is_ok() {
                        if let Some(m) = model.get_mut(&o) {
                            m.refunded += amount;
                        }
                    }
                }
                Action::Reclaim(order) => {
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    if client.try_reclaim(&id).is_ok() {
                        if let Some(m) = model.get_mut(&o) {
                            m.refunded = m.amount - m.released;
                        }
                    }
                }
                Action::Confirm(order) => {
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    if client.try_confirm(&id).is_ok() {
                        if let Some(m) = model.get_mut(&o) {
                            m.released = m.amount - m.refunded;
                        }
                    }
                }
                Action::Release(order) => {
                    let o = order % n_orders;
                    let id = BytesN::from_array(&env, &[o; 32]);
                    if client.try_release(&id).is_ok() {
                        if let Some(m) = model.get_mut(&o) {
                            m.released = m.amount - m.refunded;
                        }
                    }
                }
                Action::Advance(secs) => {
                    let now = env.ledger().timestamp();
                    env.ledger().set_timestamp(now.saturating_add(secs));
                }
            }

            // Invariant 1 & 2 & 4: per-order conservation, contract balance, terminal finality.
            let mut expected_contract = 0i128;
            for (o, m) in model.iter_mut() {
                let id = BytesN::from_array(&env, &[*o; 32]);
                let stored = client.get_order(&id);
                prop_assert_eq!(m.amount, m.refunded + m.released + stored.remaining);
                prop_assert_eq!(stored.remaining == 0, is_terminal(stored.state));
                if let Some(ref prev) = m.terminal_snapshot {
                    prop_assert_eq!(prev, &stored, "terminal order mutated");
                } else if is_terminal(stored.state) {
                    m.terminal_snapshot = Some(stored.clone());
                }
                if !is_terminal(stored.state) {
                    expected_contract += stored.remaining;
                }
            }
            prop_assert_eq!(token.balance(&contract), expected_contract);

            // Invariant 3: total supply across all actors + contract is constant.
            let cur_buyers: Vec<i128> = buyers.iter().map(|a| token.balance(a)).collect();
            let cur_sellers: Vec<i128> = sellers.iter().map(|a| token.balance(a)).collect();
            let total_now: i128 =
                cur_buyers.iter().sum::<i128>() + cur_sellers.iter().sum::<i128>() + token.balance(&contract);
            prop_assert_eq!(total_now, total_supply);

            // Invariant 5: a balance only rises for the buyer or seller of the order acted on.
            let acted = |o: u8| model.get(&(o % n_orders));
            for i in 0..n_buyers {
                if cur_buyers[i] > prev_buyers[i] {
                    let owner = match *action {
                        Action::Refund(o, _) | Action::Reclaim(o) => acted(o).map(|m| m.buyer),
                        _ => None,
                    };
                    prop_assert_eq!(owner, Some(i));
                }
            }
            for i in 0..n_sellers {
                if cur_sellers[i] > prev_sellers[i] {
                    let owner = match *action {
                        Action::Confirm(o) | Action::Release(o) => acted(o).map(|m| m.seller),
                        _ => None,
                    };
                    prop_assert_eq!(owner, Some(i));
                }
            }

            prev_buyers = cur_buyers;
            prev_sellers = cur_sellers;
        }

        // End-of-case drain: advance past all windows and reclaim/release every order.
        let now = env.ledger().timestamp();
        env.ledger().set_timestamp(now.saturating_add(MAX_ACCEPT + MAX_RELEASE + 10));
        for o in model.keys() {
            let id = BytesN::from_array(&env, &[*o; 32]);
            let _ = client.try_reclaim(&id);
            let _ = client.try_release(&id);
            let stored = client.get_order(&id);
            prop_assert!(is_terminal(stored.state));
        }
        prop_assert_eq!(token.balance(&contract), 0);
    }
}
