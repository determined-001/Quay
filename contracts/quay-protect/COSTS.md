# `quay-protect` Entry-Point Costs

- **Date measured:** 2026-12-23
- **`soroban-sdk` version:** 30.1.0
- **Note:** Test-environment fees from `env.cost_estimate().fee()` are **estimates**. Real fees come from simulation on the live network.

| Entry point | CPU instructions | Memory (bytes) | Read entries | Write entries | Read (bytes) | Write (bytes) | Est. fee (stroops) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `pay` | 330418 | 143135 | 8 | 4 | 92 | 992 | 16389229 |
| `accept` | 138599 | 68434 | 5 | 2 | 0 | 552 | 1335332 |
| `refund_partial` | 345395 | 140946 | 8 | 4 | 0 | 992 | 1102403 |
| `refund_full` | 345395 | 140946 | 8 | 4 | 0 | 992 | 1102403 |
| `reclaim` | 324132 | 130883 | 6 | 3 | 0 | 920 | 15745 |
| `confirm` | 350767 | 146845 | 8 | 4 | 92 | 1000 | 2226576 |
| `release` | 322657 | 137316 | 6 | 3 | 92 | 928 | 1139874 |
| `get_order` | 71549 | 46468 | 2 | 0 | 0 | 0 | 25 |
| `config` | 46463 | 21904 | 1 | 0 | 0 | 0 | 22 |

`pay` costs the most because it pays rent to keep the new order entry alive for the network maximum (9.13). That is an estimate from the test environment; check it against a testnet simulation before mainnet.

## How to update ceilings

1. Run `cd contracts && cargo test costs -- --nocapture`.
2. Explain **why** the cost rose in the PR description.
3. Update the ceiling constants in `src/test/costs.rs` (measured value + 25% headroom, rounded up) and update the table above.
