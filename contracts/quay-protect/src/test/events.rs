use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, BytesN, Env, Event};

use crate::events::{Accepted, Confirmed, Paid, Reclaimed, Refunded, Released};
use crate::{QuayProtect, QuayProtectClient};

const START: u64 = 1_700_000_000;

struct Setup<'a> {
    env: Env,
    client: QuayProtectClient<'a>,
    buyer: Address,
    seller: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &10_000);
    let contract = env.register(
        QuayProtect,
        (sac.address(), 1_000i128, 60u64, 86_400u64, 60u64, 86_400u64),
    );
    let client = QuayProtectClient::new(&env, &contract);
    Setup {
        env,
        client,
        buyer,
        seller,
    }
}

impl Setup<'_> {
    fn id(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    fn pay(&self, id: &BytesN<32>) {
        self.client
            .pay(&self.buyer, &self.seller, id, &1_000, &600, &900);
    }

    /// The last call published exactly this event.
    fn published(&self, event: impl Event) {
        let id = &self.client.address;
        assert_eq!(
            self.env.events().all().filter_by_contract(id),
            [event.to_xdr(&self.env, id)]
        );
    }
}

#[test]
fn paid_accepted_refunded_confirmed_each_publish_one_event() {
    let s = setup();
    let id = s.id(1);

    s.pay(&id);
    s.published(Paid {
        seller: s.seller.clone(),
        order_id: id.clone(),
        buyer: s.buyer.clone(),
        amount: 1_000,
        remaining: 1_000,
        accept_deadline: START + 600,
    });

    s.client.accept(&id);
    s.published(Accepted {
        seller: s.seller.clone(),
        order_id: id.clone(),
        buyer: s.buyer.clone(),
        amount: 0,
        remaining: 1_000,
        release_at: START + 900,
    });

    s.client.refund(&id, &250);
    s.published(Refunded {
        seller: s.seller.clone(),
        order_id: id.clone(),
        buyer: s.buyer.clone(),
        amount: 250,
        remaining: 750,
    });

    s.client.confirm(&id);
    s.published(Confirmed {
        seller: s.seller.clone(),
        order_id: id.clone(),
        buyer: s.buyer.clone(),
        amount: 750,
        remaining: 0,
    });
}

#[test]
fn reclaimed_and_released_publish_one_event() {
    let s = setup();
    let reclaimed = s.id(2);
    let released = s.id(3);
    s.pay(&reclaimed);
    s.pay(&released);
    s.client.accept(&released);

    s.env.ledger().set_timestamp(START + 901);
    s.client.reclaim(&reclaimed);
    s.published(Reclaimed {
        seller: s.seller.clone(),
        order_id: reclaimed.clone(),
        buyer: s.buyer.clone(),
        amount: 1_000,
        remaining: 0,
    });

    s.client.release(&released);
    s.published(Released {
        seller: s.seller.clone(),
        order_id: released.clone(),
        buyer: s.buyer.clone(),
        amount: 1_000,
        remaining: 0,
    });
}

#[test]
fn a_failing_call_publishes_nothing() {
    let s = setup();
    let id = s.id(4);
    s.pay(&id);
    s.env.ledger().set_timestamp(START + 601);
    assert!(s.client.try_accept(&id).is_err());
    assert!(s
        .env
        .events()
        .all()
        .filter_by_contract(&s.client.address)
        .events()
        .is_empty());
}
