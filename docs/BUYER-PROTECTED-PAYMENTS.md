# Protected payments: a guide for buyers

> **Status:** Protected payments are currently **turned off on every deployment** (`PROTECTED_PAYMENTS_ENABLED` defaults to off) while end-to-end testing completes. When enabled on mainnet, the contract will carry a **50 USDC per-payment cap** and remain labeled **not yet audited** until an independent audit finishes.

---

## Where your money is

When you pay a protected link, your USDC goes into a public contract on Stellar — not to the seller and not to Quay. Nobody at Quay can move, borrow, or redirect it; once the testnet and mainnet contract records land in the README proof table, you will be able to verify the contract directly on [StellarExpert](https://stellar.expert/explorer/testnet) without asking anyone.

## The timeline

1. **You pay** — your USDC leaves your wallet and waits in the contract for the seller to respond. Save the **receipt link** shown right after paying.
2. **Accept deadline** — the seller has until this time to **accept** your order.
   - If the seller accepts, the order moves to the release window.
   - If the seller does **not** accept before the accept deadline, you can **reclaim** your full payment.
3. **Release window** — after the seller accepts, you can **confirm** early once you are satisfied, or simply wait. When the release window ends, the money goes to the seller automatically.
4. **Refund (any time while held)** — while the contract still holds your payment, the seller can send a full or partial refund back to the exact wallet you paid from.

## If the seller does not accept in time

1. Open the **receipt link** you saved after paying.
2. Wait until the **accept deadline** has passed.
3. Press the **Reclaim** button on the receipt page.
4. Sign the transaction in your wallet (for example [Freighter](https://www.freighter.app/)).

You need a small amount of **XLM** in your wallet to pay the Stellar network fee. The refund always goes back to the wallet address that originally paid — even if someone else clicks reclaim for you.

## If the seller accepted but you have a problem

**There is no dispute arbiter in v1.** Neither Quay nor any third party can reverse or freeze a payment after the seller accepts it.

- Contact the seller directly — only they can issue a refund while funds are still in the contract.
- **Do not press Confirm** until you have received what you paid for and are satisfied.
- Note plainly: **after the release window expires, the money goes to the seller even if you did not press Confirm.**

## Checking it yourself

You never have to take Quay's word for where your money is. Copy the transaction hash or contract address from your receipt link and open it on a public Stellar explorer:

- Testnet: `https://stellar.expert/explorer/testnet/tx/<hash>`
- Mainnet: `https://stellar.expert/explorer/public/tx/<hash>`

The explorer shows the exact amount, the exact sender and receiver addresses, and whether the payment is still sitting in the contract or has been released, refunded, or reclaimed.

## Keep your USDC trustline

> **Important:** A refund or reclaim can only land in a wallet that is able to receive USDC. If you remove your **USDC trustline**, or if the USDC issuer freezes your trustline, the money stays stuck inside the contract until your wallet can receive USDC again.

## When money can wait or be lost

There are three edge cases to understand before paying a protected link:

1. **Buyer's USDC trustline is removed or frozen:** any refund or reclaim fails until your wallet can receive USDC again; the funds wait safely in the contract meanwhile.
2. **Seller's USDC trustline is removed or frozen after accept:** confirm and release fail, and because the seller already accepted, the buyer cannot reclaim; the money waits in the contract until the seller's wallet can receive USDC again.
3. **Plain USDC transfer sent straight to the contract address:** sending money directly to the contract instead of through the protected checkout creates **no order**, and **nobody can ever move that money** because the contract has no sweep or admin recovery function by design.

## Common questions

**Can Quay take my money?**  
No. The contract has no admin key, no upgrade path, no pause button, and no sweep function. Funds can leave only to the seller after acceptance, or back to the wallet that paid.

**What if Quay's website is down?**  
Because the contract lives on the public Stellar network, anyone can call `reclaim` directly after the accept deadline without using Quay's website. Using the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/stellar-cli) (template for testnet; replace `<contract>` and `<order_id>` once the testnet deployment record is published):

```bash
stellar contract invoke \
  --id <contract> \
  --source <your-account> \
  --network testnet \
  -- reclaim \
  --order_id <hex>
```

**What if I paid from an exchange?**  
Do **not** pay from an exchange withdrawal address. Refunds and reclaims can only ever return to the exact address that sent the payment, and you do not hold the keys to an exchange wallet. Always pay from your own wallet.
