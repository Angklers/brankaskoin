# `wit/deps/` — host interface definitions

`world.wit` declares the `brankaskoin-vault` world, which imports four host
interfaces:

- `host:tenant/tenant-context@2.0.0` (in `deps/host-tenant-2.0.0/`)
- `host:interfaces/logging@2.4.0`, `host:interfaces/kv-store@2.4.0`,
  `host:interfaces/http-with-placeholders@2.4.0`
  (in `deps/host-interfaces-2.4.0/`)

These files are **transcribed interface definitions** for the T3N public
testnet release (Trinity `testnet-v1.0.12`), not a copy of the upstream
repo: only the interfaces this world imports are included, with brief
comments in our own words. They exist so `cargo build --target
wasm32-wasip2 --release` runs on a machine without the Trinity repo —
the upstream download was unavailable at build time (release tag 404,
git trees API 403, not retried).

**Before registering the contract on a live T3N node, re-verify these
shapes against the Trinity release that node runs.** `cargo build` only
checks WIT syntax; a shape mismatch against the real host fails at
link/registration time, not at build time. If the release changes,
re-derive these files from that release's host packages.

The reference clone in `../agent-vault-starter/wit/deps/` carries the full
upstream packages for the same release and can be used to cross-check the
shapes (read-only; do not copy its files into this repo).
