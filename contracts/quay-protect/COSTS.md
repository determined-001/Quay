# `quay-protect` Entry-Point Costs

> **Draft:** Waiting on `#625`–`#635` merging `contracts/quay-protect/` on `dev` to record real measurements.

- **Date measured:** TBD
- **`soroban-sdk` version:** TBD
- **Note:** Test-environment fees from `env.cost_estimate().fee()` are **estimates**. Real fees come from simulation on the live network.

| Entry point | CPU instructions | Memory (bytes) | Read entries | Write entries | Read (bytes) | Write (bytes) | Est. fee (stroops) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `pay` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `accept` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `refund_partial` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `refund_full` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `reclaim` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `confirm` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `release` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `get_order` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `config` | TBD | TBD | TBD | TBD | TBD | TBD | TBD |

## How to update ceilings

1. Run `cd contracts && cargo test costs -- --nocapture`.
2. Explain **why** the cost rose in the PR description.
3. Update the ceiling constants in `src/test/costs.rs` (measured value + 25% headroom, rounded up) and update the table above.
