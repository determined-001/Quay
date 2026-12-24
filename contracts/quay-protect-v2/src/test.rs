extern crate std;

use k256::ecdsa::SigningKey;
use proptest::prelude::*;
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{
    contract, contractimpl, symbol_short, vec, Address, Bytes, BytesN, Env, IntoVal,
};

use crate::{Config, Error, OrderState, QuayProtectV2, QuayProtectV2Client, RefundTo, Terms};

const NOW: u64 = 1_800_000_000;
const HOUR: u64 = 3_600;
const PRICE: i128 = 50_000_000;
const ARC: u32 = 26;

/// Stands in for Circle's messenger: takes the approved USDC and remembers where it was headed.
#[contract]
struct Messenger;

#[contractimpl]
impl Messenger {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    ) {
        caller.require_auth();
        assert_eq!(amount % 10, 0);
        assert_eq!(destination_caller, BytesN::from_array(&env, &[0; 32]));
        assert_eq!(min_finality_threshold, 2000);
        // Circle's own rule: `InsufficientMaxFee`.
        assert!(max_fee >= Self::get_min_fee_amount(env.clone(), burn_token.clone(), amount));
        let this = env.current_contract_address();
        TokenClient::new(&env, &burn_token).transfer_from(&this, &caller, &this, &amount);
        env.storage().instance().set(
            &symbol_short!("last"),
            &(destination_domain, mint_recipient, amount),
        );
    }

    pub fn get_min_fee_amount(env: Env, _burn_token: Address, _amount: i128) -> i128 {
        env.storage()
            .instance()
            .get(&symbol_short!("fee"))
            .unwrap_or(0)
    }

    pub fn set_fee(env: Env, fee: i128) {
        env.storage().instance().set(&symbol_short!("fee"), &fee);
    }

    pub fn last(env: Env) -> (u32, BytesN<32>, i128) {
        env.storage()
            .instance()
            .get(&symbol_short!("last"))
            .unwrap()
    }
}

/// Stands in for the arrival contract, with the same authorisation and the same checks after it.
#[contract]
struct Arrival;

#[contractimpl]
impl Arrival {
    pub fn arrive(env: Env, usdc: Address, adapter: Address, amount: i128, min_shares: i128) {
        let this = env.current_contract_address();
        let before = TokenClient::new(&env, &usdc).balance(&this) - amount;
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: usdc.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: (this.clone(), adapter.clone(), amount).into_val(&env),
                },
                sub_invocations: vec![&env],
            }),
        ]);
        let shares =
            QuayProtectV2Client::new(&env, &adapter).deposit(&this, &adapter, &amount, &min_shares);
        assert!(shares > 0 && shares >= min_shares);
        assert_eq!(TokenClient::new(&env, &usdc).balance(&this), before);
    }
}

struct World<'a> {
    env: Env,
    quay: QuayProtectV2Client<'a>,
    usdc: TokenClient<'a>,
    messenger: MessengerClient<'a>,
    arrival: ArrivalClient<'a>,
    buyer: Address,
    seller: Address,
    referee: Address,
    evm: SigningKey,
}

impl World<'_> {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(NOW);
        let usdc = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let messenger = env.register(Messenger, ());
        let arrival = env.register(Arrival, ());
        let quay = env.register(QuayProtectV2, (config(&env, &usdc, &messenger),));
        let buyer = Address::generate(&env);
        for to in [&buyer, &arrival] {
            StellarAssetClient::new(&env, &usdc)
                .mock_all_auths()
                .mint(to, &(PRICE * 10));
        }
        World {
            quay: QuayProtectV2Client::new(&env, &quay),
            usdc: TokenClient::new(&env, &usdc),
            messenger: MessengerClient::new(&env, &messenger),
            arrival: ArrivalClient::new(&env, &arrival),
            seller: Address::generate(&env),
            referee: Address::generate(&env),
            evm: SigningKey::from_slice(&[7; 32]).unwrap(),
            buyer,
            env,
        }
    }

    fn id(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    fn evm_address(&self) -> BytesN<32> {
        let point = self.evm.verifying_key().to_encoded_point(false);
        let key = Bytes::from_slice(&self.env, &point.as_bytes()[1..]);
        let mut out = self.env.crypto().keccak256(&key).to_array();
        out[..12].fill(0);
        BytesN::from_array(&self.env, &out)
    }

    fn terms(&self, refund_to: RefundTo) -> Terms {
        Terms {
            order_id: self.id(1),
            seller: self.seller.clone(),
            amount: PRICE,
            accept_secs: HOUR,
            release_secs: HOUR,
            refund_to,
            referee: Some(self.referee.clone()),
        }
    }

    fn local(&self) -> Terms {
        self.terms(RefundTo::Stellar(self.buyer.clone()))
    }

    fn remote(&self) -> Terms {
        self.terms(RefundTo::Cctp(ARC, self.evm_address()))
    }

    fn pay(&self, terms: &Terms) {
        self.quay.mock_all_auths().pay(&self.buyer, terms);
    }

    fn arrive(&self, amount: i128, ticket: i128) {
        // No mocked signatures: it has to work with what the arrival contract authorises.
        self.arrival
            .arrive(&self.usdc.address, &self.quay.address, &amount, &ticket);
    }

    fn wait(&self, secs: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + secs);
    }

    /// `personal_sign`, as an EVM wallet does it.
    fn sign(&self, key: &SigningKey, text: &Bytes) -> (BytesN<64>, u32) {
        let mut signed = Bytes::from_slice(
            &self.env,
            std::format!("\x19Ethereum Signed Message:\n{}", text.len()).as_bytes(),
        );
        signed.append(text);
        let digest = self.env.crypto().keccak256(&signed).to_array();
        let (signature, recovery) = key.sign_prehash_recoverable(&digest).unwrap();
        (
            BytesN::from_array(&self.env, &signature.to_bytes().into()),
            u32::from(recovery.to_byte()),
        )
    }

    fn state(&self) -> OrderState {
        self.quay.get_order(&self.id(1)).state
    }

    fn held(&self) -> i128 {
        self.usdc.balance(&self.quay.address)
    }
}

fn config(env: &Env, usdc: &Address, messenger: &Address) -> Config {
    Config {
        token: usdc.clone(),
        messenger: messenger.clone(),
        domains: vec![env, ARC],
        max_amount: 10_000_000_000,
        min_accept_secs: 60,
        max_accept_secs: 7 * 86_400,
        min_release_secs: 60,
        max_release_secs: 14 * 86_400,
        referee_secs: 7 * 86_400,
    }
}

#[test]
fn arrives_protected_and_the_seller_is_paid() {
    let w = World::new();
    let ticket = w.quay.register(&w.remote());
    assert!(ticket > 0);
    w.arrive(PRICE, ticket);
    assert_eq!((w.state(), w.held()), (OrderState::Held, PRICE));

    w.quay.mock_all_auths().accept(&w.id(1));
    assert_eq!(w.quay.try_release(&w.id(1)), Err(Ok(Error::ReleaseNotDue)));
    w.wait(HOUR);
    w.quay.release(&w.id(1));
    assert_eq!((w.usdc.balance(&w.seller), w.held()), (PRICE, 0));
}

#[test]
fn an_ignored_payment_goes_back_to_the_chain_it_came_from() {
    let w = World::new();
    w.arrive(PRICE, w.quay.register(&w.remote()));
    w.wait(HOUR);
    assert_eq!(
        w.quay.try_reclaim(&w.id(1)),
        Err(Ok(Error::AcceptDeadlineNotPassed))
    );
    w.wait(1);
    w.quay.reclaim(&w.id(1));
    assert_eq!(w.messenger.last(), (ARC, w.evm_address(), PRICE));
    assert_eq!((w.state(), w.held()), (OrderState::Reclaimed, 0));
}

#[test]
fn a_fee_circle_adds_later_does_not_block_refunds() {
    let w = World::new();
    w.arrive(PRICE, w.quay.register(&w.remote()));
    w.messenger.set_fee(&5_000);
    w.quay.mock_all_auths().refund(&w.id(1), &10_000_000);
    w.wait(HOUR + 1);
    w.quay.reclaim(&w.id(1));
    assert_eq!(w.messenger.last().2, PRICE - 10_000_000);
    assert_eq!(w.held(), 0);
}

#[test]
fn money_that_cannot_open_its_order_can_go_back_at_once() {
    let w = World::new();
    let ticket = w.quay.register(&w.remote());
    w.arrive(PRICE, ticket);
    // Paid twice, then paid short with a rest that cannot cross chains.
    w.arrive(PRICE, ticket);
    w.arrive(PRICE - 3, ticket);
    assert_eq!(w.held(), PRICE * 3 - 3);
    assert_eq!(w.quay.get_order(&w.id(1)).remaining, PRICE);

    for (number, amount) in [(1u32, PRICE), (2, PRICE - 3)] {
        let mut seed = Bytes::from(w.id(1));
        seed.extend_from_slice(&number.to_be_bytes());
        let mut id = w.env.crypto().sha256(&seed).to_array();
        id[..8].fill(0);
        let id = BytesN::from_array(&w.env, &id);
        assert_eq!(w.quay.get_order(&id).remaining, amount);
        assert_eq!(
            w.quay.mock_all_auths().try_accept(&id),
            Err(Ok(Error::AcceptDeadlinePassed))
        );
        w.quay.reclaim(&id);
        assert_eq!(w.messenger.last().2, amount - amount % 10);
    }
    // The first order is untouched, plus the seven units that cannot cross.
    assert_eq!(w.held(), PRICE + 7);
}

#[test]
fn an_order_id_taken_by_someone_else_does_not_strand_the_buyer() {
    let w = World::new();
    let ticket = w.quay.register(&w.remote());
    let mut squat = w.local();
    squat.amount = 1;
    w.pay(&squat);
    w.arrive(PRICE, ticket);
    assert_eq!(w.held(), PRICE + 1);
    assert_eq!(w.quay.get_order(&w.id(1)).amount, 1);
}

#[test]
fn an_arrival_without_registered_terms_takes_nothing() {
    let w = World::new();
    let before = w.usdc.balance(&w.arrival.address);
    assert!(w
        .arrival
        .try_arrive(&w.usdc.address, &w.quay.address, &PRICE, &5)
        .is_err());
    assert_eq!(w.usdc.balance(&w.arrival.address), before);
}

#[test]
fn every_term_changes_the_ticket() {
    let w = World::new();
    let base = w.remote();
    let ticket = w.quay.register(&base);
    assert_eq!(w.quay.register(&base), ticket);
    assert_eq!(w.quay.get_terms(&ticket), base);
    let changes: [fn(&World, &mut Terms); 7] = [
        |w, t| t.order_id = w.id(2),
        |w, t| t.seller = w.buyer.clone(),
        |_, t| t.amount += 10,
        |_, t| t.accept_secs += 1,
        |_, t| t.release_secs += 1,
        |w, t| t.refund_to = RefundTo::Stellar(w.buyer.clone()),
        |_, t| t.referee = None,
    ];
    for change in changes {
        let mut terms = base.clone();
        change(&w, &mut terms);
        assert_ne!(w.quay.register(&terms), ticket);
    }
}

#[test]
fn nobody_can_deposit_someone_elses_money() {
    let w = World::new();
    let ticket = w.quay.register(&w.local());
    assert!(w
        .quay
        .try_deposit(&w.buyer, &w.quay.address, &PRICE, &ticket)
        .is_err());
}

#[test]
fn an_evm_buyer_confirms_with_a_signature() {
    let w = World::new();
    w.arrive(PRICE, w.quay.register(&w.remote()));
    let (signature, recovery) = w.sign(&w.evm, &w.quay.confirm_message(&w.id(1)));
    assert_eq!(
        w.quay.try_confirm_evm(&w.id(1), &signature, &recovery),
        Err(Ok(Error::NotAccepted))
    );
    w.quay.mock_all_auths().accept(&w.id(1));

    let stranger = SigningKey::from_slice(&[8; 32]).unwrap();
    let (forged, forged_recovery) = w.sign(&stranger, &w.quay.confirm_message(&w.id(1)));
    let (other, other_recovery) = w.sign(&w.evm, &w.quay.confirm_message(&w.id(2)));
    let (wrong_ask, wrong_ask_recovery) = w.sign(&w.evm, &w.quay.dispute_message(&w.id(1)));
    for (bad, id) in [
        (forged, forged_recovery),
        (other, other_recovery),
        (wrong_ask, wrong_ask_recovery),
        (signature.clone(), 2),
    ] {
        assert_eq!(
            w.quay.try_confirm_evm(&w.id(1), &bad, &id),
            Err(Ok(Error::BadSignature))
        );
    }
    assert_eq!(
        w.quay.mock_all_auths().try_confirm(&w.id(1)),
        Err(Ok(Error::WrongBuyerKind))
    );

    w.quay.confirm_evm(&w.id(1), &signature, &recovery);
    assert_eq!(w.usdc.balance(&w.seller), PRICE);
    assert_eq!(
        w.quay.try_confirm_evm(&w.id(1), &signature, &recovery),
        Err(Ok(Error::NotAccepted))
    );
}

#[test]
fn a_signature_for_another_deployment_is_refused() {
    let w = World::new();
    let other = w.env.register(
        QuayProtectV2,
        (config(&w.env, &w.usdc.address, &w.messenger.address),),
    );
    let text = QuayProtectV2Client::new(&w.env, &other).confirm_message(&w.id(1));
    assert_ne!(text, w.quay.confirm_message(&w.id(1)));
    w.arrive(PRICE, w.quay.register(&w.remote()));
    w.quay.mock_all_auths().accept(&w.id(1));
    let (signature, recovery) = w.sign(&w.evm, &text);
    assert_eq!(
        w.quay.try_confirm_evm(&w.id(1), &signature, &recovery),
        Err(Ok(Error::BadSignature))
    );
}

#[test]
fn a_referee_splits_a_dispute_between_buyer_and_seller_only() {
    let w = World::new();
    w.arrive(PRICE, w.quay.register(&w.remote()));
    let quay = w.quay.mock_all_auths();
    quay.accept(&w.id(1));
    assert_eq!(
        quay.try_resolve(&w.id(1), &PRICE),
        Err(Ok(Error::NotDisputed))
    );

    let (signature, recovery) = w.sign(&w.evm, &w.quay.dispute_message(&w.id(1)));
    w.quay.dispute_evm(&w.id(1), &signature, &recovery);
    w.wait(HOUR * 2);
    assert_eq!(quay.try_release(&w.id(1)), Err(Ok(Error::ReleaseNotDue)));

    for (to_buyer, error) in [
        (-10, Error::InvalidAmount),
        (15, Error::InvalidAmount),
        (PRICE + 10, Error::RefundExceedsRemaining),
    ] {
        assert_eq!(quay.try_resolve(&w.id(1), &to_buyer), Err(Ok(error)));
    }
    // Without the referee's signature.
    assert!(w
        .quay
        .mock_auths(&[])
        .try_resolve(&w.id(1), &PRICE)
        .is_err());

    quay.resolve(&w.id(1), &20_000_000);
    assert_eq!(w.messenger.last().2, 20_000_000);
    assert_eq!(w.usdc.balance(&w.seller), PRICE - 20_000_000);
    assert_eq!((w.state(), w.held()), (OrderState::Resolved, 0));
}

#[test]
fn a_silent_referee_cannot_hold_the_money() {
    let w = World::new();
    w.pay(&w.local());
    let quay = w.quay.mock_all_auths();
    quay.accept(&w.id(1));
    quay.dispute(&w.id(1));
    w.wait(7 * 86_400);
    assert_eq!(quay.try_release(&w.id(1)), Err(Ok(Error::ReleaseNotDue)));
    w.wait(1);
    assert_eq!(
        quay.try_resolve(&w.id(1), &PRICE),
        Err(Ok(Error::RulingTooLate))
    );
    w.quay.release(&w.id(1));
    assert_eq!(w.usdc.balance(&w.seller), PRICE);
}

#[test]
fn a_dispute_never_pays_the_seller_sooner() {
    let w = World::new();
    let mut terms = w.local();
    terms.release_secs = 14 * 86_400;
    w.pay(&terms);
    let quay = w.quay.mock_all_auths();
    quay.accept(&w.id(1));
    quay.dispute(&w.id(1));
    // The referee's own time is over, but without the dispute the seller would still be waiting.
    w.wait(8 * 86_400);
    assert_eq!(quay.try_release(&w.id(1)), Err(Ok(Error::ReleaseNotDue)));
    quay.resolve(&w.id(1), &PRICE);
    assert_eq!(w.usdc.balance(&w.buyer), PRICE * 10);
}

#[test]
fn a_dispute_needs_a_referee_and_an_open_window() {
    let w = World::new();
    let quay = w.quay.mock_all_auths();
    let mut plain = w.local();
    plain.referee = None;
    w.pay(&plain);
    quay.accept(&w.id(1));
    assert_eq!(quay.try_dispute(&w.id(1)), Err(Ok(Error::NoReferee)));

    let mut late = w.local();
    late.order_id = w.id(2);
    w.pay(&late);
    assert_eq!(quay.try_dispute(&w.id(2)), Err(Ok(Error::NotAccepted)));
    quay.accept(&w.id(2));
    w.wait(HOUR);
    assert_eq!(quay.try_dispute(&w.id(2)), Err(Ok(Error::DisputeTooLate)));
}

#[test]
fn someone_else_can_pay_but_the_refund_goes_to_the_buyer() {
    let w = World::new();
    let mut terms = w.local();
    let friend = Address::generate(&w.env);
    terms.refund_to = RefundTo::Stellar(friend.clone());
    w.pay(&terms);
    let quay = w.quay.mock_all_auths();
    quay.accept(&w.id(1));
    quay.refund(&w.id(1), &3);
    quay.refund(&w.id(1), &(PRICE - 3));
    assert_eq!(w.usdc.balance(&friend), PRICE);
    assert_eq!((w.state(), w.held()), (OrderState::Refunded, 0));
    assert_eq!(quay.try_refund(&w.id(1), &1), Err(Ok(Error::OrderClosed)));
}

#[test]
fn bad_terms_are_refused_before_anyone_pays() {
    let w = World::new();
    type Change = fn(&World, &mut Terms);
    let cases: [(Change, Error); 13] = [
        (|_, t| t.amount = 0, Error::InvalidAmount),
        (|_, t| t.amount = 15, Error::InvalidAmount),
        (|_, t| t.amount = 10_000_000_010, Error::AmountAboveCap),
        (|_, t| t.accept_secs = 59, Error::AcceptWindowOutOfBounds),
        (|_, t| t.release_secs = 59, Error::ReleaseWindowOutOfBounds),
        (|w, t| t.order_id = w.id(0), Error::ReservedOrderId),
        (|w, t| t.seller = w.quay.address.clone(), Error::SelfPayment),
        (
            |w, t| t.referee = Some(w.seller.clone()),
            Error::SelfPayment,
        ),
        (
            |w, t| t.refund_to = RefundTo::Stellar(w.seller.clone()),
            Error::SelfPayment,
        ),
        (
            |w, t| t.refund_to = RefundTo::Stellar(w.referee.clone()),
            Error::SelfPayment,
        ),
        (
            |w, t| t.refund_to = RefundTo::Cctp(5, w.evm_address()),
            Error::BadRefundAddress,
        ),
        (
            |w, t| t.refund_to = RefundTo::Cctp(ARC, w.id(9)),
            Error::BadRefundAddress,
        ),
        (
            |w, t| t.refund_to = RefundTo::Cctp(ARC, w.id(0)),
            Error::BadRefundAddress,
        ),
    ];
    for (change, error) in cases {
        let mut terms = w.remote();
        change(&w, &mut terms);
        assert_eq!(w.quay.try_register(&terms), Err(Ok(error)));
        assert_eq!(
            w.quay.mock_all_auths().try_pay(&w.buyer, &terms),
            Err(Ok(error))
        );
    }
    assert_eq!(w.held(), 0);
}

#[test]
fn only_the_seller_accepts_and_refunds() {
    let w = World::new();
    w.pay(&w.local());
    let nobody = w.quay.mock_auths(&[]);
    assert!(nobody.try_accept(&w.id(1)).is_err());
    assert!(nobody.try_refund(&w.id(1), &PRICE).is_err());
    w.quay.mock_all_auths().accept(&w.id(1));
    assert!(nobody.try_confirm(&w.id(1)).is_err());
    assert!(nobody.try_dispute(&w.id(1)).is_err());
    assert_eq!(w.held(), PRICE);
}

#[test]
#[should_panic]
fn windows_longer_than_the_limit_are_refused_at_deploy() {
    let w = World::new();
    let mut bad = config(&w.env, &w.usdc.address, &w.messenger.address);
    bad.referee_secs += 1;
    w.env.register(QuayProtectV2, (bad,));
}

#[derive(Clone, Debug)]
enum Act {
    Pay(u8, bool, bool),
    Arrive(u8, i128),
    Accept(u8),
    Refund(u8, i128),
    Reclaim(u8),
    Confirm(u8),
    Dispute(u8),
    Resolve(u8, i128),
    Release(u8),
    Wait(u64),
}

/// Weighted so that most cases get past accept, and many reach a ruling.
fn act() -> impl Strategy<Value = Act> {
    let order = || 1u8..=2;
    let amount = || prop_oneof![Just(PRICE), Just(PRICE / 2), 1i128..=PRICE + 20];
    prop_oneof![
        3 => (order(), any::<bool>(), prop::bool::weighted(0.8)).prop_map(|(o, r, f)| Act::Pay(o, r, f)),
        3 => (order(), amount()).prop_map(|(o, a)| Act::Arrive(o, a)),
        4 => order().prop_map(Act::Accept),
        1 => (order(), amount()).prop_map(|(o, a)| Act::Refund(o, a)),
        2 => order().prop_map(Act::Reclaim),
        1 => order().prop_map(Act::Confirm),
        4 => order().prop_map(Act::Dispute),
        3 => (order(), prop_oneof![1 => Just(0), 3 => amount()]).prop_map(|(o, a)| Act::Resolve(o, a)),
        2 => order().prop_map(Act::Release),
        3 => prop_oneof![4 => 1u64..=HOUR / 2, 1 => 1u64..=8 * 86_400].prop_map(Act::Wait),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// Whatever happens, in any order: the contract holds exactly what its open orders say, a
    /// closed order never changes, and time alone is enough to empty it.
    #[test]
    fn no_sequence_of_calls_loses_or_makes_money(acts in prop::collection::vec(act(), 10..=60)) {
        let w = World::new();
        let quay = w.quay.mock_all_auths();
        let mut closed: std::collections::BTreeMap<[u8; 32], crate::Order> = Default::default();
        let mut strays: std::vec::Vec<BytesN<32>> = std::vec![];
        let mut stray_count = [0u32; 3];
        let supply = |w: &World| {
            [&w.buyer, &w.seller, &w.referee, &w.arrival.address, &w.messenger.address, &w.quay.address]
                .iter()
                .map(|a| w.usdc.balance(a))
                .sum::<i128>()
        };
        let start = supply(&w);
        let terms = |o: u8, remote: bool, referee: bool| {
            let mut t = if remote { w.remote() } else { w.local() };
            t.order_id = w.id(o);
            if !referee {
                t.referee = None;
            }
            t
        };

        for a in acts {
            match a {
                Act::Pay(o, remote, referee) => {
                    let _ = quay.try_pay(&w.buyer, &terms(o, remote, referee));
                }
                Act::Arrive(o, amount) => {
                    let ticket = w.quay.register(&terms(o, true, true));
                    let taken = w.quay.try_get_order(&w.id(o)).is_ok();
                    let paid = w
                        .arrival
                        .try_arrive(&w.usdc.address, &w.quay.address, &amount, &ticket)
                        .is_ok();
                    if paid && (taken || amount != PRICE) {
                        let n = &mut stray_count[usize::from(o)];
                        *n += 1;
                        let mut seed = Bytes::from(w.id(o));
                        seed.extend_from_slice(&n.to_be_bytes());
                        let mut id = w.env.crypto().sha256(&seed).to_array();
                        id[..8].fill(0);
                        strays.push(BytesN::from_array(&w.env, &id));
                    }
                }
                Act::Accept(o) => { let _ = quay.try_accept(&w.id(o)); }
                Act::Refund(o, amount) => { let _ = quay.try_refund(&w.id(o), &amount); }
                Act::Reclaim(o) => { let _ = quay.try_reclaim(&w.id(o)); }
                Act::Confirm(o) => {
                    let (signature, recovery) = w.sign(&w.evm, &w.quay.confirm_message(&w.id(o)));
                    let _ = quay.try_confirm(&w.id(o));
                    let _ = w.quay.try_confirm_evm(&w.id(o), &signature, &recovery);
                }
                Act::Dispute(o) => {
                    let (signature, recovery) = w.sign(&w.evm, &w.quay.dispute_message(&w.id(o)));
                    let _ = quay.try_dispute(&w.id(o));
                    let _ = w.quay.try_dispute_evm(&w.id(o), &signature, &recovery);
                }
                Act::Resolve(o, amount) => { let _ = quay.try_resolve(&w.id(o), &amount); }
                Act::Release(o) => { let _ = w.quay.try_release(&w.id(o)); }
                Act::Wait(secs) => w.wait(secs),
            }

            let mut open = 0;
            for id in (1..=2).map(|o| w.id(o)).chain(strays.iter().cloned()) {
                let Ok(Ok(order)) = w.quay.try_get_order(&id) else { continue };
                open += order.remaining;
                let done = !matches!(
                    order.state,
                    OrderState::Held | OrderState::Accepted | OrderState::Disputed
                );
                prop_assert_eq!(done, order.remaining == 0);
                if done {
                    let before = closed.entry(id.to_array()).or_insert_with(|| order.clone());
                    prop_assert_eq!(&*before, &order);
                }
            }
            prop_assert_eq!(w.held(), open);
            prop_assert_eq!(supply(&w), start);
        }

        w.wait(crate::MAX_TOTAL_SECS + 1);
        let mut dust = 0;
        for id in (1..=2).map(|o| w.id(o)).chain(strays.iter().cloned()) {
            if let Ok(Ok(order)) = w.quay.try_get_order(&id) {
                // A stray below a millionth of a USDC has no way across; larger ones leave a rest.
                if id.to_array().starts_with(&[0; 8]) {
                    dust += order.remaining % 10;
                }
                let _ = w.quay.try_reclaim(&id);
                let _ = w.quay.try_release(&id);
            }
        }
        prop_assert_eq!(w.held(), dust);
        prop_assert_eq!(w.usdc.balance(&w.referee), 0);
    }
}
