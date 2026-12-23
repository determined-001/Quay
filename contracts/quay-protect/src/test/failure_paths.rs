//! Adversarial failure-path unit tests for `quay-protect` (issue 9.15 / #637).
//!

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env};

use crate::errors::Error;
use crate::types::{Order, OrderState};
use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000; // 100 USDC (7 decimals)
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;

struct Harness<'a> {
    env: Env,
    client: QuayProtectClient<'a>,
    token: TokenClient<'a>,
    contract: Address,
    buyer: Address,
    seller: Address,
    third: Address,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Snapshot {
    buyer: i128,
    seller: i128,
    third: i128,
    contract: i128,
    order: Option<Order>,
}

fn setup<'a>() -> Harness<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer.clone());
    let token_id = sac.address();
    let admin = StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let third = Address::generate(&env);
    admin.mint(&buyer, &10_000_000_000);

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

    Harness {
        env,
        client,
        token,
        contract,
        buyer,
        seller,
        third,
    }
}

fn order_id(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn snapshot(h: &Harness, id: &BytesN<32>) -> Snapshot {
    Snapshot {
        buyer: h.token.balance(&h.buyer),
        seller: h.token.balance(&h.seller),
        third: h.token.balance(&h.third),
        contract: h.token.balance(&h.contract),
        order: h.client.try_get_order(id).ok().and_then(Result::ok),
    }
}

fn assert_unchanged(before: &Snapshot, after: &Snapshot) {
    assert_eq!(
        before, after,
        "failing call mutated balances or order state"
    );
}

#[test]
fn double_refund_and_over_refund_fail_cleanly() {
    let h = setup();
    let id = order_id(&h.env, 1);
    h.client
        .pay(&h.buyer, &h.seller, &id, &1_000, &3_600, &3_600);

    h.client.refund(&id, &600);
    let before = snapshot(&h, &id);
    assert_eq!(
        h.client.try_refund(&id, &401),
        Err(Ok(Error::RefundExceedsRemaining))
    );
    assert_unchanged(&before, &snapshot(&h, &id));

    h.client.refund(&id, &400);
    let closed = snapshot(&h, &id);
    assert_eq!(h.client.try_refund(&id, &1), Err(Ok(Error::OrderClosed)));
    assert_unchanged(&closed, &snapshot(&h, &id));
}

#[test]
fn refund_only_credits_paying_buyer() {
    let h = setup();
    let id = order_id(&h.env, 2);
    h.client.pay(&h.buyer, &h.seller, &id, &500, &3_600, &3_600);

    let before = snapshot(&h, &id);
    h.client.refund(&id, &500);
    let after = snapshot(&h, &id);

    assert_eq!(after.buyer, before.buyer + 500);
    assert_eq!(after.seller, before.seller);
    assert_eq!(after.third, before.third);
    assert_eq!(after.contract, before.contract - 500);
}

#[test]
fn reclaim_after_accept_and_accept_after_deadline() {
    let h = setup();
    let id1 = order_id(&h.env, 3);
    h.client
        .pay(&h.buyer, &h.seller, &id1, &500, &3_600, &3_600);
    h.client.accept(&id1);

    h.env.ledger().set_timestamp(1_700_000_000 + 86_400);
    let before = snapshot(&h, &id1);
    assert_eq!(h.client.try_reclaim(&id1), Err(Ok(Error::NotHeld)));
    assert_unchanged(&before, &snapshot(&h, &id1));

    let id2 = order_id(&h.env, 4);
    let start = h.env.ledger().timestamp();
    h.client
        .pay(&h.buyer, &h.seller, &id2, &500, &3_600, &3_600);
    h.env.ledger().set_timestamp(start + 3_601);

    let before_accept = snapshot(&h, &id2);
    assert_eq!(
        h.client.try_accept(&id2),
        Err(Ok(Error::AcceptDeadlinePassed))
    );
    assert_unchanged(&before_accept, &snapshot(&h, &id2));

    h.client.reclaim(&id2);
    assert_eq!(h.client.get_order(&id2).state, OrderState::Reclaimed);
}

#[test]
fn early_release_confirm_before_accept_and_reclaim_before_deadline() {
    let h = setup();
    let id = order_id(&h.env, 5);
    let start = h.env.ledger().timestamp();
    h.client.pay(&h.buyer, &h.seller, &id, &500, &3_600, &7_200);

    let before_confirm = snapshot(&h, &id);
    assert_eq!(h.client.try_confirm(&id), Err(Ok(Error::NotAccepted)));
    assert_unchanged(&before_confirm, &snapshot(&h, &id));

    let before_reclaim = snapshot(&h, &id);
    assert_eq!(
        h.client.try_reclaim(&id),
        Err(Ok(Error::AcceptDeadlineNotPassed))
    );
    assert_unchanged(&before_reclaim, &snapshot(&h, &id));

    h.client.accept(&id);
    h.env.ledger().set_timestamp(start + 7_199);
    let before_release = snapshot(&h, &id);
    assert_eq!(h.client.try_release(&id), Err(Ok(Error::ReleaseNotDue)));
    assert_unchanged(&before_release, &snapshot(&h, &id));
}

#[test]
fn unknown_order_id_returns_order_not_found() {
    let h = setup();
    let missing = order_id(&h.env, 99);
    let before = snapshot(&h, &missing);

    assert_eq!(h.client.try_accept(&missing), Err(Ok(Error::OrderNotFound)));
    assert_eq!(
        h.client.try_refund(&missing, &1),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(
        h.client.try_reclaim(&missing),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(
        h.client.try_confirm(&missing),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(
        h.client.try_release(&missing),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(
        h.client.try_get_order(&missing),
        Err(Ok(Error::OrderNotFound))
    );
    assert_unchanged(&before, &snapshot(&h, &missing));
}

#[test]
fn terminal_state_matrix_rejects_all_five_actions_and_pay_reuse() {
    let h = setup();
    let base = h.env.ledger().timestamp();

    let refunded = order_id(&h.env, 10);
    h.client
        .pay(&h.buyer, &h.seller, &refunded, &500, &3_600, &3_600);
    h.client.refund(&refunded, &500);

    let reclaimed = order_id(&h.env, 11);
    h.client
        .pay(&h.buyer, &h.seller, &reclaimed, &500, &3_600, &3_600);
    h.env.ledger().set_timestamp(base + 3_601);
    h.client.reclaim(&reclaimed);

    let released = order_id(&h.env, 12);
    h.client
        .pay(&h.buyer, &h.seller, &released, &500, &3_600, &3_600);
    h.client.accept(&released);
    h.client.confirm(&released);

    // 3 terminal states x 5 actions = 15 cases + pay reuse check on each.
    for id in [&refunded, &reclaimed, &released] {
        let before = snapshot(&h, id);
        assert_eq!(h.client.try_accept(id), Err(Ok(Error::NotHeld)));
        assert_eq!(h.client.try_refund(id, &1), Err(Ok(Error::OrderClosed)));
        assert_eq!(h.client.try_reclaim(id), Err(Ok(Error::NotHeld)));
        assert_eq!(h.client.try_confirm(id), Err(Ok(Error::NotAccepted)));
        assert_eq!(h.client.try_release(id), Err(Ok(Error::NotAccepted)));
        assert_eq!(
            h.client
                .try_pay(&h.buyer, &h.seller, id, &500, &3_600, &3_600),
            Err(Ok(Error::OrderExists))
        );
        assert_unchanged(&before, &snapshot(&h, id));
    }
}
