import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatDateTime, formatMoney } from '../lib/format.js';

const CREATE_ROLES = ['owner', 'admin', 'manager', 'clerk'];
const APPROVE_ROLES = ['owner', 'admin', 'manager'];
const STATUSES = [
  'draft',
  'requested',
  'approved',
  'rejected',
  'dispatched',
  'partially_received',
  'received',
  'cancelled'
];
const CANCELLABLE = ['draft', 'requested', 'approved'];
const RECEIVABLE = ['dispatched', 'partially_received'];

const STATUS_CLASS = {
  draft: 'badge',
  requested: 'badge badge-warning',
  approved: 'badge badge-warning',
  rejected: 'badge badge-danger',
  dispatched: 'badge badge-warning',
  partially_received: 'badge badge-warning',
  received: 'badge badge-success',
  cancelled: 'badge badge-danger'
};

function emptyLine() {
  return { key: crypto.randomUUID(), productId: '', requestedQty: '1' };
}

function receiveKey(transferId, productId) {
  return `${transferId}:${productId}`;
}

export function TransfersPage() {
  const { auth } = useAuth();
  const canCreate = CREATE_ROLES.includes(auth.membership.role);
  const canApprove = APPROVE_ROLES.includes(auth.membership.role);
  const canExecute = canCreate;
  const currency = auth.business.currency;

  const [state, setState] = useState({
    status: 'loading',
    transfers: [],
    stores: [],
    products: [],
    meta: { page: 1, totalPages: 1, total: 0 },
    error: ''
  });
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState('');
  const [receiveInputs, setReceiveInputs] = useState({});
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  const [editing, setEditing] = useState(null);
  const [fromStoreId, setFromStoreId] = useState('');
  const [toStoreId, setToStoreId] = useState('');
  const [lines, setLines] = useState([emptyLine()]);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      const [transfersResponse, storesResponse, productsResponse] = await Promise.all([
        apiRequest(`/transfers?${params.toString()}`),
        apiRequest('/stores'),
        apiRequest('/products?limit=100&isActive=true')
      ]);
      setState({
        status: 'ready',
        transfers: transfersResponse.data.transfers,
        stores: storesResponse.data.stores,
        products: productsResponse.data.products,
        meta: transfersResponse.meta,
        error: ''
      });
    } catch (error) {
      setState((prev) => ({ ...prev, status: 'error', error: error.message }));
    }
  }, [page, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  function resetForm() {
    setEditing(null);
    setFromStoreId('');
    setToStoreId('');
    setLines([emptyLine()]);
  }

  function startEdit(transfer) {
    setEditing({ id: transfer.id, transferNumber: transfer.transferNumber });
    setFromStoreId(transfer.fromStoreId);
    setToStoreId(transfer.toStoreId);
    setLines(
      transfer.items.map((item) => ({
        key: crypto.randomUUID(),
        productId: item.productId,
        requestedQty: String(item.requestedQty)
      }))
    );
    setExpandedId('');
    setFormError('');
    setNotice('');
    document.getElementById('transfer-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function updateLine(key, field, value) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, [field]: value } : line)));
  }

  async function handleSave(event) {
    event.preventDefault();
    setFormError('');
    setNotice('');

    if (!fromStoreId || !toStoreId) {
      setFormError('Choose both a source and a destination store.');
      return;
    }
    if (fromStoreId === toStoreId) {
      setFormError('A transfer must move stock between two different stores.');
      return;
    }

    const items = [];
    for (const line of lines) {
      if (!line.productId) {
        setFormError('Choose a product on every line.');
        return;
      }
      const requestedQty = Number(line.requestedQty);
      if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
        setFormError('Every line needs a positive requested quantity.');
        return;
      }
      items.push({ productId: line.productId, requestedQty });
    }

    setPending(true);
    try {
      const body = { fromStoreId, toStoreId, items };
      if (editing) {
        await apiRequest(`/transfers/${editing.id}`, { method: 'PATCH', body });
        setNotice(`${editing.transferNumber} updated.`);
      } else {
        const response = await apiRequest('/transfers', { method: 'POST', body });
        setNotice(
          `Draft ${response.data.transfer.transferNumber} created. Request it when the details are final.`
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

  async function runAction(transfer, path, options = {}) {
    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(path, options);
      setNotice(
        `${response.data.transfer.transferNumber} is now ${response.data.transfer.status.replace(
          '_',
          ' '
        )}.`
      );
      if (!['dispatched', 'partially_received'].includes(response.data.transfer.status)) {
        setExpandedId('');
      }
      if (editing?.id === transfer.id) resetForm();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  function handleReject(transfer) {
    const reason = window.prompt(`Reason for rejecting ${transfer.transferNumber} (optional):`);
    if (reason === null) return;
    runAction(transfer, `/transfers/${transfer.id}/reject`, {
      method: 'POST',
      body: { reason }
    });
  }

  function handleDispatch(transfer) {
    if (
      !window.confirm(
        `Dispatch ${transfer.transferNumber}? Source stock leaves immediately and a transfer_out movement is written.`
      )
    ) {
      return;
    }
    runAction(transfer, `/transfers/${transfer.id}/dispatch`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() }
    });
  }

  function handleCancel(transfer) {
    if (!window.confirm(`Cancel ${transfer.transferNumber}? This cannot be undone.`)) return;
    runAction(transfer, `/transfers/${transfer.id}/cancel`, { method: 'POST' });
  }

  function openDetails(transfer) {
    const nextExpanded = expandedId === transfer.id ? '' : transfer.id;
    setExpandedId(nextExpanded);
    if (nextExpanded && RECEIVABLE.includes(transfer.status)) {
      setReceiveInputs((prev) => {
        const next = { ...prev };
        for (const item of transfer.items) {
          const key = receiveKey(transfer.id, item.productId);
          if (next[key] === undefined) {
            next[key] = {
              receivedQty: String(item.inTransitQty),
              discrepancyQty: '0',
              reason: item.discrepancyReason || ''
            };
          }
        }
        return next;
      });
    }
    setFormError('');
    setNotice('');
  }

  function updateReceiveInput(transferId, productId, field, value) {
    const key = receiveKey(transferId, productId);
    setReceiveInputs((prev) => ({
      ...prev,
      [key]: { receivedQty: '0', discrepancyQty: '0', reason: '', ...prev[key], [field]: value }
    }));
  }

  async function handleReceive(transfer) {
    const items = [];
    for (const item of transfer.items) {
      const entry = receiveInputs[receiveKey(transfer.id, item.productId)] || {
        receivedQty: String(item.inTransitQty),
        discrepancyQty: '0',
        reason: item.discrepancyReason || ''
      };
      const receivedQty = Number(entry.receivedQty || 0);
      const discrepancyQty = Number(entry.discrepancyQty || 0);
      if (!Number.isFinite(receivedQty) || !Number.isFinite(discrepancyQty)) {
        setFormError(`Enter valid quantities for ${item.productSku}.`);
        return;
      }
      if (receivedQty === 0 && discrepancyQty === 0) continue;
      items.push({
        productId: item.productId,
        receivedQty,
        discrepancyQty,
        discrepancyReason: entry.reason || ''
      });
    }

    if (items.length === 0) {
      setFormError('Enter at least one received or discrepant quantity.');
      return;
    }
    if (
      !window.confirm(
        `Receive into ${transfer.toStoreName}? Received quantities increase destination stock; discrepancies are written off with an audit event.`
      )
    ) {
      return;
    }

    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(`/transfers/${transfer.id}/receive`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: { items }
      });
      const updated = response.data.transfer;
      setNotice(`${updated.transferNumber} is now ${updated.status.replace('_', ' ')}.`);
      setReceiveInputs((prev) => {
        const next = { ...prev };
        for (const item of updated.items) {
          const key = receiveKey(updated.id, item.productId);
          next[key] = {
            receivedQty: String(item.inTransitQty),
            discrepancyQty: '0',
            reason: item.discrepancyReason || ''
          };
        }
        return next;
      });
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="transfers-heading">
        <h2 id="transfers-heading">Stock transfers</h2>
        <p className="muted">
          Transfers move stock between stores. Dispatch snapshots the source average cost and
          reduces stock; receiving adds it at the destination. In-transit quantities are derived,
          never stored.
        </p>

        <form
          className="toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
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
        </form>

        {formError && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}

        {state.status === 'loading' && <p className="muted">Loading transfers...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {state.status === 'ready' && state.transfers.length === 0 && (
          <p className="muted">No transfers yet.</p>
        )}

        {state.status === 'ready' && state.transfers.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Transfer</th>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">Status</th>
                  <th scope="col">Lines</th>
                  <th scope="col">Created</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.transfers.map((transfer) => (
                  <TransferRows
                    key={transfer.id}
                    transfer={transfer}
                    currency={currency}
                    canCreate={canCreate}
                    canApprove={canApprove}
                    canExecute={canExecute}
                    pending={pending}
                    expanded={expandedId === transfer.id}
                    receiveInputs={receiveInputs}
                    onToggle={() => openDetails(transfer)}
                    onEdit={() => startEdit(transfer)}
                    onRequest={() =>
                      runAction(transfer, `/transfers/${transfer.id}/request`, { method: 'POST' })
                    }
                    onApprove={() =>
                      runAction(transfer, `/transfers/${transfer.id}/approve`, { method: 'POST' })
                    }
                    onReject={() => handleReject(transfer)}
                    onDispatch={() => handleDispatch(transfer)}
                    onCancel={() => handleCancel(transfer)}
                    onReceive={() => handleReceive(transfer)}
                    onReceiveChange={(productId, field, value) =>
                      updateReceiveInput(transfer.id, productId, field, value)
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Transfer pages">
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

      {canCreate && (
        <section className="card" aria-labelledby="transfer-form-heading" id="transfer-form">
          <h2 id="transfer-form-heading">
            {editing ? `Edit draft ${editing.transferNumber}` : 'New transfer (draft)'}
          </h2>
          {state.stores.length < 2 || state.products.length === 0 ? (
            <p className="muted">
              Add at least two active stores and one product before creating a transfer.
            </p>
          ) : (
            <form className="form-stack" onSubmit={handleSave}>
              <div className="form-grid">
                <label>
                  From store
                  <select
                    required
                    value={fromStoreId}
                    onChange={(event) => setFromStoreId(event.target.value)}
                  >
                    <option value="" disabled>
                      Select the source store
                    </option>
                    {state.stores.map((store) => (
                      <option key={store.id} value={store.id}>
                        {store.name} ({store.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  To store
                  <select
                    required
                    value={toStoreId}
                    onChange={(event) => setToStoreId(event.target.value)}
                  >
                    <option value="" disabled>
                      Select the destination store
                    </option>
                    {state.stores
                      .filter((store) => store.id !== fromStoreId)
                      .map((store) => (
                        <option key={store.id} value={store.id}>
                          {store.name} ({store.code})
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
                      <th scope="col">Requested quantity</th>
                      <th scope="col">
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.key}>
                        <td>
                          <select
                            aria-label="Product"
                            value={line.productId}
                            required
                            onChange={(event) =>
                              updateLine(line.key, 'productId', event.target.value)
                            }
                          >
                            <option value="" disabled>
                              Select a product
                            </option>
                            {state.products.map((product) => (
                              <option key={product.id} value={product.id}>
                                {product.sku} — {product.name} ({product.unitOfMeasure})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            aria-label="Requested quantity"
                            type="number"
                            min="0"
                            step="0.001"
                            value={line.requestedQty}
                            required
                            onChange={(event) =>
                              updateLine(line.key, 'requestedQty', event.target.value)
                            }
                          />
                        </td>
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
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="row-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setLines((prev) => [...prev, emptyLine()])}
                >
                  Add line
                </button>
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

function TransferRows({
  transfer,
  currency,
  canCreate,
  canApprove,
  canExecute,
  pending,
  expanded,
  receiveInputs,
  onToggle,
  onEdit,
  onRequest,
  onApprove,
  onReject,
  onDispatch,
  onCancel,
  onReceive,
  onReceiveChange
}) {
  const isDraft = transfer.status === 'draft';
  const isRequested = transfer.status === 'requested';
  const isApproved = transfer.status === 'approved';
  const isReceivable = RECEIVABLE.includes(transfer.status);
  const cancellable = canCreate && CANCELLABLE.includes(transfer.status);

  return (
    <>
      <tr>
        <td className="mono">{transfer.transferNumber}</td>
        <td>{transfer.fromStoreName}</td>
        <td>{transfer.toStoreName}</td>
        <td>
          <span className={STATUS_CLASS[transfer.status] || 'badge'}>
            {transfer.status.replace('_', ' ')}
          </span>
        </td>
        <td>{transfer.items.length}</td>
        <td>{formatDateTime(transfer.createdAt)}</td>
        <td>
          <div className="row-actions">
            <button type="button" className="btn" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? 'Close' : 'Details'}
            </button>
            {isDraft && canCreate && (
              <>
                <button type="button" className="btn" disabled={pending} onClick={onEdit}>
                  Edit
                </button>
                <button type="button" className="btn" disabled={pending} onClick={onRequest}>
                  Request
                </button>
              </>
            )}
            {isRequested && canApprove && (
              <>
                <button type="button" className="btn" disabled={pending} onClick={onApprove}>
                  Approve
                </button>
                <button type="button" className="btn" disabled={pending} onClick={onReject}>
                  Reject
                </button>
              </>
            )}
            {isApproved && canExecute && (
              <button type="button" className="btn" disabled={pending} onClick={onDispatch}>
                Dispatch
              </button>
            )}
            {isReceivable && canExecute && (
              <button type="button" className="btn" disabled={pending} onClick={onReceive}>
                Receive entered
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
          <td colSpan={7}>
            <div className="order-detail">
              <h3>
                {transfer.transferNumber} — {transfer.fromStoreName} to {transfer.toStoreName}
              </h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Requested</th>
                    <th scope="col">Dispatched</th>
                    <th scope="col">Received</th>
                    <th scope="col">Discrepancy</th>
                    <th scope="col">In transit</th>
                    <th scope="col">Unit cost</th>
                    {isReceivable && canExecute && <th scope="col">Receive now</th>}
                  </tr>
                </thead>
                <tbody>
                  {transfer.items.map((item) => {
                    const entry = receiveInputs[receiveKey(transfer.id, item.productId)] || {
                      receivedQty: String(item.inTransitQty),
                      discrepancyQty: '0',
                      reason: item.discrepancyReason || ''
                    };
                    return (
                      <tr key={item.id}>
                        <td>
                          {item.productSku} — {item.productName}
                        </td>
                        <td>
                          {item.requestedQty} {item.unitOfMeasure}
                        </td>
                        <td>
                          {item.dispatchedQty} {item.unitOfMeasure}
                        </td>
                        <td>
                          {item.receivedQty} {item.unitOfMeasure}
                        </td>
                        <td>
                          {item.discrepancyQty > 0
                            ? `${item.discrepancyQty} ${item.unitOfMeasure} — ${item.discrepancyReason}`
                            : '—'}
                        </td>
                        <td>
                          {item.inTransitQty} {item.unitOfMeasure}
                        </td>
                        <td>
                          {item.unitCost === null ? '—' : formatMoney(item.unitCost, currency)}
                        </td>
                        {isReceivable && canExecute && (
                          <td>
                            <div className="receive-row">
                              <label>
                                Received
                                <input
                                  type="number"
                                  min="0"
                                  step="0.001"
                                  value={entry.receivedQty}
                                  onChange={(event) =>
                                    onReceiveChange(
                                      item.productId,
                                      'receivedQty',
                                      event.target.value
                                    )
                                  }
                                />
                              </label>
                              <label>
                                Discrepancy
                                <input
                                  type="number"
                                  min="0"
                                  step="0.001"
                                  value={entry.discrepancyQty}
                                  onChange={(event) =>
                                    onReceiveChange(
                                      item.productId,
                                      'discrepancyQty',
                                      event.target.value
                                    )
                                  }
                                />
                              </label>
                              <label>
                                Reason for discrepancy
                                <input
                                  maxLength={500}
                                  value={entry.reason}
                                  onChange={(event) =>
                                    onReceiveChange(item.productId, 'reason', event.target.value)
                                  }
                                />
                              </label>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <p className="muted">
                Created {formatDateTime(transfer.createdAt)}
                {transfer.requestedAt && ` · Requested ${formatDateTime(transfer.requestedAt)}`}
                {transfer.approvedAt && ` · Approved ${formatDateTime(transfer.approvedAt)}`}
                {transfer.rejectedAt && ` · Rejected ${formatDateTime(transfer.rejectedAt)}`}
                {transfer.dispatchedAt && ` · Dispatched ${formatDateTime(transfer.dispatchedAt)}`}
                {transfer.receivedAt && ` · Received ${formatDateTime(transfer.receivedAt)}`}
                {transfer.cancelledAt && ` · Cancelled ${formatDateTime(transfer.cancelledAt)}`}
              </p>
              {transfer.rejectionReason && (
                <p className="muted">Rejection reason: {transfer.rejectionReason}</p>
              )}
              {isReceivable && canExecute && (
                <p className="muted">
                  Discrepancies reduce the in-transit balance and add an audit event. Damaged goods
                  that physically arrive must be scrapped with a separate adjustment at the
                  destination store.
                </p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
