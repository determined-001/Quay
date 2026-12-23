# Example shop page

One static HTML file with two products: a normal payment link and a protected one, both opened with
the Quay widget. No build step.

## Run it

1. Create two links in your testnet dashboard.
2. Put their ids and your checkout address in the `CONFIG` block of `index.html`.
3. Serve the folder: `npx serve examples/protected-shop`, or
   `python3 -m http.server -d examples/protected-shop`.

## Protected payments are not usable yet

They are off by default, and a protected link cannot be created yet (issue #680). Until then the
second button works only with a normal link id, so do not present it to real buyers as protected.
