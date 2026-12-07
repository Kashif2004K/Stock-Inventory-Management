# Roadmap and seed data

Referenced from `AGENTS.md`. Do not start a later milestone while core invariants in the current one are failing.

## Milestones

**M0 — Foundation:** inspect repo and document scripts/env · client (React JS) and server (Node.js/Express JS) setup + `GET /health` · MongoDB connection (single-node replica set for dev/test) · centralized error handling · `.env.example`, lint, test scaffolding.

**M1 — Auth and tenancy:** registration/invitation acceptance flow · login, logout, current user · business, store, membership, and centralized permission middleware · cross-business and store-scope isolation tests.

**M2 — Catalog and opening inventory:** stores, categories, products, suppliers · SKU/barcode normalization and uniqueness · fractional unit precision validation · opening-balance workflow · `StockBalance`, MWAC costing, and immutable `StockMovement` ledger.

**M3 — Purchasing:** draft and submitted POs · partial/full receiving with receipt history · atomic stock posting and `IdempotencyRecord` replay · PO cancellation and history.

**M4 — Inventory operations:** movement search and standalone reversals · adjustments with business approval thresholds · stock counts (`start`, snapshot, intervening-movement reconciliation, `approve`, `post`) · transfers with snapshotted `unitCost`, derived in-transit, and discrepancy tracking.

**M5 — Dashboard and reports:** `GET /dashboard`, `GET /inventory/alerts`, and `GET /audit-logs` · stock summary, low stock, valuation, movement, purchasing, adjustment, and transfer reports · filters, pagination, and charts.

**M6 — Hardening:** concurrency tests (negative-stock prevention, version conflicts, counter safety), security review, audit coverage · responsive and accessible UI · realistic demo seed · deployment docs and production build checks.

## Seed data

A clearly marked development-only script creating:

- One business (`active`) with two active stores
- Owner, admin, manager, clerk, and viewer accounts (covering all five roles)
- Several categories and 30–50 products across integer (`piece`, `box`) and decimal (`kg`, `litre`) units
- Three suppliers and opening balances (with corresponding `opening` movements)
- Purchase orders in `draft`, `submitted`, `partially_received`, and `received` states
- Sample adjustments (`pending_approval`, `posted`), transfers (`dispatched`, `partially_received`, `received`), and stock counts (`counting`, `posted`)

Use fake names, emails, and phone numbers only; never real customer data. Keep dev credentials in development docs only, clearly marked as must-change.
