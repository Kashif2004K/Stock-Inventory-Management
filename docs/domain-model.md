# Domain model

Referenced from `AGENTS.md`. Every business-owned record carries `businessId`; store-specific records also carry `storeId` (or `fromStoreId`/`toStoreId` for transfers). All collections have `createdAt`/`updatedAt` timestamps unless noted as append-only. Money is stored in integer minor units (cents/paisa).

## Tenancy and users

**Business** — `name`, `slug` (unique, normalized `trim().toLowerCase()`), `ownerUserId`, `currency` (ISO-4217 code; never hardcode formatting), `timezone`, `status: active | suspended`, `settings: { adjustmentApprovalThresholdMinor (default 0), sensitiveAdjustmentReasons (default ['damage', 'loss']), allowPublicRegistration (default true) }`.
- When `status === 'suspended'`, all mutating API endpoints and non-Owner/non-Admin access return `403 BUSINESS_SUSPENDED` (read-only access remains for Owner/Admin unless restricted).

**Store** — `businessId`, `name`, `code` (normalized uppercase, unique per business `{businessId, code}`), `address?`, `phone?`, `isActive` (default `true`).
- Deactivated stores cannot be used on new drafts; existing in-flight documents may still finish or cancel.

**User** — `name`, `email` (normalized `trim().toLowerCase()`, unique), `passwordHash`, `isActive` (default `true`), `lastLoginAt?`.

**Membership** — `businessId`, `userId`, `role: owner | admin | manager | clerk | viewer`, `storeIds[]`, `status: active | invited | disabled`, `invitedBy?`.
- Index: `{businessId, userId}` unique.
- `storeIds` semantics: `owner` and `admin` implicitly access all stores in the business; `manager`, `clerk`, and `viewer` require a non-empty explicit `storeIds` list (an empty array never grants access to all stores).

**Invitation** (`modules/auth/models`) — `businessId`, `email` (lowercase), `role: admin | manager | clerk | viewer`, `storeIds[]`, `tokenHash` (SHA-256, `select: false`), `invitedBy`, `status: pending | accepted | revoked`, `expiresAt`, `acceptedAt?`.
- Unique partial index `{businessId, email}` where `status: 'pending'`; TTL index on `expiresAt`. Accepting an invitation creates the user (if new) and the `Membership`, then marks the invitation `accepted`.

## Catalog

**Product** — `businessId`, `name`, `sku` (normalized `trim().toUpperCase()`), `barcode?` (normalized `trim()`), `description?`, `categoryId?`, `unitOfMeasure: piece | box | pack | kg | litre | meter`, `baseCost` (integer minor units `>= 0`), `sellingPrice` (integer minor units `>= 0`), `reorderLevel` (`>= 0`), `trackExpiry` (default `false`; inert in v1), `isActive` (default `true`), `imageUrl?`.
- Indexes: `{businessId, sku}` unique (deactivated SKUs stay reserved); `{businessId, barcode}` unique partial index with filter `{ barcode: { $type: 'string', $gt: '' } }`.
- Quantity decimal precision by `unitOfMeasure`:
  - `piece`, `box`, `pack`: integer only (`scale = 0`).
  - `kg`, `litre`, `meter`: up to 3 decimal places (`scale = 3`).
- Deactivated products cannot be added to new drafts; already-submitted POs and transfers can still complete or clear stock.

**Category** — `businessId`, `name`, `parentCategoryId?` (keep UI non-recursive in v1), `isActive` (default `true`).
- Index: `{businessId, name}` unique (case-insensitive or normalized).

**Supplier** — `businessId`, `name`, `contactName?`, `phone?`, `email?`, `address?`, `notes?`, `isActive` (default `true`).

## Inventory

**StockBalance** — current quantity of one product at one store.
- Fields: `businessId`, `storeId`, `productId`, `quantityOnHand` (`>= 0`), `quantityReserved` (default `0`, `0 <= quantityReserved <= quantityOnHand`), `averageCost` (integer minor units `>= 0`), `version` (integer, incremented on every update).
- Unique index: `{businessId, storeId, productId}`.
- **MWAC calculation:** On inflows (`opening`, `purchase_receipt`, `transfer_in`, positive `adjustment_in`/`count_variance`), if `quantityOnHand === 0`, `averageCost = incomingUnitCost`; otherwise `Math.round(((quantityOnHand * averageCost) + (inQty * incomingUnitCost)) / (quantityOnHand + inQty))`. On outflows, `averageCost` stays unchanged.
- Batch/lot-level balances are out of scope until a batch model exists.

**StockMovement (append-only ledger)**
- Fields: `businessId`, `storeId`, `productId`, `movementType`, `quantityDelta` (signed, non-zero), `unitCost` (integer minor units `>= 0`), `balanceAfter` (diagnostic snapshot), `sourceType`, `sourceId?`, `sourceLineId?`, `idempotencyKey`, `reversesMovementId?`, `performedBy`, `occurredAt`, `note?`, `createdAt` (immutable; no updates/deletes).
- `movementType`: `opening | purchase_receipt | sale | customer_return | supplier_return | transfer_out | transfer_in | adjustment_in | adjustment_out | count_variance`. (`sale`, `customer_return`, and `supplier_return` are reserved for future workflows.)
- `sourceType`: `opening_balance | purchase_order | transfer | adjustment | stock_count | movement_reversal`.
- Indexes:
  - `{businessId, storeId, productId, occurredAt: -1}` for ledger queries.
  - `{businessId, idempotencyKey, storeId, productId, movementType, sourceLineId}` unique partial/compound guard against duplicate posting.
  - `{businessId, reversesMovementId}` unique partial index (where `reversesMovementId` exists) to prevent reversing the same movement twice.

**IdempotencyRecord** — ensures safe HTTP replay for all state-changing stock `POST` actions (including zero-variance stock counts).
- Fields: `businessId`, `key`, `method`, `route`, `requestHash`, `status: in_progress | completed`, `responseStatus`, `responseBody`, `expiresAt`.
- Unique index: `{businessId, key, method, route}`. Reusing a key with a different `requestHash` returns `409 IDEMPOTENCY_CONFLICT`.

**Counter** — atomic sequential number generator (`orderNumber`, `transferNumber`, `adjustmentNumber`, `countNumber`).
- Fields: `businessId`, `sequenceName`, `seq` (integer). Unique index: `{businessId, sequenceName}`.

## Documents

All line-item documents forbid duplicate `productId` lines within a single document and snapshot `productName`, `productSku`, and `unitOfMeasure` on each item for historical readability after deactivation.

**PurchaseOrder** — `businessId`, `storeId`, `supplierId`, `supplierName` (snapshot), `orderNumber` (unique per business `{businessId, orderNumber}`), `status: draft | submitted | partially_received | received | cancelled`, `items[]` (`_id`, `productId`, `productName`, `productSku`, `unitOfMeasure`, `orderedQty`, `receivedQty`, `unitCost`, `lineTotal`), `receipts[]` (`receiptNumber`, `idempotencyKey`, `receivedBy`, `receivedAt`, `note?`, `items[] { productId, receivedQty, unitCost }`), `subtotal`, `taxTotal`, `discountTotal`, `grandTotal`, `createdBy`, `submittedAt?`, `receivedAt?`, `cancelledBy?`, `cancelledAt?`.
- Cancelling a `partially_received` PO closes remaining unreceived quantities while preserving `receipts[]` and `receivedQty`.

**StockTransfer** — `businessId`, `fromStoreId`, `toStoreId` (`fromStoreId !== toStoreId`), `fromStoreName`, `toStoreName`, `transferNumber` (unique per business `{businessId, transferNumber}`), `status: draft | requested | approved | rejected | dispatched | partially_received | received | cancelled`, `items[]` (`_id`, `productId`, `productName`, `productSku`, `unitOfMeasure`, `requestedQty`, `dispatchedQty`, `receivedQty`, `discrepancyQty` default `0`, `discrepancyReason?`, `unitCost?` snapshotted from source `averageCost` at dispatch), `createdBy`, `requestedBy?`, `requestedAt?`, `approvedBy?`, `approvedAt?`, `rejectedBy?`, `rejectedAt?`, `rejectionReason?`, `dispatchedBy?`, `dispatchedAt?`, `receivedBy?`, `receivedAt?`, `cancelledBy?`, `cancelledAt?`.
- In-transit quantity per item is derived: `dispatchedQty − receivedQty − discrepancyQty`.
- `cancel` is permitted only while status is `draft | requested | approved` (never after `dispatched`).

**StockAdjustment** — `businessId`, `storeId`, `adjustmentNumber` (unique per business `{businessId, adjustmentNumber}`), `status: draft | pending_approval | approved | rejected | posted | cancelled`, `reasonCode: damage | loss | found | correction | other`, `items[]` (`_id`, `productId`, `productName`, `productSku`, `unitOfMeasure`, `quantityDelta`, `unitCost?`, `note?`), `createdBy`, `submittedBy?`, `submittedAt?`, `approvedBy?`, `approvedAt?`, `rejectedBy?`, `rejectedAt?`, `rejectionReason?`, `postedBy?`, `postedAt?`, `cancelledBy?`, `cancelledAt?`.
- Enforce sign rules: `damage` and `loss` require `quantityDelta < 0`; `found` requires `quantityDelta > 0`; `correction` and `other` require `quantityDelta !== 0`.

**StockCount** — `businessId`, `storeId`, `countNumber` (unique per business `{businessId, countNumber}`), `status: draft | counting | submitted | approved | posted | cancelled`, `items[]` (`_id`, `productId`, `productName`, `productSku`, `unitOfMeasure`, `systemQtyAtStart`, `countedQty`, `variance`, `interveningMovementQty?`), `interveningMovementsDetected` (boolean, default `false`), `reconciliationNote?`, `createdBy`, `startedBy?`, `startedAt?`, `submittedBy?`, `submittedAt?`, `approvedBy?`, `approvedAt?`, `postedBy?`, `postedAt?`, `cancelledBy?`, `cancelledAt?`.
- `startedAt` is recorded when entering `counting` so `submit` and `approve`/`post` can detect movements with `occurredAt >= startedAt`.

**StockAlert** — `businessId`, `storeId`, `productId`, `state: open | resolved`, `availableQtyAtOpen`, `reorderLevel`, `openedAt`, `resolvedAt?`.
- Unique partial index: `{businessId, storeId, productId}` where `state === 'open'`.

## Audit

**AuditLog (append-only)** — `businessId`, `storeId?`, `actorUserId`, `action`, `entityType`, `entityId`, `summary?`, `before?`/`after?` (secrets and PII stripped), `requestId`, `ip?` (only with a defined retention policy), `createdAt` (immutable). Workflows write their audit entry in the same transaction as the business change.
- Index: `{businessId, createdAt: -1}` and `{businessId, entityType, entityId, createdAt: -1}`.
