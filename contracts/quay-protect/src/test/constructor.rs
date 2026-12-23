use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Env, Error as HostError, IntoVal, Symbol, Val, Vec};

use crate::{Config, QuayProtect};

const DAY: u64 = 86_400;

type Args = (Address, i128, u64, u64, u64, u64);

fn valid(env: &Env) -> Args {
    (
        Address::generate(env),
        500_000_000,
        3_600,
        7 * DAY,
        3_600,
        14 * DAY,
    )
}

#[test]
fn stores_exactly_what_was_passed() {
    let env = Env::default();
    let args = valid(&env);
    let id = env.register(QuayProtect, args.clone());
    let stored: Config = env.as_contract(&id, || crate::storage::load_config(&env));
    assert_eq!(
        stored,
        Config {
            token: args.0,
            max_amount: args.1,
            min_accept_secs: args.2,
            max_accept_secs: args.3,
            min_release_secs: args.4,
            max_release_secs: args.5,
        }
    );
}

fn rejects(change: impl FnOnce(&Env, &Address, &mut Args)) {
    let env = Env::default();
    let at = Address::generate(&env);
    let mut args = valid(&env);
    change(&env, &at, &mut args);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register_at(&at, QuayProtect, args);
    }));
    let message = result.expect_err("constructor accepted an invalid config");
    let message = message
        .downcast_ref::<std::string::String>()
        .map(|s| s.as_str())
        .unwrap_or_default();
    assert!(message.contains("Error(Contract, #1)"), "{message}");
}

extern crate std;

#[test]
fn rejects_a_cap_of_zero_negative_or_beyond_int64() {
    rejects(|_, _, a| a.1 = 0);
    rejects(|_, _, a| a.1 = -1);
    rejects(|_, _, a| a.1 = i64::MAX as i128 + 1);
}

#[test]
fn rejects_empty_or_inverted_windows() {
    rejects(|_, _, a| a.2 = 0);
    rejects(|_, _, a| a.4 = 0);
    rejects(|_, _, a| a.2 = a.3 + 1);
    rejects(|_, _, a| a.4 = a.5 + 1);
}

#[test]
fn rejects_a_total_window_over_21_days_or_overflowing() {
    rejects(|_, _, a| a.5 = 14 * DAY + 1);
    rejects(|_, _, a| {
        a.3 = u64::MAX;
        a.5 = 1 + a.4;
    });
}

#[test]
fn rejects_itself_as_the_token() {
    rejects(|_, at, a| a.0 = at.clone());
}

#[test]
fn cannot_be_run_again() {
    let env = Env::default();
    env.mock_all_auths();
    let args = valid(&env);
    let id = env.register(QuayProtect, args.clone());
    let call: Vec<Val> = args.into_val(&env);
    let result =
        env.try_invoke_contract::<(), HostError>(&id, &Symbol::new(&env, "__constructor"), call);
    assert!(result.is_err());
}
