# Full Code Review — Retail Inventory Platform

**Baseline:** commit `80125a8 m6 done` (`main`, working tree clean)
**Scope:** all 95 source files under `server/src`, `server/tests`, `client/src`, plus `scripts/` and `docs/`
**Method:** static read of every file (services, models, routes, middleware, shared helpers, seed, all React pages/components/styles, tests, docs). Cross-checked behaviour against `AGENTS.md` invariants and `docs/domain-model.md` / `docs/api.md`.
**Verification performed:** `npm run lint` — **pass** (server + client). `npm run build` and `npm test` were last green at M6 and were **not** re-run during this review because no source was changed; there is no browser/E2E run at all.
**Changes made by this review:** none — this document only. No source file, test, config, or dependency was modified, and nothing was committed.

Severity legend: **High** = data integrity, money, or a user-visible wrong result; **Medium** = correctness/security/consistency issue with workarounds; **Low** = polish, maintainability, edge case; **Info** = observation worth knowing.

---

## 1. Executive summary

The architecture is sound: one posting path (`postStockMovement`), transactions on every stock-affecting workflow, optimistic balance guards, scoped permission helpers, immutable movements, idempotency records, and a consistent response envelope. The M1–M6 work holds together.

The issues that matter are concentrated in five places:

1. **Stock-count posting does not implement the documented reconciliation rule.** It sets the balance to the counted quantity at post time, so any movement recorded between submit/approve and post is silently erased rather than reconciled (`stock-count.service.js:450`).
2. **Fractional quantities are stored as IEEE-754 doubles and the running balance is never re-rounded**, contradicting the invariant that avoids IEEE-754 accumulation (`inventory.service.js:97`, `StockBalance.js:8`).
3. **Idempotency bookkeeping lives outside the posting transaction**, so a crash between commit and record completion blocks retries for 24 h, and a failure to write the completion row deletes the key after the effect was already applied (`idempotency.js:55–100`).
4. **The business-settings form initialises from an empty state**, so a Save can overwrite the approval threshold with `0` and re-enable public registration without the admin touching those fields (`SettingsPage.jsx:123–140`).
5. **The UI is materially thinner than the API**: no product/supplier edit screens, no team role/store management, product pickers capped at 100 rows, and every form regenerates its `Idempotency-Key` per click.

Counts (severity-tagged findings only): **High 3 · Medium 21 · Low 47 · Info 14**. In addition, §8 lists 8 dead/duplicate code items and §11 lists 5 documentation drifts.

---

## 2. Data integrity and correctness

| ID | Sev | Location | Finding | Recommended fix (not applied) |
| -- | --- | -------- | ------- | ----------------------------- |
| C1 | **High** | `stock-counts/stock-count.service.js:450` | Post computes `quantityDelta = countedQty − currentQty`, i.e. it forces the balance to the counted number. `AGENTS.md` §6 says to apply the reconciled *variance* (`countedQty − systemQtyAtStart`) to the current balance. Movements created after approval are erased instead of reconciled (`interveningMovementQty` is computed at submit but never used at post). | Post `quantityDelta = item.variance` (or `countedQty − systemQtyAtStart`), re-check for movements since `startedAt` at post time and require a fresh reconciliation if any appeared; keep an explicit note recording the applied delta. Add a regression test where stock moves between approve and post. |
| C2 | **High** | `inventory/inventory.service.js:97`; `inventory/models/StockBalance.js:8` | `quantityOnHand` is a `Number`; `nextQuantity = balance.quantityOnHand + quantityDelta` is never re-rounded to the product's scale (`roundToScale` is only applied to inputs). Repeated `0.1`-style movements on `kg`/`litre`/`meter` accumulate drift (`40.800000000000004`), and the drift is written to the ledger and shown in reports. | Store quantities as scaled integers (thousandths) or `Decimal128`, or at minimum `roundToScale(nextQuantity, product.unitOfMeasure)` before the conditional update. Add a unit test with 100 alternating ±0.1 movements. |
| C3 | **Medium** | `purchase-orders/purchase-order.rules.js:33, 84`; caller `purchase-order.service.js:311` | `applyReceiptLines` is documented "Pure: returns a new items array" but mutates each `item.receivedQty` in place and returns the same objects. The caller ignores the return value, so the contract is effectively "mutates and returns", which is a trap for future callers and makes the helper untestable in isolation. | Either return cloned items and use the return value, or rename to `applyReceiptLinesInPlace` and document the mutation. |
| C4 | **Medium** | `adjustments/adjustment.service.js:108–109` vs `:149` | A positive adjustment line without an explicit `unitCost` defaults to `product.baseCost`, while `costOf()` falls back to the store's `averageCost` for lines whose cost is null. The submitted approval value therefore depends on `baseCost` even though posting/valuation use average cost — a threshold-sensitive amount can be under- or over-stated. | Default positive lines to the current store average cost (as of submit) and snapshot it on the line; keep `baseCost` only for products with no balance. |
| C5 | **Medium** | `users/users.service.js:209–262` (`updateBusiness`) | Currency can be changed at any time. All stored money is integer minor units of the *old* currency; nothing converts or blocks the change, so a USD→JPY switch silently reinterprets history. | Block currency changes once any money-bearing document/balance exists, or add an explicit migration/confirmation flow and audit entry. |
| C6 | **Medium** | `stock-counts/stock-count.service.js:148–176` | `startStockCount` performs a guarded `updateOne` and then `count.save({ session })` writing `status`, `startedAt`, `startedBy` again. Two writes to the same document for one transition; the second one is redundant and obscures which write is authoritative. | Keep the guarded `updateOne`, then mutate only `items[].systemQtyAtStart` and `save()` (or use a single guarded `updateOne` with `$set` for all fields). |
| C7 | **Medium** | `transfers/transfer.service.js:250–290` | `approveTransfer` / `rejectTransfer` read, check `status`, mutate the document and `save()` with no conditional write or version guard. Two concurrent requests can both succeed (approve then overwrite with reject, or duplicate audit rows), unlike dispatch/receive which use guarded `updateOne`. | Use `updateOne({_id, status: 'requested'}, …)` and treat `modifiedCount !== 1` as `INVALID_STATE_TRANSITION`, as dispatch already does. |
| C8 | **Medium** | `inventory/idempotency.js:55–100` | The `IdempotencyRecord` is created outside the handler's transaction and completed after commit. (a) Crash after commit leaves `in_progress` → retries get `IDEMPOTENCY_CONFLICT` for up to 24 h. (b) If the completion `updateOne` fails, the `catch` deletes the key even though the effect committed, so the replay contract is broken (document state guards usually turn the retry into a 409 rather than a double post, but the client sees an error after a successful operation). | Store the record inside the same session/transaction as the posting, or mark completion with a retryable "reconcile" path and never delete a record whose handler already returned. Consider making `in_progress` records older than N minutes retryable. |
| C9 | **Medium** | `stock-counts/stock-count.service.js:200–235` | `saveCountedItems` runs outside a transaction, uses read → check → `save()` with no version guard. It can interleave with `submitStockCount` (which snapshots `variance` from `countedQty`), leaving `countedQty` changed but `variance` stale. | Wrap in `runInTransaction`, add a guarded update on `status: 'counting'` and/or add a `version` field to `StockCount` like `StockTransfer`. |
| C10 | **Low** | `adjustments/adjustment.service.js:416`; `stock-counts/stock-count.service.js:472` | After the guarded `updateOne` already wrote `status: 'posted'`, the in-memory document is assigned `status/postedBy/postedAt` without saving. Harmless today (returned document is more accurate) but reads like a missing save and will confuse future maintainers. | Either remove the assignments and re-read, or assign before the `updateOne` and drop the duplicate write. |
| C11 | **Low** | `purchase-orders/purchase-order.service.js:264–267` | Receipt number is allocated from a sequence **outside** the transaction. An aborted transaction burns a number, so receipt numbers are unique but not gap-free. | Document that numbers may have gaps, or move allocation into the transaction and accept retry duplication risk (document the trade-off). |
| C12 | **Low** | `stores/stores.service.js`, `products/product.service.js`, `suppliers/supplier.routes.js`, `users/users.service.js`, `transfers/transfer.service.js:220–235/261/289` | Audit rows for catalog/store/supplier/business/membership and for transfer `request/approve/reject` are written *after* the domain write and outside a transaction. If `recordAudit` fails, the caller gets a 500 although the change persisted; the audit trail can miss an event. | Wrap document write + audit in `runInTransaction` for these paths (the stock workflows already do). |
| C13 | **Low** | `inventory/inventory.service.js:120–137` | `StockBalance.updateOne` does not pass `runValidators`, so the schema `min: 0` / `quantityReserved` validators cannot catch a bad write; safety relies entirely on the JS `nextQuantity < 0` check and the version guard. | Either pass `runValidators: true` (with the precision fix) or add an assertion/comment that the schema validators are second-line only. |
| C14 | **Low** | `client/src/lib/format.js:2–27`; all money labels | Money formatting and the "major units = minor / 100" assumption are hardcoded to two decimals. `Intl` is used for display, but input parsing/formatting and every raw `/100` assume exponent 2, so a zero-decimal currency (JPY) or three-decimal currency is displayed/entered wrong even though the server stores `currency` + minor units. | Centralise currency exponent (server-provided or an explicit map) and use it in `formatMoney`, `formatMoneyInput`, `parseMoneyToMinor`, and the settings threshold field. |
| C15 | **Info** | `purchase-orders/purchase-order.rules.js:80–83` | Receipt precision uses `receivedQty > orderedQty + 1e-9`; correct in practice, but the epsilon is a floating-point workaround that would disappear with scaled-integer quantities (C2). | Revisit together with C2. |

---

## 3. Authorization, security, sessions

| ID | Sev | Location | Finding | Recommended fix |
| -- | --- | -------- | ------- | --------------- |
| S1 | **Medium** | `reports/dashboard.service.js:30` | `activeSkus` counts **all** products in the business for every role, while the dashboard copy says "Live figures for your assigned stores" and every other KPI is store-scoped. A clerk assigned to one store sees the whole catalog's SKU count. | Either scope the KPI (count distinct products with balances in scope) or relabel it as a business-wide catalog metric. Pick one and test both roles. |
| S2 | **Low** | `inventory/inventory.routes.js:111–119`; `assertStoreFilter` copies in `purchase-order.routes.js:117`, `adjustment.routes.js:95`, `stock-count.routes.js:95`, `transfer.routes.js:105` | A `storeId` outside the membership scope returns `400 Invalid store filter` instead of `403`. The same helper is duplicated five times. | Move one `assertStoreFilter(auth, storeId)` into `shared/auth/permissions.js`, throw `ForbiddenError` for out-of-scope IDs, and reuse it everywhere (including reports/low-stock, see S3). |
| S3 | **Low** | `reports/report.service.js:40–48`; `inventory/low-stock.service.js:9–16` | Filtering by `storeId` is done by assigning `match.storeId = …` on top of a filter returned by `withStoreFieldScope`. This is safe **only** because that helper currently wraps scope in `$and`; if it is ever refactored to return `{ storeId: { $in } }` directly, the assignment silently widens scope to any store. | Call the shared `assertStoreFilter` (S2) before adding `storeId`, and add an integration test that a manager/villain passing another store's ID gets 403/empty, not data. |
| S4 | **Low** | `audit/audit.routes.js:33–38` | For non-owner/admin roles the audit filter is `storeId: { $in: storeIds }`, which excludes all business-level events (`storeId: null`: business settings, catalog, invitations). Behaviour may be intended, but it is undocumented and means a manager cannot audit product price changes they are allowed to make. | Document the policy in `docs/api.md`; alternatively allow business-level events for roles that can manage catalog, while still hiding account/auth events. |
| S5 | **Low** | `middleware/authenticate.js:13–35` | Every authenticated request performs 4 queries (session, user, membership, business); membership/business rarely change. Sessions never slide or rotate; the cookie is a fixed 7 days. | Cache membership+business per session for a short TTL (and invalidate on role/status/settings change), or `$lookup` into one aggregation. Consider sliding expiry with an absolute cap. |
| S6 | **Low** | `config/env.js:21`; `app.js:35` | `TRUST_PROXY` defaults to `1`. If the API is ever exposed directly (or behind a proxy that does not strip client headers), a client can spoof `X-Forwarded-For` and evade the IP-based rate limiters. | Default to `0`/`false` and require an explicit value in deployment docs; `docs/deployment.md` should call this out as a security setting. |
| S7 | **Low** | `modules/auth/auth.routes.js:63, 75, 86`; `middleware/authRateLimit.js` | Login is limited to 5 attempts/15 min **per IP**. Large offices behind a single NAT will lock each other out, and rotating IPs trivially bypass the limit. There is no per-account throttling or lockout. | Add a per-email/per-account counter (and audit `auth.login_failed`), keep the IP limit as a second layer. |
| S8 | **Low** | `app.js:38–53` | Origin is enforced twice: by the `cors` origin callback and by the custom mutation middleware. Duplicate policy means one can drift from the other. | Keep one mechanism (the explicit middleware is clearer because it also covers non-CORS clients) and delete the duplication. |
| S9 | **Low** | `audit/audit.routes.js:62–72` | Actor/store lookups for audit rows are not business-scoped (`Store.find({ _id: { $in } })`). Safe today because IDs come from already-scoped entries, but one careless reuse would leak names across businesses. | Add `businessId` to both lookups for defence in depth. |
| S10 | **Info** | `shared/auth/sessionCookie.js:24–45` | Cookie flags are correct: `httpOnly`, `sameSite: 'lax'`, `secure` in production, SHA-256 hashed token at rest, TTL index on `expiresAt`. Logout revokes the current session only (other devices stay signed in) — acceptable, worth documenting. | Document multi-session behaviour; add "sign out everywhere" later if needed. |
| S11 | **Info** | `shared/auth/permissions.js` | Scope helpers and the role matrix match `AGENTS.md`, and the `_id` vs `storeId` distinction is documented in code comments. This was the highest-risk area and is implemented carefully. | Keep the comments; add tests for every `Limited` definition when new roles/permissions appear. |

---

## 4. API contract, middleware, error handling

| ID | Sev | Location | Finding | Recommended fix |
| -- | --- | -------- | ------- | --------------- |
| A1 | **Medium** | `middleware/errorHandler.js:23` | `err instanceof SyntaxError` is mapped to `400 Malformed JSON` for *any* `SyntaxError`. A `JSON.parse`/programming bug deep in a service becomes a client error and is never logged as a 500. Only Express body-parser failures (`err.type === 'entity.parse.failed'`, `err instanceof SyntaxError && err.status === 400 && 'body' in err`) should map. | Narrow the condition, add a unit test where a service throws `new SyntaxError('bug')` and expect 500 + logged `requestId`. |
| A2 | **Low** | `app.js:60–66` | `/health` and `/api/v1/health` return **503** with `success: true`. Every other endpoint uses `success: false` for non-2xx, and a generic client that trusts the envelope will treat degraded as OK. | Return `success: healthy` (and the standard error envelope when degraded), or use 200 with `status: 'degraded'` and let orchestrators read the flag. |
| A3 | **Low** | `app.js:56–58` | `express.json()` is mounted before `requestIdMiddleware`, so body-parse failures are handled without `req.id`; the error log line for them loses correlation. | Move `requestIdMiddleware` above the body parser. |
| A4 | **Low** | `reports/report.routes.js:37–43`; `report.service.js:26` | `from`/`to` are validated as arbitrary strings (max 40) for most reports and only parsed in `resolveDateRange`, while `/inventory/movements` uses `z.coerce.date()`. Invalid dates therefore produce a different error shape/code per endpoint, and the schema does not reject junk early. | Use `z.coerce.date()` (or a shared `dateRangeSchema`) in `baseQuerySchema`. |
| A5 | **Low** | `reports/report.routes.js:79–85` | Cost fields are stripped for a hardcoded role list rather than by permission (`viewFinancialReports`). Any future role added to the permission table will silently see costs until someone finds this line. | Key the decision off the permission module (e.g. `hasPermission(role, 'viewFinancialReports')`). |
| A6 | **Low** | `reports/report.routes.js:137–190` views `purchase-summary`/`adjustment-summary` | These endpoints return a capped row set with `meta: {}` (no pagination) while the UI presents the totals as complete. Consumers cannot tell data was truncated. | Add `meta.truncated`/explicit limit, or paginate like the other reports. |
| A7 | **Low** | action routes (`submit/approve/reject/cancel`) | These POSTs don't take an `Idempotency-Key`; a retry after a network timeout returns `409 INVALID_STATE_TRANSITION` instead of replaying success. Stock posting actions do replay; the behaviour differs by endpoint. | Either document "state transitions are 409 on replay" in `docs/api.md`, or accept the key and replay the stored result. |
| A8 | **Low** | `middleware/errorHandler.js:5–7` | The 404 message echoes `method` + `originalUrl`. Harmless for an authenticated app but unnecessary path disclosure. | Use a generic "Route not found." message. |
| A9 | **Info** | `app.js:58–88` | Route mounting is consistent (`/api/v1/<module>`), all routers authenticate at the top, health is exempt, and `notFound`/`error` handlers are last. No stray `express.Router()` mounts or debug routes. | — |
| A10 | **Info** | `shared/validation/pagination.js` | `page` allows up to 100 000 with `limit` max 100, so a `skip` of ~10M is possible on large collections. It is bounded, but expensive on unindexed sorts. | Cap `page` to something realistic (e.g. 10 000) or use cursor pagination for the ledger/audit views. |

---

## 5. Reports and dashboard

| ID | Sev | Location | Finding | Recommended fix |
| -- | --- | -------- | ------- | --------------- |
| R1 | **Medium** | `reports/report.service.js:360–375` | `purchaseSummaryReport` applies `$limit: MAX_REPORT_ROWS (100)` **before** computing `totals` in JS, so `totals.orders/orderedValue/receivedValue` silently describe only the first 100 suppliers. | Compute totals in a `$facet` before the limit, or return `truncated: true` and label the totals as "top 100". |
| R2 | **Medium** | `reports/report.service.js:323, 411` | Purchase and adjustment summaries filter on `createdAt`, not on the posting/receipt date. "Purchasing, last 30 days" therefore excludes an older order received yesterday and includes drafts created in the window. | Filter purchase by receipt/posting date (or document the current semantics in the UI heading and `docs/api.md`). |
| R3 | **Low** | `reports/report.service.js:176–205` | `stockValuationReport` joins and `$unwind`s `stores` even when grouping by product (unused), then runs a **second** aggregation (`valuationTotals`) for the totals. | Use one pipeline with `$facet` (rows + totals), and skip the store lookup in product mode. |
| R4 | **Low** | `reports/report.service.js:193` | Valuation rows are capped at 100 with no indication; a business with >100 products/stores sees a truncated table but full totals, which looks inconsistent. | Return `truncated` and surface "showing top 100 by value" in the UI. |
| R5 | **Low** | `reports/report.service.js:262–295` | `stockMovementReport` counts/sorts the entire date window in a `$facet` before paginating; with the 366-day cap this is bounded but can still scan heavily. The index supports `storeId + occurredAt`, so keep the range mandatory. | Keep the cap; consider `$limit` on total computation or an approximate count. |
| R6 | **Low** | `client/src/routes/ReportsPage.jsx:27–33, 78–79` | From/To date inputs are converted with `new Date(\`${value}T00:00:00.000Z\`)` and `23:59:59.999Z`, i.e. interpreted as UTC. A business in UTC−8 asking for "today" gets a shifted window, and the stored `business.timezone` is never used anywhere in reporting. | Send plain `YYYY-MM-DD` and resolve boundaries server-side using `business.timezone`, or explicitly label the filters "UTC". |
| R7 | **Low** | `client/src/routes/ReportsPage.jsx:65` | Failure to load `/stores` for the filter is swallowed (`catch(() => setStores([]))`), silently turning the store filter into "all assigned stores". | Surface a non-blocking warning next to the filter. |
| R8 | **Low** | `client/src/routes/ReportsPage.jsx:185–193` | Label says "Search SKU" but the server searches SKU **and** name. | Rename to "Search product". |
| R9 | **Info** | `reports/dashboard.service.js:18–70` | The dashboard makes ~10 queries (Promise.all for counts, plus 3 lookups for names) on every load, including a full valuation aggregation for financial roles. Fine at SMB scale; no caching layer. | Add short-lived caching or a materialised summary only if load becomes a problem. |
| R10 | **Info** | `reports/report.service.js` | Every aggregation starts with a business/store `$match`, as required by `AGENTS.md` §9. `transferMatch` correctly ANDs the `$or` scope with the store filter. | — |

---

## 6. Frontend — correctness and UX

| ID | Sev | Location | Finding | Recommended fix |
| -- | --- | -------- | ------- | --------------- |
| U1 | **High** | `client/src/routes/SettingsPage.jsx:123–140` | The business form renders immediately (before `/business` resolves) and uses `defaultValue={state.business?.settings... ?? 0}` / `defaultChecked={... ?? true}`. `defaultValue` only applies on mount, so the threshold stays `0.00` and "allow public registration" stays checked even after the real settings load. Clicking **Save settings** without touching those fields writes `adjustmentApprovalThresholdMinor: 0` and `allowPublicRegistration: true`, silently disabling approval thresholds. | Don't render the form until `state.status === 'ready'`, or key it by the loaded business (`key={business.id}`) / use controlled fields. Add a UI test/regression note. |
| U2 | **Medium** | `client/src/routes/ProductsPage.jsx`, `SuppliersPage.jsx` | No edit UI at all. The API supports `PATCH /products/:id` (name, SKU, barcode, category, unit, costs, price, reorder level) and `PATCH /suppliers/:id`, but the UI only creates and toggles active state. A typo in a price or supplier phone number is unfixable from the app. | Add edit forms (or inline editing) reusing the create form with `defaultValue` from the selected record and a stable `key`. |
| U3 | **Medium** | `AdjustmentsPage.jsx:67`, `InventoryPage.jsx:41`, `PurchaseOrdersPage.jsx:70`, `StockCountsPage.jsx:61`, `TransfersPage.jsx:76` | All product pickers fetch `/products?limit=100&isActive=true` once and never search/paginate. A business with 101+ active products cannot put the rest on an opening balance, PO, adjustment, count, or transfer — the option simply does not exist. | Use a searchable/async product picker backed by `GET /products?search=…`, or at minimum load all pages and surface a "more products" hint. |
| U4 | **Medium** | 7 call sites: `InventoryPage.jsx:87,128`, `PurchaseOrdersPage.jsx:269`, `AdjustmentsPage.jsx:220`, `StockCountsPage.jsx:210`, `TransfersPage.jsx:216,297` | `crypto.randomUUID()` is generated **inside each submit handler**, so a timeout + retry after a successful commit is a new idempotent request, not a replay. Server-side guards prevent most double effects, but the "safe to retry" contract is lost (see C8) and users see errors after successful operations. | Generate a stable key per form session/payload (e.g. `useRef` keyed by draft id + payload hash) and reuse it until the request definitively succeeds or the payload changes. |
| U5 | **Medium** | `SettingsPage.jsx:66–96`; `ProductsPage.jsx:112–127`; `SuppliersPage.jsx:51–63` | Store/product/supplier deactivation happens on a single click with no confirmation and no check for open documents. `AGENTS.md` requires confirming stock-affecting or irreversible actions; deactivation silently blocks new drafts and can surprise users mid-workflow. | Add a confirm dialog that states the consequence and, ideally, show counts of open POs/transfers/counts that reference the store. |
| U6 | **Medium** | `client/src/routes/TeamPage.jsx` | Team page is read-only: no role change, status change, or store-assignment UI even though `PATCH /users/:id/{role,stores,status}` exists. Member `storeIds` are not displayed at all, so an admin cannot verify access. The invite form also leaves store checkboxes enabled when role `admin` is selected (they are ignored). | Add role/status/store controls guarded by the same rules as the API; display assigned stores per member; hide/disable store checkboxes for `admin`. |
| U7 | **Medium** | `ReportsPage.jsx:126–140` | `role="tablist"` with buttons but no roving `tabIndex`, no Arrow/Home/End handling, and no `aria-orientation`. The ARIA tabs pattern is incomplete for keyboard users. | Implement the standard tabs keyboard model (or drop `role="tab"` and use a plain button group with `aria-pressed`). |
| U8 | **Low** | all page loaders (`load` callbacks) | No `AbortController`; `apiRequest` already accepts `signal` but nothing uses it. Rapid filter/page changes can let an older response land last and overwrite newer results. | Track the latest request (or abort the previous one) in each `useEffect` cleanup. |
| U9 | **Low** | `client/src/lib/apiClient.js:30–43` | `const payload = await response.json().catch(() => null)` then `if (!response.ok || !payload?.success)` throws. A future 204/empty 2xx response is treated as an error. | Allow empty bodies for 204/205 and only require the envelope when a body is present. |
| U10 | **Low** | `SettingsPage.jsx`, `ProductsPage.jsx`, `AdjustmentsPage.jsx`, `PurchaseOrdersPage.jsx` | One `formError`/`notice`/`pending` trio is shared by multiple forms on a page (business + store, product + category, create + edit). Errors show up next to the wrong form and `pending` disables unrelated buttons. | Scope state per form section (small reducer or per-form component). |
| U11 | **Low** | `InventoryPage.jsx:110–135`; `PurchaseOrdersPage.jsx:232–240`; `TransfersPage.jsx:198–206`; `AdjustmentsPage.jsx:201–210`; `StockCountsPage.jsx:194–218` | `window.confirm` / `window.prompt` are used for stock-affecting confirmations and rejection reasons. They are keyboard-accessible but unstyled, uncustomisable, blocked in some embedded webviews, and the prompt has no client-side length validation (server caps at 500). | Replace with an accessible in-app dialog component; keep native dialogs only as a deliberate fallback. |
| U12 | **Low** | `InventoryPage.jsx:322` | Quantity input allows `step="0.001"` for every unit, including `piece`/`box`/`pack` where the server rejects fractional values. Users only learn the rule from a server error. | Switch `step`/`min` by selected product's `unitOfMeasure` and validate before submit. |
| U13 | **Low** | `ReportsPage.jsx`, inventory, POs, counts, transfers | Tables render raw numeric values (`40.800000000000004`, long decimals). There is no shared quantity formatter respecting unit scale. | Add `formatQuantity(value, unit)` that rounds to the unit's scale and use it in every table. |
| U14 | **Low** | `ProductsPage.jsx`, `SuppliersPage.jsx` | Lists have no status filter and no pagination controls for suppliers (`limit=100` hardcoded); deactivated records are mixed with active ones. | Add an `isActive` filter and pagination for suppliers. |
| U15 | **Low** | `AppLayout.jsx:64–78` | Mobile navigation has `aria-expanded`/`aria-controls` but no Escape handling, no focus management when opened, and no backdrop; the toggle is visually earlier than the sidebar but later in DOM order. | Add Escape-to-close, focus the first link on open, and consider a backdrop. |
| U16 | **Low** | `App.jsx:20–37`; `navigation.js` | `SectionPage` and the `milestone`/`IMPLEMENTED_PATHS` machinery are dead: every nav path is implemented, so `sectionRoutes` is always empty. `formatQuantity` is also unused. | Remove `SectionPage`, the `milestone` field, and the unused helper (or keep `milestone` only if roadmap tooling uses it — it does not). |
| U17 | **Low** | all pages | Role checks are duplicated client-side (`MANAGE_ROLES`, `APPROVE_ROLES`, `CREATE_ROLES`, `POST_ROLES`, `WRITE_ROLES`) as literal arrays that mirror the server permission table. A server-side permission change will silently leave the UI wrong. | Have `/auth/me` return the actor's effective permissions and use `hasPermission`-style checks; keep server enforcement unchanged. |
| U18 | **Low** | `client/src/routes/*.jsx` | `crypto.randomUUID()` requires a secure context. Visiting the Vite dev server over plain HTTP from a phone/LAN (`http://192.168.x.x:5173`) throws `TypeError` when a form is submitted. | Add a small UUID fallback (or require HTTPS in docs for device testing). |
| U19 | **Info** | `client/src/styles/global.css` | Focus-visible outline, skip link, table scroll wrapper, badge contrast, and 860/640 breakpoints are present and sensible; no animation to disable. Colour is never the only status cue (text labels accompany badges). | Keep the pattern; add `prefers-contrast`/dark-mode only if requested. |

---

## 7. Concurrency and idempotency

| ID | Sev | Location | Finding | Recommendation |
| -- | --- | -------- | ------- | -------------- |
| I1 | **Medium** | `idempotency.js:55–100` | Crash window described in C8: `in_progress` records block retries for 24 h; completion failure deletes the key after commit. | Move record + handler into one transaction, or reconcile `in_progress` records against the document state before returning 409. |
| I2 | **Medium** | `transfers/transfer.service.js:250–290` | Concurrent approve/reject (C7). | Guarded `updateOne` on `status: 'requested'`. |
| I3 | **Low** | `stock-counts/stock-count.service.js:200–235` | `saveCountedItems` race (C9). | Transaction + version guard. |
| I4 | **Info** | `inventory/inventory.service.js:33–49, 121–137` | `runInTransaction` relies on `session.withTransaction` (safe retries on transient errors), and balance updates use `{_id, version, quantityOnHand}` + `$inc version`. Receipts/dispatch/receive/post apply FSM guards. This is the strongest part of the codebase. | Add a regression test for the version-conflict path at the HTTP level (one exists in `concurrency.test.js`, keep it). |
| I5 | **Info** | `inventory/models/StockMovement.js:54–62` | Unique partial indexes on `{businessId, idempotencyKey, …}` and on `reversesMovementId` backstop duplicate movements/reversals even if the idempotency record is lost. | Keep; they are the real safety net. |

---

## 8. Dead, duplicated, and unnecessary code

| ID | Location | Note |
| -- | -------- | ---- |
| D1 | `inventory/low-stock.service.js:102–107` | `countLowStock` is exported but never imported anywhere (dashboard uses `listLowStock(...).total`). |
| D2 | `client/src/lib/format.js:29` | `formatQuantity` unused. |
| D3 | `client/src/routes/SectionPage.jsx`, `App.jsx:20–37`, `navigation.js` | `SectionPage`, `IMPLEMENTED_PATHS`, and `milestone` are unreachable/unused. |
| D4 | 5 route files | `assertStoreFilter` duplicated (`purchase-order.routes.js:117`, `adjustment.routes.js:95`, `stock-count.routes.js:95`, `transfer.routes.js:105`, plus inline logic in `inventory.routes.js:111`). |
| D5 | `inventory/models/StockAlert.js` (`toObjectId`), `reports/report.service.js:20–22` | Same `toObjectId` helper duplicated (and `low-stock.service.js` imports the model's copy). |
| D6 | `purchase-order.service.js:431`, `adjustment.service.js:484`, `stock-count.service.js:541`, `transfer.service.js:646`, `supplier.routes.js:66` | Inline `search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')` duplicates `escapeRegex` from `shared/validation/pagination.js` (which the report services already use). |
| D7 | `app.js:38–53` | Duplicate Origin enforcement (S8). |
| D8 | `products/product.service.js` vs `product.routes.js` | Product body/PATCH schemas and `serializeProduct` live in different layers than the supplier module (which keeps schema+serializer in the route file). Both patterns work; pick one per module to reduce surprise. |

---

## 9. Performance and indexes

| ID | Sev | Location | Finding |
| -- | --- | -------- | ------- |
| P1 | **Low** | `middleware/authenticate.js:13–35` | 4 queries per request; see S5. |
| P2 | **Low** | `audit/models/AuditLog.js:23–24` | Indexes are `{businessId, createdAt}` and `{businessId, entityType, entityId, createdAt}`. Scoped audit reads (`storeId: {$in}` + date) have no matching index and will scan the business's log. Add `{businessId, storeId, createdAt}`. |
| P3 | **Low** | `suppliers/models/Supplier.js:17` | `{businessId, name}` is not unique, unlike `Category` (unique per business). Duplicate supplier names are allowed and will make the purchasing report look wrong. Decide and document; if uniqueness is intended, add a partial/unique index and a duplicate-key error mapping like stores. |
| P4 | **Low** | 5 client pages | Each mount re-fetches stores + up to 100 products + its own list; no shared cache. Fine now, noticeable on slow connections. |
| P5 | **Info** | `reports/report.service.js` | Aggregations are business/store-scoped and rely on the indexes in the models (`{businessId, storeId, status, createdAt}` etc.). No unbounded scans beyond the 366-day/100-row caps. |
| P6 | **Info** | `server/vitest.config.js` | Serial file execution makes the suite ~12 minutes; see testing section. |

---

## 10. Testing gaps

| ID | Sev | Finding |
| -- | --- | ------- |
| T1 | **Medium** | No automated tests for the client at all (no test runner in `client/package.json`) and no E2E. Every UI finding above (U1–U19) is unguarded. At minimum add Vitest + React Testing Library for form initialisation, role gating, and request-key reuse. |
| T2 | **Medium** | Missing backend regression tests for: count posting after an intervening movement (C1), report `storeId` scope for manager/viewer against a foreign store (S3), idempotency completion failure/replay (C8/I1), concurrent approve+reject (C7), currency change with existing data (C5), and malformed-JSON vs programming `SyntaxError` (A1). |
| T3 | **Low** | `unit/errorHandler.test.js` covers Zod/AppError/validation but not the `SyntaxError` branch, so A1 is invisible to the suite. |
| T4 | **Low** | Integration tests require either a real replica-set `TEST_MONGODB_URI` or `mongodb-memory-server`; `hookTimeout: 300000` and serial execution are pragmatic but make local feedback slow and dependent on network/Atlas (previously observed flakiness). |
| T5 | **Low** | Tests assert through HTTP only; no direct assertions on invariants such as `0 ≤ quantityReserved ≤ quantityOnHand` after every workflow, and no property-based tests for MWAC rounding/precision. |
| T6 | **Info** | 20 files / 80 tests cover the important paths: cross-business denial, clerk restrictions, receipt/reversal idempotency, insufficient stock, transfer discrepancies, count reconciliation, and concurrency. Coverage is good for M1–M5; the gaps above are what M6 did not add. |

---

## 11. Docs drift

| ID | Location | Finding |
| -- | -------- | ------- |
| DOC1 | `AGENTS.md` §6 vs `stock-count.service.js:450` | Documented "apply the reconciled variance against current balance"; code applies `countedQty − currentQty`. Fix the code (C1) rather than the doc, then add the missing sentence to `docs/domain-model.md` describing exactly when `variance` vs `countedQty` is applied. |
| DOC2 | `docs/api.md:51–69` vs `TeamPage.jsx` | The API lists role/store/status management endpoints that the UI does not expose (U6). Either finish the UI or state in `README` that team management is API-only for now. |
| DOC3 | `docs/api.md:83–87` | Report descriptions don't mention row caps (100), date-filter semantics (`createdAt` vs posting date), or that summaries are not paginated. Add these constraints so clients aren't surprised. |
| DOC4 | `docs/domain-model.md:41` | MWAC documentation is correct for integer minor units but says nothing about fractional **quantities**; add the storage/precision decision once C2 is resolved. |
| DOC5 | `docs/deployment.md` | Should state the `TRUST_PROXY` requirement and the secure-context expectation for `crypto.randomUUID`/cookies. |

---

## 12. Seed and tooling

| ID | Sev | Location | Finding |
| -- | --- | -------- | ------- |
| Z1 | **Low** | `server/src/seed/seed.js` | The seed is guarded by "business slug exists → exit", but the whole run is not transactional. A failure halfway (e.g. Atlas timeout) leaves a partially seeded business that blocks every future `npm run seed` until the demo data is removed manually. |
| Z2 | **Low** | `seed/seed.js:225–240` | Seeded opening quantities use `Math.round(raw * 1000) / 1000`, consistent with current Number storage; once C2 changes storage, update the seed accordingly. |
| Z3 | **Info** | `scripts/dev.js` | Uses `npm.cmd` + `shell: true` on Windows as documented, proxies `/api` and `/health`, and exits correctly on child failure. No findings. |

---

## 13. Suggested remediation order

1. **Data correctness before polish**
   1. C1 stock-count posting semantics (+ regression test).
   2. C2 fractional quantity storage/rounding (decide scaled integers vs Decimal128; migrate seed/tests).
   3. C8/I1 idempotency transaction placement.
   4. C7 transfer approve/reject guards; C9 count entry guard.
2. **Security/API consistency**
   5. S1 dashboard KPI scope, S2/S3 shared store-scope assertion + 403.
   6. A1 SyntaxError narrowing, A2 health envelope, A3 request-id order.
3. **User-visible UI fixes**
   7. U1 settings form initialisation (highest UI risk).
   8. U2 product/supplier edit, U3 product picker, U4 idempotency keys, U5 confirmations, U6 team management.
4. **Reports**
   9. R1 totals truncation, R2 date-field semantics, R6 timezone handling.
5. **Cleanup**
   10. D1–D8 duplication/dead code, U16, P2/P3 indexes, T1–T3 tests, DOC1–DOC5.

Each step should land with its test(s) and a `docs/` update where behaviour is user-visible. No item above is fixed in this review.

---

## 14. What was checked and what was not

**Checked:** every server module and shared helper, all models/indexes, route schemas and permission wiring, middleware order, transaction boundaries, idempotency and movement indexes, seed logic, every React page/component/context/helper, both stylesheets, all unit and integration test files, and the `docs/` set. `npm run lint` was re-run on the review baseline and passed.

**Not checked:** no browser/manual UI pass, no accessibility audit with a screen reader or axe, no load testing, no production-like deployment run, and the full test suite was not re-executed (last run at M6: 80 tests / 20 files green). The review is static analysis plus targeted reasoning about the runner and data model; findings marked with exact lines should be reproducible without running the app.
