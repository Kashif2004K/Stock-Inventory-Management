import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import {
  formatDateTime,
  formatMoney,
  formatMoneyInput,
  parseMoneyToMinor
} from '../lib/format.js';

const WRITE_ROLES = ['owner', 'admin', 'manager', 'clerk'];
const STATUSES = ['draft', 'submitted', 'partially_received', 'received', 'cancelled'];
const RECEIVABLE = ['submitted', 'partially_received'];
const CANCELLABLE = ['draft', 'submitted', 'partially_received'];

const STATUS_CLASS = {
  draft: 'badge',
  submitted: 'badge badge-warning',
  partially_received: 'badge badge-warning',
  received: 'badge badge-success',
  cancelled: 'badge badge-danger'
};

function emptyLine() {
  return { key: crypto.randomUUID(), productId: '', quantity: '1', unitCost: '' };
}

export function PurchaseOrdersPage() {
  const { auth } = useAuth();
  const canWrite = WRITE_ROLES.includes(auth.membership.role);
  const currency = auth.business.currency;

  const [state, setState] = useState({
    status: 'loading',
    orders: [],
    stores: [],
    suppliers: [],
    products: [],
    meta: { page: 1, totalPages: 1, total: 0 },
    error: ''
  });
  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState({ id: '', mode: 'view' });
  const [receiptInputs, setReceiptInputs] = useState({});
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [lines, setLines] = useState([emptyLine()]);
  const [formStoreId, setFormStoreId] = useState('');
  const [formSupplierId, setFormSupplierId] = useState('');
  const [taxInput, setTaxInput] = useState('0.00');
  const [discountInput, setDiscountInput] = useState('0.00');
  const [editing, setEditing] = useState(null);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      if (search) params.set('search', search);

      const [ordersResponse, storesResponse, suppliersResponse, productsResponse] =
        await Promise.all([
          apiRequest(`/purchase-orders?${params.toString()}`),
          apiRequest('/stores'),
          apiRequest('/suppliers?limit=100'),
          apiRequest('/products?limit=100&isActive=true')
        ]);

      setState({
        status: 'ready',
        orders: ordersResponse.data.purchaseOrders,
        stores: storesResponse.data.stores,
        suppliers: suppliersResponse.data.suppliers.filter((supplier) => supplier.isActive),
        products: productsResponse.data.products,
        meta: ordersResponse.meta,
        error: ''
      });
    } catch (error) {
      setState((prev) => ({ ...prev, status: 'error', error: error.message }));
    }
  }, [page, statusFilter, search]);

  useEffect(() => {
    load();
  }, [load]);

  function updateLine(key, field, value) {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? { ...line, [field]: value } : line))
    );
  }

  function resetForm() {
    setLines([emptyLine()]);
    setEditing(null);
    setFormStoreId('');
    setFormSupplierId('');
    setTaxInput('0.00');
    setDiscountInput('0.00');
  }

  function startEdit(order) {
    setEditing({ id: order.id, orderNumber: order.orderNumber });
    setFormStoreId(order.storeId);
    setFormSupplierId(order.supplierId);
    setTaxInput(formatMoneyInput(order.taxTotal));
    setDiscountInput(formatMoneyInput(order.discountTotal));
    setLines(
      order.items.map((item) => ({
        key: crypto.randomUUID(),
        productId: item.productId,
        quantity: String(item.orderedQty),
        unitCost: formatMoneyInput(item.unitCost)
      }))
    );
    setFormError('');
    setNotice('');
    setExpanded({ id: '', mode: 'view' });
    document.getElementById('po-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function handleSaveOrder(event) {
    event.preventDefault();

    setFormError('');
    setNotice('');

    if (!formStoreId) {
      setFormError('Choose a store.');
      return;
    }
    if (!formSupplierId) {
      setFormError('Choose a supplier.');
      return;
    }

    const items = [];
    for (const line of lines) {
      if (!line.productId) {
        setFormError('Choose a product on every line.');
        return;
      }
      const quantity = Number(line.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        setFormError('Every line needs a quantity greater than zero.');
        return;
      }
      const unitCost = parseMoneyToMinor(line.unitCost);
      if (unitCost === null) {
        setFormError('Unit cost must be an amount like 12.50.');
        return;
      }
      items.push({ productId: line.productId, quantity, unitCost });
    }

    const taxTotal = parseMoneyToMinor(taxInput);
    const discountTotal = parseMoneyToMinor(discountInput);
    if (taxTotal === null || discountTotal === null) {
      setFormError('Tax and discount must be amounts like 0.00.');
      return;
    }

    setPending(true);
    try {
      const body = { storeId: formStoreId, supplierId: formSupplierId, items, taxTotal, discountTotal };
      if (editing) {
        await apiRequest(`/purchase-orders/${editing.id}`, { method: 'PATCH', body });
        setNotice(`${editing.orderNumber} updated. Submit it when it is ready to receive.`);
      } else {
        const response = await apiRequest('/purchase-orders', { method: 'POST', body });
        setNotice(
          `Draft ${response.data.purchaseOrder.orderNumber} created. Submit it when it is ready to receive.`
        );
      }
      resetForm();
      setPage(1);
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function runAction(order, action, path, options = {}) {
    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(path, options);
      setNotice(
        `${response.data.purchaseOrder.orderNumber} is now ${response.data.purchaseOrder.status.replace('_', ' ')}.`
      );
      if (action === 'receive' || action === 'cancel') setExpanded({ id: '', mode: 'view' });
      if (editing && editing.id === order.id && action !== 'receive') resetForm();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  function toggleView(order) {
    setExpanded((prev) =>
      prev.id === order.id && prev.mode === 'view'
        ? { id: '', mode: 'view' }
        : { id: order.id, mode: 'view' }
    );
    setFormError('');
    setNotice('');
  }

  function openReceive(order) {
    const next = {};
    for (const item of order.items) {
      if (item.remainingQty > 0) next[item.productId] = String(item.remainingQty);
    }
    setReceiptInputs(next);
    setExpanded((prev) =>
      prev.id === order.id && prev.mode === 'receive'
        ? { id: '', mode: 'view' }
        : { id: order.id, mode: 'receive' }
    );
    setFormError('');
    setNotice('');
  }

  function handleCancel(order) {
    const message =
      order.receipts.length > 0
        ? `Cancel ${order.orderNumber}? Remaining unreceived quantities will be closed; received quantities and receipt history are kept. This cannot be undone.`
        : `Cancel ${order.orderNumber}? This cannot be undone.`;
    if (!window.confirm(message)) return;
    runAction(order, 'cancel', `/purchase-orders/${order.id}/cancel`, { method: 'POST' });
  }

  async function handleReceive(event, order) {
    event.preventDefault();
    const items = [];
    for (const item of order.items) {
      const raw = receiptInputs[item.productId];
      if (raw === undefined || raw === '') continue;
      const receivedQty = Number(raw);
      if (!Number.isFinite(receivedQty) || receivedQty < 0) {
        setFormError('Received quantities must be zero or more.');
        return;
      }
      if (receivedQty > item.remainingQty) {
        setFormError(
          `Cannot receive more than ${item.remainingQty} ${item.unitOfMeasure} of ${item.productSku}.`
        );
        return;
      }
      if (receivedQty > 0) items.push({ productId: item.productId, receivedQty });
    }

    if (items.length === 0) {
      setFormError('Enter at least one received quantity.');
      return;
    }

    await runAction(order, 'receive', `/purchase-orders/${order.id}/receive`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { items, note: new FormData(event.currentTarget).get('note') || '' }
    });
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="po-heading">
        <h2 id="po-heading">Purchase orders</h2>
        <p className="muted">
          Received quantities enter stock as immutable <span className="mono">purchase_receipt</span>{' '}
          movements. Orders cannot be edited once submitted, and receiving is idempotent.
        </p>

        <form
          className="toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSearch(searchInput.trim());
          }}
        >
          <label>
            Status
            <select
              value={statusFilter}
              onChange={(event) => {
                setPage(1);
                setStatusFilter(event.target.value);
              }}
            >
              <option value="">All statuses</option>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label>
            Search order number or supplier
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={100}
            />
          </label>
          <button type="submit" className="btn">
            Search
          </button>
        </form>

        {formError && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}

        {state.status === 'loading' && <p className="muted">Loading purchase orders...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {state.status === 'ready' && state.orders.length === 0 && (
          <p className="muted">No purchase orders yet.</p>
        )}

        {state.status === 'ready' && state.orders.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Store</th>
                  <th scope="col">Status</th>
                  <th scope="col">Lines</th>
                  <th scope="col">Total</th>
                  <th scope="col">Created</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.orders.map((order) => (
                  <OrderRows
                    key={order.id}
                    order={order}
                    currency={currency}
                    canWrite={canWrite}
                    pending={pending}
                    expanded={expanded.id === order.id}
                    receiving={expanded.id === order.id && expanded.mode === 'receive'}
                    receiptInputs={receiptInputs}
                    setReceiptInputs={setReceiptInputs}
                    onView={() => toggleView(order)}
                    onReceiveToggle={() => openReceive(order)}
                    onReceive={(event) => handleReceive(event, order)}
                    onEdit={() => startEdit(order)}
                    onSubmit={() =>
                      runAction(order, 'submit', `/purchase-orders/${order.id}/submit`, {
                        method: 'POST'
                      })
                    }
                    onCancel={() => handleCancel(order)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Purchase order pages">
            <button
              type="button"
              className="btn"
              disabled={page <= 1}
              onClick={() => setPage((prev) => prev - 1)}
            >
              Previous
            </button>
            <span className="muted">
              Page {state.meta.page} of {state.meta.totalPages}
            </span>
            <button
              type="button"
              className="btn"
              disabled={page >= state.meta.totalPages}
              onClick={() => setPage((prev) => prev + 1)}
            >
              Next
            </button>
          </nav>
        )}
      </section>

      {canWrite && (
        <section className="card" aria-labelledby="new-po-heading" id="po-form">
          <h2 id="new-po-heading">
            {editing ? `Edit draft ${editing.orderNumber}` : 'New purchase order (draft)'}
          </h2>
          {state.stores.length === 0 || state.suppliers.length === 0 || state.products.length === 0 ? (
            <p className="muted">
              Add at least one active store, supplier, and product before creating an order.
            </p>
          ) : (
            <form className="form-stack" onSubmit={handleSaveOrder}>
              <div className="form-grid">
                <label>
                  Store
                  <select
                    name="storeId"
                    required
                    value={formStoreId}
                    onChange={(event) => setFormStoreId(event.target.value)}
                  >
                    <option value="" disabled>
                      Select a store
                    </option>
                    {state.stores.map((store) => (
                      <option key={store.id} value={store.id}>
                        {store.name} ({store.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Supplier
                  <select
                    name="supplierId"
                    required
                    value={formSupplierId}
                    onChange={(event) => setFormSupplierId(event.target.value)}
                  >
                    <option value="" disabled>
                      Select a supplier
                    </option>
                    {state.suppliers.map((supplier) => (
                      <option key={supplier.id} value={supplier.id}>
                        {supplier.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Quantity</th>
                      <th scope="col">Unit cost ({currency})</th>
                      <th scope="col">Line total</th>
                      <th scope="col">
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const product = state.products.find((entry) => entry.id === line.productId);
                      const unitCost = parseMoneyToMinor(line.unitCost);
                      const quantity = Number(line.quantity);
                      const lineTotal =
                        unitCost !== null && Number.isFinite(quantity)
                          ? Math.round(quantity * unitCost)
                          : 0;
                      return (
                        <tr key={line.key}>
                          <td>
                            <select
                              aria-label="Product"
                              value={line.productId}
                              onChange={(event) =>
                                updateLine(line.key, 'productId', event.target.value)
                              }
                              required
                            >
                              <option value="" disabled>
                                Select a product
                              </option>
                              {state.products.map((entry) => (
                                <option key={entry.id} value={entry.id}>
                                  {entry.sku} — {entry.name} ({entry.unitOfMeasure})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              aria-label="Quantity"
                              type="number"
                              min="0.001"
                              step={product?.unitOfMeasure === 'piece' ? '1' : '0.001'}
                              value={line.quantity}
                              onChange={(event) =>
                                updateLine(line.key, 'quantity', event.target.value)
                              }
                              required
                            />
                          </td>
                          <td>
                            <input
                              aria-label="Unit cost"
                              inputMode="decimal"
                              value={line.unitCost}
                              placeholder="0.00"
                              onChange={(event) =>
                                updateLine(line.key, 'unitCost', event.target.value)
                              }
                              required
                            />
                          </td>
                          <td>{formatMoney(lineTotal, currency)}</td>
                          <td>
                            <button
                              type="button"
                              className="btn"
                              disabled={lines.length === 1}
                              onClick={() =>
                                setLines((prev) => prev.filter((entry) => entry.key !== line.key))
                              }
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="toolbar">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setLines((prev) => [...prev, emptyLine()])}
                >
                  Add line
                </button>
                <label>
                  Tax ({currency})
                  <input
                    name="taxTotal"
                    inputMode="decimal"
                    value={taxInput}
                    onChange={(event) => setTaxInput(event.target.value)}
                  />
                </label>
                <label>
                  Discount ({currency})
                  <input
                    name="discountTotal"
                    inputMode="decimal"
                    value={discountInput}
                    onChange={(event) => setDiscountInput(event.target.value)}
                  />
                </label>
              </div>

              <div className="row-actions">
                <button type="submit" className="btn btn-primary" disabled={pending}>
                  {pending ? 'Saving...' : editing ? 'Save draft changes' : 'Create draft'}
                </button>
                {editing && (
                  <button
                    type="button"
                    className="btn"
                    disabled={pending}
                    onClick={() => {
                      resetForm();
                      setFormError('');
                    }}
                  >
                    Cancel edit
                  </button>
                )}
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

function OrderRows({
  order,
  currency,
  canWrite,
  pending,
  expanded,
  receiving,
  receiptInputs,
  setReceiptInputs,
  onView,
  onReceiveToggle,
  onReceive,
  onEdit,
  onCancel,
  onSubmit
}) {
  const receivable = canWrite && RECEIVABLE.includes(order.status);
  const cancellable = canWrite && CANCELLABLE.includes(order.status);
  const editable = canWrite && order.status === 'draft';

  return (
    <>
      <tr>
        <td className="mono">{order.orderNumber}</td>
        <td>{order.supplierName}</td>
        <td>{order.storeName}</td>
        <td>
          <span className={STATUS_CLASS[order.status] || 'badge'}>
            {order.status.replace('_', ' ')}
          </span>
        </td>
        <td>
          {order.items.length}
          {order.receipts.length > 0 && (
            <span className="muted"> · {order.receipts.length} receipt(s)</span>
          )}
        </td>
        <td>{formatMoney(order.grandTotal, currency)}</td>
        <td>{formatDateTime(order.createdAt)}</td>
        <td>
          <div className="row-actions">
            <button
              type="button"
              className="btn"
              aria-expanded={expanded}
              disabled={pending}
              onClick={onView}
            >
              {expanded && !receiving ? 'Close' : 'Details'}
            </button>
            {editable && (
              <>
                <button type="button" className="btn" disabled={pending} onClick={onEdit}>
                  Edit
                </button>
                <button type="button" className="btn" disabled={pending} onClick={onSubmit}>
                  Submit
                </button>
              </>
            )}
            {receivable && (
              <button
                type="button"
                className="btn"
                aria-expanded={expanded && receiving}
                disabled={pending}
                onClick={onReceiveToggle}
              >
                {expanded && receiving ? 'Close' : 'Receive'}
              </button>
            )}
            {cancellable && (
              <button type="button" className="btn" disabled={pending} onClick={onCancel}>
                Cancel
              </button>
            )}
          </div>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={8}>
            <div className="order-detail">
              <h3>
                {order.orderNumber} — {order.supplierName} at {order.storeName}
              </h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Ordered</th>
                    <th scope="col">Received</th>
                    <th scope="col">Remaining</th>
                    <th scope="col">Unit cost</th>
                    <th scope="col">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.productSku} — {item.productName}
                      </td>
                      <td>
                        {item.orderedQty} {item.unitOfMeasure}
                      </td>
                      <td>
                        {item.receivedQty} {item.unitOfMeasure}
                      </td>
                      <td>
                        {item.remainingQty} {item.unitOfMeasure}
                      </td>
                      <td>{formatMoney(item.unitCost, currency)}</td>
                      <td>{formatMoney(item.lineTotal, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <p className="muted">
                Subtotal {formatMoney(order.subtotal, currency)} · Tax{' '}
                {formatMoney(order.taxTotal, currency)} · Discount{' '}
                {formatMoney(order.discountTotal, currency)} · Total{' '}
                <strong>{formatMoney(order.grandTotal, currency)}</strong>
              </p>
              <p className="muted">
                Created {formatDateTime(order.createdAt)}
                {order.submittedAt && ` · Submitted ${formatDateTime(order.submittedAt)}`}
                {order.receivedAt && ` · Fully received ${formatDateTime(order.receivedAt)}`}
                {order.cancelledAt && ` · Cancelled ${formatDateTime(order.cancelledAt)}`}
              </p>

              {order.receipts.length > 0 && (
                <div className="receipt-history">
                  <h4>Receipt history</h4>
                  <ul>
                    {order.receipts.map((receipt) => (
                      <li key={receipt.id}>
                        <span className="mono">{receipt.receiptNumber}</span> ·{' '}
                        {formatDateTime(receipt.receivedAt)} ·{' '}
                        {receipt.items
                          .map((line) => {
                            const item = order.items.find(
                              (entry) => entry.productId === line.productId
                            );
                            return `${line.receivedQty} ${item?.unitOfMeasure || ''} ${
                              item?.productSku || line.productId
                            } @ ${formatMoney(line.unitCost, currency)}`;
                          })
                          .join(' · ')}
                        {receipt.note ? ` — ${receipt.note}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {receiving && receivable && (
                <form className="receive-panel" onSubmit={onReceive}>
                  <h3>Receive against {order.orderNumber}</h3>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col">Remaining</th>
                        <th scope="col">Receive now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            {item.productSku} — {item.productName} ({item.unitOfMeasure})
                          </td>
                          <td>{item.remainingQty}</td>
                          <td>
                            <input
                              aria-label={`Receive quantity for ${item.productSku}`}
                              type="number"
                              min="0"
                              max={item.remainingQty}
                              step={item.unitOfMeasure === 'piece' ? '1' : '0.001'}
                              value={receiptInputs[item.productId] ?? ''}
                              disabled={item.remainingQty <= 0}
                              onChange={(event) =>
                                setReceiptInputs((prev) => ({
                                  ...prev,
                                  [item.productId]: event.target.value
                                }))
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <label>
                    Receipt note
                    <input name="note" maxLength={500} placeholder="Delivery note or remarks" />
                  </label>
                  <button type="submit" className="btn btn-primary" disabled={pending}>
                    {pending ? 'Recording...' : 'Record receipt'}
                  </button>
                </form>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
