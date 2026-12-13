# AGENTS.md — Retail Inventory & Stock Intelligence System

Implementation rules for AI coding agents and human contributors. Read this before inspecting, planning, editing, or generating code. When in doubt, preserve data integrity over convenience.

**Precedence:** (1) the inventory invariants in §3, which are never overridden; (2) existing repository conventions; (3) defaults in this file. If a task conflicts with an invariant, stop and explain the conflict before implementing a shortcut.

**Detail lives in `docs/`** (read the relevant file before touching that area):

- `docs/domain-model.md` — collections, fields, indexes, precision, and state machines
- `docs/api.md` — routes, response contract, idempotency, error codes, reports
- `docs/roadmap.md` — milestones and seed data
- `docs/deployment.md` — environment variables, replica-set/backup requirements, build/run, proxy, and production checklist

## 1. Product

A multi-store inventory operations platform for small and medium retailers: products, suppliers, purchasing, receiving, transfers, adjustments, stock counts, and audit history. It is not a CRUD dashboard: **every quantity change must be explained by a durable business event.**

**Users:** Owner (business, valuation, reports) · Admin (stores, users, products, rules) · Store manager (assigned stores, approvals, discrepancies) · Inventory clerk (receiving, movements, counts within permissions) · Viewer/accountant (read-only reports and history).

**Principles**

1. A stock balance never changes without a corresponding stock movement.
2. Users access only businesses and stores explicitly assigned to them.
3. History stays understandable after a product, supplier, or user is deactivated.
4. Important operations are auditable, attributable, and safe to retry.
5. The UI exposes operational problems; it does not silently correct them.
6. Build a reliable modular monolith. No microservices.

## 2. Technology constraints

**Use only MERN in JavaScript:** React (JavaScript `.jsx`/`.js`, **not TypeScript**) with React Router · Node.js + Express (JavaScript `.js`) · MongoDB + Mongoose · JSON REST API · plain modular CSS (`client/src/styles/tokens.css` and `global.css`) · Recharts or similar for charts.

**Do not add:** TypeScript (unless explicitly approved later), Python, Django, Laravel, PHP, PostgreSQL, MySQL, Firebase, Supabase, a second backend, Redis, Kafka, Elasticsearch, or microservices. External services only when explicitly requested, and never in place of the MERN core.

**Supporting packages (only when needed):** `zod` (already used for validation), `helmet`, `cors`, `express-rate-limit`, `multer` (only if image upload is built), Mongoose sessions/transactions. Auth uses `httpOnly` cookie sessions (`stock_session`, SHA-256 hashed in `Session`) and Node's built-in `crypto.scrypt` (`server/src/shared/auth/password.js`), not JWT or `bcrypt`.

**Transactions need a replica set.** Dev and test databases must run as a (single-node) replica set, or multi-document posting cannot be developed or tested. On Windows, if `mongodb+srv://` fails with `querySrv ECONNREFUSED`, use the non-SRV `mongodb://` connection string.

## 3. Inventory invariants (non-negotiable)

1. `quantityOnHand` never goes negative (unless an explicitly approved backorder policy is added later).
2. `0 ≤ quantityReserved ≤ quantityOnHand`.
3. Every posted quantity change creates exactly one movement per affected product/store.
4. Posting a source document, its movements, and its balance changes is one atomic transaction.
5. Repeating a posting request never applies the change twice (idempotency).
6. A transfer decreases the source and increases the destination through linked movements. In-transit stock is derived from transfer items (`dispatchedQty − receivedQty − discrepancyQty`) and is never stored on `StockBalance`.
7. Draft documents never affect stock.
8. Posted documents and movements are immutable. Corrections are new compensating movements.
9. Every mutation verifies business and store scope on the server.
10. Concurrent updates never lose quantity changes. Use transactions plus conditional updates (`quantityOnHand >= deductQty`) and optimistic `version` checks on `StockBalance`.

**Money, costing, and quantity precision**

- **Currency:** Never use floating point for currency. Store integer minor units (cents/paisa) everywhere (`Number.isSafeInteger`).
- **Costing method (per-store Moving Weighted Average Cost):**
  - On stock inflows (`opening`, `purchase_receipt`, `transfer_in`, positive `adjustment_in` / positive `count_variance`):
    - If prior `quantityOnHand === 0`, `newAverageCost = incomingUnitCost`.
    - Otherwise, `newAverageCost = Math.round(((oldQty * oldAverageCost) + (inQty * incomingUnitCost)) / (oldQty + inQty))` (half-up to integer minor units).
  - On stock outflows (`transfer_out`, `adjustment_out`, negative `count_variance`), `averageCost` does not change; the movement snapshots the current `averageCost` as `unitCost`.
  - Purchase receipts use net line unit cost; transfers carry the source store's `averageCost` snapshotted on each transfer item at dispatch.
- **Fractional stock units:** Validate quantity decimal scale against `unitOfMeasure` (`piece`, `box`, `pack` = scale `0`; `kg`, `litre`, `meter` = max scale `3`; see `docs/domain-model.md`). Reject invalid precision and avoid unrounded IEEE-754 accumulation.
- Make rounding explicit and unit-tested, including average-cost recalculation.

## 4. Working rules for agents

**Before changing anything**

1. Inspect repo structure, package manifests, scripts, conventions, and existing implementation.
2. Keep the codebase in JavaScript (`.js`/`.jsx`); do not introduce TypeScript without approval.
3. Check existing routes, models, middleware, components, and tests before creating new ones.
4. State a short plan for non-trivial tasks.
5. Make the smallest coherent change that satisfies the task.

**While implementing**

- Business rules go in service/domain modules, never in React components or route handlers. Controllers stay thin: parse validated input, call a service, map to HTTP.
- Never trust browser-supplied IDs, roles, store IDs, prices, totals, or quantities. A client-supplied `businessId` is never proof of access.
- Mongoose schemas: explicit types, required fields, indexes, enums, timestamps.
- Paginate large collections; return structured errors with consistent status codes.
- No giant files, duplicated business logic, magic strings, or hidden side effects.
- Don't swallow errors or return fake success data. Don't replace working code with scaffolding or TODO placeholders.
- Don't add a dependency for something the current stack does cleanly.
- Never log passwords, tokens, payment data, or unnecessary personal information.

**After changing anything**

1. Run the relevant tests, lint, and build scripts.
2. Report files changed, behavior added, checks run, and known limitations.
3. If a check can't run, say why. Never claim a check passed if it wasn't run.

**Commands & workspace quirks** — npm workspaces (`server`, `client`), both ESM (`"type": "module"`). On Windows PowerShell with restricted script execution policy, use `npm.cmd`:

- `npm install` · `npm run lint` (runs ESLint in `server` and `client`) · `npm run build` (builds `client/dist`)
- `npm run dev` (runs `scripts/dev.js`: Express API on `:5000` + Vite on `:5173` proxying `/api` and `/health`) · `npm run dev:server` · `npm run dev:client`. `scripts/dev.js` must spawn `npm.cmd` with `shell: true` on Windows — Node 20+ throws `EINVAL` for `.cmd`/`.bat` spawns without a shell.
- `npm test` · `npm run test:unit` · `npm run test:integration` · `npm run seed` (development only; refuses `NODE_ENV=production`)
- Single test file: `npm --workspace=server exec vitest run tests/unit/permissions.test.js`
- **Env & test DB:** `server/src/config/env.js` loads `<repo>/.env` then `<repo>/server/.env` (`override: true`) eagerly at import time. Integration tests (`server/tests/helpers/testDb.js`) use `TEST_MONGODB_URI` (DB name must contain `"test"` unless `ALLOW_NON_TEST_DB=true`) or fall back to `mongodb-memory-server` (`MongoMemoryReplSet`, `hookTimeout: 300000` in `server/vitest.config.js`).

## 5. Architecture

Adapt to the existing repo; don't restructure a sound layout.

```text
client/src/   app/ components/ features/<domain>/ hooks/ lib/ routes/ styles/
server/src/   config/ middleware/ modules/<domain>/ shared/{errors,validation,utils}/ app.js server.js
server/tests/
```

Backend modules: `auth`, `businesses`, `stores`, `users`, `products` (+ `categories`), `suppliers`, `inventory` (including standalone movement reversal and low-stock alerts), `purchase-orders`, `adjustments`, `stock-counts`, `transfers`, `audit` (including scoped audit-log reads), `reports` (dashboard and reporting) — implemented through M5. Each holds routes, controller/service, model, validation schema, and tests as needed; don't create empty layers to match a diagram.

- `createApp()` in `server/src/app.js` builds Express without side effects (no DB connect or `listen`) so tests can import it directly. It also enforces `Origin` checks against `CLIENT_ORIGIN` on all non-`GET`/`HEAD`/`OPTIONS` requests.
- Store scoping goes through `withStoreScope(membership, filter)` in `server/src/shared/auth/permissions.js` for collections whose own `_id` *is* the store (`Store`), and `withStoreFieldScope(membership, filter, 'storeId')` for collections that reference a store (`StockBalance`, `StockMovement`, `PurchaseOrder`, transfers). Never spread `{ _id: { $in: storeIds } }` into a filter that already has an `_id` — it overwrites it and turns a single-store lookup into "any store in scope" (a real authorization bug fixed in M1). Using the `_id` form on a `storeId`-scoped collection silently returns nothing.
- `client/src/lib/apiClient.js` sends `credentials: 'include'` and unwraps the `{ success, data, meta }` envelope.

**Single posting path.** All stock changes go through one inventory service that writes the balance and the movement together inside a transaction. No other module updates `StockBalance` directly.

## 6. Critical workflows

**Product creation & deactivation** — validate name, SKU, unit, price, cost, reorder level → normalize SKU (`trim().toUpperCase()`) and barcode (`trim()`) → verify category is in the same business → enforce scoped uniqueness → create. Never invent opening stock; opening stock goes through `POST /inventory/opening-balances` (allowed once per `{storeId, productId}` when no balance/movements exist yet). Deactivated SKUs remain reserved; deactivated products and stores cannot be added to new drafts, while already-submitted POs/transfers can finish or cancel cleanly.

**Purchase order and receiving**

1. Draft with active supplier and store validated in the same business; lines have unique `productId`s, positive quantity, and non-negative cost.
2. Submit; snapshot product name/SKU/unit and supplier name, freezing commercial terms.
3. Receive all or part. Received quantity may not exceed remaining ordered quantity.
4. One transaction: record the receipt entry in `receipts[]`, update received quantities and status, upsert balances, write `purchase_receipt` movements, and write the audit event.
5. Receipts require `Idempotency-Key` and replay the original result on retry. Cancelling a `partially_received` PO closes remaining unreceived quantities while preserving received history.

**Stock adjustment** — draft with reason and signed non-zero deltas (enforce sign rules: `damage`/`loss` < 0; `found` > 0; `correction`/`other` != 0) → validate against current stock and permissions → `submit` checks `Business.settings` (`adjustmentApprovalThresholdMinor` and `sensitiveAdjustmentReasons`): if approval is required, status becomes `pending_approval` and requires Manager/Admin/Owner `approve`; otherwise `submit` transitions directly to `approved` (or Manager+ may `approve`/`post`) → `post` atomically updates balances, writes movements, marks `posted`, and audits. Hiding an approval button in the UI is never the control; the server enforces it.

**Stock transfer** (between two different active stores in one business: `fromStoreId !== toStoreId`)

1. Draft → `request` → `approve` (Manager+ with scope on `fromStoreId`) or `reject`/`cancel` (allowed only before `dispatched`).
2. `dispatch` (store-scoped to `fromStoreId`): snapshot source `averageCost` onto each transfer item (`unitCost`), decrement source balance, write `transfer_out`.
3. `receive` (store-scoped to `toStoreId`): increment destination balance and write `transfer_in` for `receivedQty` using the snapshotted `unitCost`.
4. Shortages and damage recorded on receipt/close populate `discrepancyQty` + `discrepancyReason` on the transfer item and create an explicit discrepancy audit event (never silently dropped; if damaged items physically arrived and are scrapped at destination, record a separate `adjustment_out` at `toStoreId`).
5. `dispatch` and `receive` require `Idempotency-Key` and guard state transitions atomically.

**Stock count**

1. Create `draft` → `start` (status `counting`, sets `startedAt` and snapshots `systemQtyAtStart` per item; count entry never overwrites live balances).
2. `submit` (status `submitted`): compute `variance = countedQty − systemQtyAtStart` and detect any `StockMovement` for those items with `occurredAt >= startedAt`.
3. `approve` (Manager+): review variance and explicitly acknowledge/reconcile any intervening movements before approval (`approved`), or `reject` back to `counting`.
4. `post` (idempotent, Manager+): atomically apply the reconciled variance against current `StockBalance`, write `count_variance` movements, mark `posted`, and preserve snapshot, counted quantity, variance, reconciliation note, and approver.

**Movement reversal** — `POST /inventory/movements/:id/reverse` is restricted to standalone movements (`opening`, `adjustment_in`, `adjustment_out`) that have not already been reversed (enforced via unique partial index on `reversesMovementId`). Movements linked to POs, transfers, or stock counts cannot be reversed directly so document quantities never drift from the ledger.

**Low-stock alerts** — trigger when *available* quantity (`quantityOnHand − quantityReserved`) is at or below `reorderLevel`; use that one definition everywhere. Deduplicate open alerts by `{businessId, storeId, productId}`, resolve when stock rises above threshold, and never let alert generation block stock posting.

## 7. Authorization and security

- Authenticate every protected route. Authorize by business membership, role, and store assignment on every request. Deny by default.
- Derive `businessId` from the authenticated user's `Membership` (in v1, one business per user); never trust client-supplied `businessId` or `role`.
- Enforce `Business.status === 'active'`; when `suspended`, block all mutating endpoints (and non-Owner/non-Admin access) with `403 BUSINESS_SUSPENDED`.
- `storeIds` semantics: `owner` and `admin` implicitly access all stores in the business; `manager`, `clerk`, and `viewer` require a non-empty explicit `storeIds` list (an empty `storeIds` array never grants "all stores").
- Use explicit permission checks (a centralized permission module), not scattered role-name comparisons.
- Validate ObjectIds and all body/params/query values. Map allowed fields; never spread `req.body` into updates.
- Reject unexpected object values in scalar fields (NoSQL operator injection). Whitelist sortable fields.
- Rate-limit login and sensitive endpoints. CORS to known frontend origins. Helmet. Safe production errors: no stack traces or DB errors to clients.
- No secrets in source control: environment variables plus `.env.example`. Least-privilege DB credentials in deployment.
- Never store plaintext passwords or return `passwordHash`.

**Starting permission matrix** (enforced in the permission module):

| Action                              | Owner | Admin | Manager | Clerk   | Viewer  |
| ----------------------------------- | :---: | :---: | :-----: | :-----: | :-----: |
| Manage business settings            | Yes   | Yes   | No      | No      | No      |
| Manage stores                       | Yes   | Yes   | No      | No      | No      |
| Manage users/roles                  | Yes   | Yes   | Limited | No      | No      |
| Manage products/suppliers           | Yes   | Yes   | Yes     | Limited | No      |
| Create purchase orders              | Yes   | Yes   | Yes     | Yes     | No      |
| Receive purchases                   | Yes   | Yes   | Yes     | Yes     | No      |
| Create adjustments / transfers      | Yes   | Yes   | Yes     | Yes     | No      |
| Approve adjustments / transfers     | Yes   | Yes   | Yes     | No      | No      |
| Approve / post stock counts         | Yes   | Yes   | Yes     | No      | No      |
| Reverse standalone movements        | Yes   | Yes   | Yes     | No      | No      |
| View reports                        | Yes   | Yes   | Yes     | Limited | Yes     |
| View audit log                      | Yes   | Yes   | Limited | No      | Limited |

**`Limited` permission definitions:**

- **Manager — Manage users/roles:** May invite, view, and update status/store assignments only for `clerk` and `viewer` users within the manager's own assigned `storeIds`; cannot invite or modify `owner`, `admin`, or `manager` roles.
- **Clerk — Manage products/suppliers:** Read-only access to products, categories, and suppliers (`GET` endpoints only); cannot create, edit, or deactivate catalog records.
- **Clerk — View reports:** May view `stock-summary` and `low-stock` scoped to assigned stores; cannot view cost/valuation/financial reports (`stock-valuation`, `purchase-summary`, `adjustment-summary`).
- **Manager / Viewer — View audit log:** Scoped to assigned `storeIds`; excludes user/auth/security administration events for `viewer`, and excludes owner/admin account-management events for `manager`.

**Transfer store scope:** Creating/requesting requires assignment to `fromStoreId` (or `toStoreId` for pull requests); `approve` requires Manager+ on `fromStoreId`; `dispatch` requires assignment to `fromStoreId`; `receive` requires assignment to `toStoreId`.

## 8. Frontend requirements

**Navigation:** Overview · Inventory · Products · Purchase orders · Suppliers · Transfers · Stock counts · Adjustments · Reports · Team and access · Settings.

**Dashboard:** total active SKUs, low-stock count, inventory valuation (state the costing method), POs awaiting receipt, pending approvals, recent movements. No invented metrics or hardcoded demo values. Design loading, empty, error, and partial-data states.

**Tables and forms**

- Server-side pagination; search/filter state in the URL where useful.
- Field-level validation plus server business-rule errors.
- Confirm irreversible or stock-affecting actions.
- Quantities with unit labels; money in the business currency with consistent precision.
- Clear status badges and a readable activity timeline.
- Disable controls while a request is pending; the server enforces every rule regardless.

**Accessibility:** semantic HTML, labelled inputs, keyboard-accessible dialogs/menus, visible focus, never color alone for status, responsive for laptop/tablet/mobile, no decorative animation that hides data.

## 9. Reports

Use aggregation pipelines. Every pipeline starts with business/store scope in its first `$match`. Validate date ranges, cap windows and row counts, use matching indexes, and avoid unbounded scans. Large exports use a controlled export process, not unlimited rows in the browser. Report list: `docs/api.md`.

## 10. Testing

Prioritize business invariants and authorization over snapshot-heavy UI tests. Use an isolated test database (replica set); tests must not depend on execution order.

- Test files run **serially** (`fileParallelism: false` in `server/vitest.config.js`) because every suite shares the same database (`TEST_MONGODB_URI`, or one in-memory replica set). Running files in parallel produced flaky `MongooseServerSelectionError: Server selection timed out` and cross-suite data collisions.
- `setupTestDb()` / `teardownTestDb()` / `clearTestDb()` live in `server/tests/helpers/testDb.js`; `beforeAll`/`afterAll` per suite is the existing pattern. Note `teardownTestDb()` disconnects the shared Mongoose connection. `connectDb(uri, { serverSelectionTimeoutMS })` is configurable — tests pass 30s because Atlas server selection is slow right after a prior suite disconnects.
- If `mongodb-memory-server` hangs while downloading a `mongod` binary (common on restricted networks), set `TEST_MONGODB_URI` to a replica-set database whose name contains `test`; otherwise the in-memory fallback is used automatically.

**Unit:** quantity/money math & MWAC rounding · PO remaining quantity · transfer state transitions & in-transit derivation · adjustment approval rules · permission evaluation · count variance & reconciliation.

**Integration**

- Cross-business access is denied (product, store, order).
- Clerk cannot approve an adjustment or post a stock count.
- Receiving a PO updates the balance and creates exactly one movement per line.
- Retrying the same receipt/post/dispatch with `Idempotency-Key` replays success without doubling stock.
- Insufficient stock blocks a removal; concurrent removals cannot go negative.
- Transfer creates linked `transfer_out` / `transfer_in` movements and tracks discrepancies.
- Posted movements cannot be edited or deleted; document-backed movements cannot be reversed out-of-band.
- Stock count posting preserves snapshot, variance, and reconciles intervening movements.
- Duplicate SKU within a business is rejected (including deactivated products).

## 11. Definition of done

- UI flow works for success, loading, empty, and error states.
- API validates all input and enforces authorization; business rules live on the server.
- Multi-document writes are atomic; stock-affecting actions create immutable ledger movements; retries can't duplicate effects.
- Tests cover normal and failure paths.
- No secrets or debug-only behavior committed; docs updated when behavior or setup changes.

## 12. Agent response format

For substantial tasks: **Understanding** (what behavior changes) · **Plan** (steps, modules) · **Implementation** (what changed, key decisions) · **Verification** (exact commands and outcomes) · **Risks** (migration, data integrity, follow-ups). For small tasks, one short paragraph covering the same ground is enough.

## 13. Settled & open decisions

| Decision | Status / Resolution | Needed by |
| --- | --- | --- |
| Frontend & backend language | **Settled:** JavaScript (React `.jsx`/`.js`, Node.js/Express `.js`; no TypeScript) | M0 |
| Spec docs location | **Settled:** `docs/` (`domain-model.md`, `api.md`, `roadmap.md`) | M0 |
| Auth transport | **Settled:** `httpOnly` cookie sessions (`stock_session`, SHA-256 hashed in `Session`) | M1 |
| Users per business | **Settled:** One business per user in v1; `Membership` collection modeled anyway | M1 |
| Money & costing | **Settled:** Integer minor units; weighted average cost per store rounded half-up | M2 |
| `quantityReserved` | **Settled:** Keep at `0` until a sales/reservation workflow exists | M2 |
| SKU uniqueness vs deactivated | **Settled:** Still reserved (deactivated SKUs stay unique) | M2 |
| Batch/expiry tracking | **Settled:** Out of v1; `trackExpiry` stays inert until batch model exists | M2 |
| Transfer in-transit model | **Settled:** Derived from items (`dispatchedQty − receivedQty − discrepancyQty`) | M4 |
| Count policy | **Settled:** Reconcile intervening movements (`occurredAt >= startedAt`) before posting | M4 |
| Low-stock basis | **Settled:** Available quantity (`quantityOnHand − quantityReserved`) | M5 |
