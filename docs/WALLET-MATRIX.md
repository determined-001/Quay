# Wallet matrix: signing protected-payment contract calls

**No wallet has been tested yet.** Do not use this to decide which wallets to offer.

## How to fill it in

1. Build three unsigned testnet transactions: buyer `pay`, seller `accept`, seller partial
   `refund` (`stellar contract invoke ... --build-only`, then `stellar tx simulate`).
2. For each wallet and browser, record the wallet version, whether `signTransaction` returns a
   signed envelope, whether `sendTransaction` accepts it, what the wallet shows the user, and any
   error text.
3. Note any wallet that changes the envelope (fee or sequence): its hash will not match the
   prepared one.

## Results

| Wallet | Browser | Version | Date | pay | accept | refund |
|---|---|---|---|---|---|---|
| Freighter | Chrome | | | not tested | not tested | not tested |
| Freighter | Firefox | | | not tested | not tested | not tested |
| xBull | Chrome | | | not tested | not tested | not tested |

Add a row for each other wallet the checkout loads through Stellar Wallets Kit.

## What this means for the checkout

Nothing yet.
