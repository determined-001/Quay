//! Who must sign what (9.17). No test here may mock all auths.

use soroban_sdk::testutils::{
    Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger as _, MockAuth, MockAuthInvoke,
};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, BytesN, Env, IntoVal, InvokeError, Symbol, Val, Vec};

use crate::types::OrderState;
use crate::{QuayProtect, QuayProtectClient};

const START: u64 = 1_700_000_000;

struct Setup<'a> {
    env: Env,
    client: QuayProtectClient<'a>,
    token: Address,
    buyer: Address,
    seller: Address,
    stranger: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().set_timestamp(START);
    let admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let stranger = Address::generate(&env);
    StellarAssetClient::new(&env, &token)
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &token,
                fn_name: "mint",
                args: (&buyer, 10_000i128).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .mint(&buyer, &10_000);
    let contract = env.register(
        QuayProtect,
        (token.clone(), 1_000i128, 60u64, 86_400u64, 60u64, 86_400u64),
    );
    let client = QuayProtectClient::new(&env, &contract);
    Setup {
        env,
        client,
        token,
        buyer,
        seller,
        stranger,
    }
}

impl Setup<'_> {
    fn id(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    /// Authorizes exactly one call by exactly one address.
    fn authorize(&self, who: &Address, fn_name: &str, args: Vec<Val>) {
        let transfer = MockAuthInvoke {
            contract: &self.token,
            fn_name: "transfer",
            args: (who, &self.client.address, 500i128).into_val(&self.env),
            sub_invokes: &[],
        };
        let subs: &[MockAuthInvoke] = if fn_name == "pay" {
            core::slice::from_ref(&transfer)
        } else {
            &[]
        };
        self.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.client.address,
                fn_name,
                args,
                sub_invokes: subs,
            },
        }]);
    }

    fn pay_args(&self, id: &BytesN<32>) -> Vec<Val> {
        (&self.buyer, &self.seller, id, 500i128, 600u64, 900u64).into_val(&self.env)
    }

    fn pay(&self, id: &BytesN<32>) {
        self.authorize(&self.buyer, "pay", self.pay_args(id));
        self.client
            .pay(&self.buyer, &self.seller, id, &500, &600, &900);
    }

    fn accept(&self, id: &BytesN<32>) {
        self.authorize(&self.seller, "accept", (id,).into_val(&self.env));
        self.client.accept(id);
    }

    /// Exactly one authorization was required: `who`, for this call.
    fn required(&self, who: &Address, fn_name: &str, args: Vec<Val>) {
        let sub_invocations = if fn_name == "pay" {
            std::vec![AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    self.token.clone(),
                    Symbol::new(&self.env, "transfer"),
                    (who, &self.client.address, 500i128).into_val(&self.env),
                )),
                sub_invocations: std::vec![],
            }]
        } else {
            std::vec![]
        };
        assert_eq!(
            self.env.auths(),
            std::vec![(
                who.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        self.client.address.clone(),
                        Symbol::new(&self.env, fn_name),
                        args,
                    )),
                    sub_invocations,
                }
            )]
        );
    }

    fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }
}

/// The host refused for lack of authorization, not the contract for its own reason.
fn is_auth_failure<T, C>(result: Result<T, Result<C, InvokeError>>) -> bool {
    matches!(result, Err(Err(_)))
}

#[test]
fn pay_needs_the_buyer() {
    let s = setup();
    let id = s.id(1);
    s.pay(&id);
    s.required(&s.buyer, "pay", s.pay_args(&id));
}

#[test]
fn pay_refuses_a_stranger_and_no_signer() {
    let s = setup();
    let id = s.id(1);
    s.authorize(&s.stranger, "pay", s.pay_args(&id));
    assert!(is_auth_failure(
        s.client.try_pay(&s.buyer, &s.seller, &id, &500, &600, &900)
    ));
    s.env.mock_auths(&[]);
    assert!(is_auth_failure(
        s.client.try_pay(&s.buyer, &s.seller, &id, &500, &600, &900)
    ));
    assert_eq!(s.balance(&s.buyer), 10_000);
}

#[test]
fn accept_needs_the_seller_and_only_the_seller() {
    let s = setup();
    let id = s.id(1);
    s.pay(&id);
    let args: Vec<Val> = (&id,).into_val(&s.env);
    for wrong in [&s.buyer, &s.stranger] {
        s.authorize(wrong, "accept", args.clone());
        assert!(is_auth_failure(s.client.try_accept(&id)));
    }
    s.env.mock_auths(&[]);
    assert!(is_auth_failure(s.client.try_accept(&id)));
    assert_eq!(s.client.get_order(&id).state, OrderState::Held);

    s.accept(&id);
    s.required(&s.seller, "accept", args);
}

#[test]
fn refund_needs_the_seller_and_only_the_seller() {
    let s = setup();
    let id = s.id(1);
    s.pay(&id);
    let args: Vec<Val> = (&id, 100i128).into_val(&s.env);
    for wrong in [&s.buyer, &s.stranger] {
        s.authorize(wrong, "refund", args.clone());
        assert!(is_auth_failure(s.client.try_refund(&id, &100)));
    }
    s.env.mock_auths(&[]);
    assert!(is_auth_failure(s.client.try_refund(&id, &100)));
    assert_eq!(s.client.get_order(&id).remaining, 500);

    s.authorize(&s.seller, "refund", args.clone());
    s.client.refund(&id, &100);
    s.required(&s.seller, "refund", args);
}

#[test]
fn confirm_needs_the_buyer_and_only_the_buyer() {
    let s = setup();
    let id = s.id(1);
    s.pay(&id);
    s.accept(&id);
    let args: Vec<Val> = (&id,).into_val(&s.env);
    for wrong in [&s.seller, &s.stranger] {
        s.authorize(wrong, "confirm", args.clone());
        assert!(is_auth_failure(s.client.try_confirm(&id)));
    }
    s.env.mock_auths(&[]);
    assert!(is_auth_failure(s.client.try_confirm(&id)));
    assert_eq!(s.balance(&s.seller), 0);

    s.authorize(&s.buyer, "confirm", args.clone());
    s.client.confirm(&id);
    s.required(&s.buyer, "confirm", args);
}

#[test]
fn an_authorization_is_bound_to_its_arguments() {
    let s = setup();
    let (a, b) = (s.id(1), s.id(2));
    s.pay(&a);
    s.pay(&b);
    s.authorize(&s.seller, "refund", (&a, 1i128).into_val(&s.env));
    assert!(is_auth_failure(s.client.try_refund(&a, &5)));
    s.authorize(&s.seller, "refund", (&a, 1i128).into_val(&s.env));
    assert!(is_auth_failure(s.client.try_refund(&b, &1)));
}

#[test]
fn reclaim_release_and_getters_need_nobody() {
    let s = setup();
    let (reclaimed, released) = (s.id(1), s.id(2));
    s.pay(&reclaimed);
    s.pay(&released);
    s.accept(&released);
    s.env.ledger().set_timestamp(START + 901);
    s.env.mock_auths(&[]);

    s.client.reclaim(&reclaimed);
    assert!(s.env.auths().is_empty());
    s.client.release(&released);
    assert!(s.env.auths().is_empty());
    s.client.get_order(&released);
    assert!(s.env.auths().is_empty());
    s.client.config();
    assert!(s.env.auths().is_empty());
}
