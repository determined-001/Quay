//! CPU, memory, ledger I/O, and estimated fee ceilings for every `quay-protect`
//! entry point (issue 9.25 / #647).
//!
//! Drafted ahead of #625–#635 merging `contracts/quay-protect/`.
//! Once the crate lands:
//!   1. Wire `mod costs;` into `src/test/mod.rs`.
//!   2. Run `cd contracts && cargo test costs -- --nocapture` to print the table.
//!   3. Replace each ceiling constant below with `measured * 1.25` rounded up.
//!   4. Update `contracts/quay-protect/COSTS.md` with the measured numbers,
//!      date, and `soroban-sdk` version.
//!   5. Verify that adding an extra storage read to `pay` fails with a clear
//!      message naming the entry point, metric, measured value, and ceiling.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, BytesN, Env};

use crate::{QuayProtect, QuayProtectClient};

const CAP: i128 = 1_000_000_000;
const MIN_ACCEPT: u64 = 60;
const MAX_ACCEPT: u64 = 7 * 86_400;
const MIN_RELEASE: u64 = 60;
const MAX_RELEASE: u64 = 14 * 86_400;

// Placeholder ceilings — replace with measured + 25% (rounded up) after #625–#635 merge.
const MAX_CPU: u64 = 20_000_000;
const MAX_MEM: u64 = 5_000_000;
const MAX_READ_ENTRIES: u32 = 20;
const MAX_WRITE_ENTRIES: u32 = 10;
const MAX_READ_BYTES: u32 = 50_000;
const MAX_WRITE_BYTES: u32 = 20_000;
const MAX_FEE: i64 = 5_000_000;

struct CostSample {
    name: &'static str,
    cpu: u64,
    mem: u64,
    read_entries: u32,
    write_entries: u32,
    read_bytes: u32,
    write_bytes: u32,
    fee: i64,
}

fn fresh_env<'a>() -> (Env, QuayProtectClient<'a>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.cost_estimate().enforce_resource_limits();
    env.ledger().set_timestamp(1_700_000_000);

    let issuer = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    let admin = StellarAssetClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    admin.mint(&buyer, &5_000_000_000);

    let contract = env.register(
        QuayProtect,
        (&token_id, &CAP, &MIN_ACCEPT, &MAX_ACCEPT, &MIN_RELEASE, &MAX_RELEASE),
    );
    let client = QuayProtectClient::new(&env, &contract);

    (env, client, buyer, seller)
}

fn record(env: &Env, name: &'static str) -> CostSample {
    let budget = env.cost_estimate().budget();
    let res = env.cost_estimate().resources();
    let fee = env.cost_estimate().fee().total();
    CostSample {
        name,
        cpu: budget.cpu_instruction_cost(),
        mem: budget.memory_byte_cost(),
        read_entries: res.read_entries(),
        write_entries: res.write_entries(),
        read_bytes: res.read_bytes(),
        write_bytes: res.write_bytes(),
        fee,
    }
}

fn assert_within_ceilings(s: &CostSample) {
    assert!(
        s.cpu <= MAX_CPU,
        "{} cpu_instructions {} exceeds ceiling {}",
        s.name, s.cpu, MAX_CPU
    );
    assert!(
        s.mem <= MAX_MEM,
        "{} memory_bytes {} exceeds ceiling {}",
        s.name, s.mem, MAX_MEM
    );
    assert!(
        s.read_entries <= MAX_READ_ENTRIES,
        "{} read_entries {} exceeds ceiling {}",
        s.name, s.read_entries, MAX_READ_ENTRIES
    );
    assert!(
        s.write_entries <= MAX_WRITE_ENTRIES,
        "{} write_entries {} exceeds ceiling {}",
        s.name, s.write_entries, MAX_WRITE_ENTRIES
    );
    assert!(
        s.read_bytes <= MAX_READ_BYTES,
        "{} read_bytes {} exceeds ceiling {}",
        s.name, s.read_bytes, MAX_READ_BYTES
    );
    assert!(
        s.write_bytes <= MAX_WRITE_BYTES,
        "{} write_bytes {} exceeds ceiling {}",
        s.name, s.write_bytes, MAX_WRITE_BYTES
    );
    assert!(
        s.fee <= MAX_FEE,
        "{} estimated_fee {} exceeds ceiling {}",
        s.name, s.fee, MAX_FEE
    );
}

#[test]
fn entry_point_costs_stay_within_ceilings() {
    let mut samples = Vec::new();

    // pay
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[1; 32]);
        env.cost_estimate().budget().reset_default();
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        samples.push(record(&env, "pay"));
    }
    // accept
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[2; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        env.cost_estimate().budget().reset_default();
        client.accept(&id);
        samples.push(record(&env, "accept"));
    }
    // refund (partial)
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[3; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        env.cost_estimate().budget().reset_default();
        client.refund(&id, &300);
        samples.push(record(&env, "refund_partial"));
    }
    // refund (full)
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[4; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        env.cost_estimate().budget().reset_default();
        client.refund(&id, &1_000);
        samples.push(record(&env, "refund_full"));
    }
    // reclaim
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[5; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        env.ledger().set_timestamp(1_700_000_000 + 3_601);
        env.cost_estimate().budget().reset_default();
        client.reclaim(&id);
        samples.push(record(&env, "reclaim"));
    }
    // confirm
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[6; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        client.accept(&id);
        env.cost_estimate().budget().reset_default();
        client.confirm(&id);
        samples.push(record(&env, "confirm"));
    }
    // release
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[7; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        client.accept(&id);
        env.ledger().set_timestamp(1_700_000_000 + 3_601);
        env.cost_estimate().budget().reset_default();
        client.release(&id);
        samples.push(record(&env, "release"));
    }
    // get_order
    {
        let (env, client, buyer, seller) = fresh_env();
        let id = BytesN::from_array(&env, &[8; 32]);
        client.pay(&buyer, &seller, &id, &1_000, &3_600, &3_600);
        env.cost_estimate().budget().reset_default();
        let _ = client.get_order(&id);
        samples.push(record(&env, "get_order"));
    }
    // config
    {
        let (env, client, _buyer, _seller) = fresh_env();
        env.cost_estimate().budget().reset_default();
        let _ = client.config();
        samples.push(record(&env, "config"));
    }

    println!("| Entry point | CPU | Memory (B) | Read entries | Write entries | Read (B) | Write (B) | Est. fee (stroops) |");
    println!("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for s in &samples {
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} |",
            s.name, s.cpu, s.mem, s.read_entries, s.write_entries, s.read_bytes, s.write_bytes, s.fee
        );
        assert_within_ceilings(s);
    }
}
