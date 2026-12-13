# API conventions

Referenced from `AGENTS.md`. Base prefix: `/api/v1` (except system health if mounted at `/health` or `/api/v1/health`).

## Response contract

```json
{ "success": true, "data": {}, "meta": {} }
```

```json
{
  "success": false,
  "error": { "code": "INSUFFICIENT_STOCK", "message": "The requested quantity exceeds available stock.", "details": {} }
}
```

| Status | Meaning |
| --- | --- |
| 400 | Invalid input / malformed ObjectId / validation failure (`VALIDATION_ERROR`) |
| 401 | Unauthenticated (`UNAUTHORIZED`) |
| 403 | Authenticated but not permitted (`FORBIDDEN`, `BUSINESS_SUSPENDED`) |
| 404 | Missing **or out of business/store scope** (`NOT_FOUND`); never reveal cross-business ownership |
| 409 | State, uniqueness, version, or idempotency conflict (`CONFLICT`, `IDEMPOTENCY_CONFLICT`, `INVALID_STATE_TRANSITION`) |
| 422 | Valid shape, invalid business rule (`INSUFFICIENT_STOCK`, `PRECISION_ERROR`, `OVER_RECEIPT`) |
| 500 | Unexpected error (no internals or stack traces leaked) |

## List endpoints

Validated pagination (`page`, `limit` with max cap), sorting, filtering, and search. Whitelist sortable fields per endpoint; never pass raw user sort expressions to MongoDB. Indexes must match actual query patterns.

## Idempotency contract

All stock-posting or movement-creating `POST` endpoints require an `Idempotency-Key` header (or explicit body field):
- `POST /inventory/opening-balances`
- `POST /inventory/movements/:id/reverse`
- `POST /purchase-orders/:id/receive`
- `POST /adjustments/:id/post`
- `POST /stock-counts/:id/post`
- `POST /transfers/:id/dispatch`
- `POST /transfers/:id/receive`

Replaying the same key with the same payload returns the stored response without re-applying stock changes. Reusing a key with a different route or payload returns `409 IDEMPOTENCY_CONFLICT`.

## Routes

**System** — `GET /health`

**Auth, business, and users**
- `POST /auth/register` (controlled by `Business.settings.allowPublicRegistration`) · `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` · `POST /auth/invitations/accept`
- `GET /business` · `PATCH /business` (settings, currency/timezone/approval thresholds)
- `POST /users/invitations` · `GET /users` · `PATCH /users/:id/role` · `PATCH /users/:id/stores` · `PATCH /users/:id/status`

**Stores and catalog**
- `GET|POST /stores` · `GET|PATCH /stores/:id`
- `GET|POST /products` · `GET|PATCH /products/:id` · `GET /products/:id/stock`
- `GET|POST /categories` · `PATCH /categories/:id`
- `GET|POST /suppliers` · `GET|PATCH /suppliers/:id`

**Purchasing**
- `GET|POST /purchase-orders` · `GET|PATCH /purchase-orders/:id` (draft-only edits)
- `POST /purchase-orders/:id/submit` · `POST /purchase-orders/:id/receive` · `POST /purchase-orders/:id/cancel`

**Inventory, adjustments, stock counts, transfers**
- `GET /inventory/balances` · `GET /inventory/movements` · `GET /inventory/alerts`
- `POST /inventory/opening-balances` · `POST /inventory/movements/:id/reverse` (standalone movements only)
- Adjustments: `GET|POST /adjustments` · `GET|PATCH /adjustments/:id` (draft-only edits) · `POST /adjustments/:id/{submit,approve,reject,post,cancel}`
- Stock counts: `GET|POST /stock-counts` · `GET /stock-counts/:id` · `POST /stock-counts/:id/start` · `PATCH /stock-counts/:id/items` · `POST /stock-counts/:id/{submit,approve,reject,post,cancel}`
- Transfers: `GET|POST /transfers` · `GET|PATCH /transfers/:id` (draft-only edits) · `POST /transfers/:id/{request,approve,reject,dispatch,receive,cancel}`

**Audit & Dashboard**
- `GET /audit-logs` (role/store-scoped, paginated, filterable by entity/action/date; managers and viewers never see account, auth, or invitation administration events)
- Audited changes include purchase orders, receipts, adjustments, stock counts, transfers, standalone reversals, stores, categories, products, suppliers, business settings, invitations, and membership role/store/status updates.
- `GET /dashboard` (scoped KPIs: active SKUs, low-stock count, valuation, POs awaiting receipt, pending approvals, recent movements; valuation is hidden from clerks)

## Reports

All are read-only `GET` endpoints, scoped by `businessId` and authorized `storeIds` in the first `$match`, with capped date windows and row counts. Clerks may call `stock-summary` and `low-stock` only, and those responses omit cost fields for clerks.

| Endpoint | Content |
| --- | --- |
| `/reports/stock-summary` | Product, SKU, store, on-hand, reserved, available, reorder level |
| `/reports/low-stock` | Items at/below reorder threshold, grouped by store/category |
| `/reports/stock-valuation` | Quantity × average cost basis; states the costing method |
| `/reports/stock-movement` | Date, product, store, type, delta, unitCost, source, actor |
| `/reports/purchase-summary` | Ordered vs received, supplier totals, outstanding orders |
| `/reports/adjustment-summary` | Reason, value/quantity impact, approval status, actor |
| `/reports/transfer-performance` | Requested, dispatched, received, discrepancy, in-transit quantities |
