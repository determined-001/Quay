# Protected payments: merchant guide

> **Not available yet.** Protected payments are behind `PROTECTED_PAYMENTS_ENABLED`, which is off.
> This guide describes the planned behaviour. On mainnet each order will be capped at 50 USDC,
> and the contract is **not audited**.

With a protected payment the buyer's USDC is held by a contract, not by you and not by Quay, until
you accept the order and the buyer confirms or the release window passes.

## When to use it

Use it for first-time buyers, higher-value orders and goods you ship later. Do not use it for
instant digital goods, repeat customers or anything over the cap: a normal payment link is simpler.

## What happens

1. **Create a protected link** and choose how long you have to accept and how long the buyer has
   before release.
2. **The buyer pays.** The order is *held*, with a deadline for you to accept.
3. **Accept** before the deadline, signing with your wallet. Accept means you will deliver.
4. **Refund** at any time while the money is held, in full or in part, signing with your wallet.
5. **Get paid** when the buyer confirms, or call release after the release window. Anyone can call
   release; the money can only go to you.

## Deadlines

If you miss the accept deadline the buyer can reclaim the money, and your seller record shows a
reclaim. Turn on email alerts in Settings, where your Quay offers them, to hear about new orders and
get a warning before the deadline.

## Your seller record

It counts only on-chain facts about orders paid through your own links. Buyers see totals. You can
choose to list each transaction in Settings, under "Your public record". See
[how each number is counted](SELLER-RECORD.md).

## Fees

Each action is a contract call, paid in XLM by whoever signs it. Keep a little XLM in your wallet.

## Common questions

**Can Quay hold or freeze my money?** No. The contract has no admin, pause or upgrade function.

**What if the buyer never confirms?** Release after the release window.

**Can I use the normal refund button?** Not while the contract holds the money: refund through the
contract. After release the money is in your wallet and [normal refunds](MERCHANT-REFUNDS.md) apply.

**What if two buyers pay the same link?** The second order stays held and is flagged as a
duplicate. Refund it, or the buyer reclaims it after the deadline.

**What if there is a dispute?** There is no arbiter in this version.
