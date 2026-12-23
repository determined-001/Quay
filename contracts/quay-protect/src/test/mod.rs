use soroban_sdk::Env;

use crate::QuayProtect;

#[test]
fn registers_in_a_test_environment() {
    let env = Env::default();
    env.register(QuayProtect, ());
}
