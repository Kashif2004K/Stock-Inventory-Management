import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatDateTime, formatMoney, formatMoneyInput, parseMoneyToMinor } from '../lib/format.js';

const CREATE_ROLES = ['owner', 'admin', 'manager', 'clerk'];
const APPROVE_ROLES = ['owner', 'admin', 'manager'];
const REASONS = ['damage', 'loss', 'found', 'correction', 'other'];
const STATUSES = ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled'];
const CANCELLABLE = ['draft', 'pending_approval', 'approved'];

const STATUS_CLASS = {
  draft: 'badge',
  pending_approval: 'badge badge-warning',
  approved: 'badge badge-warning',
  rejected: 'badge badge-danger',
  posted: 'badge badge-success',
  cancelled: 'badge badge-danger'
};

const SIGN_HINT = {
  damage: 'Damage lines must reduce stock (negative).',
  loss: 'Loss lines must reduce stock (negative).',
  found: 'Found lines must add stock (positive).',
  correction: 'Correction lines may be positive or negative.',
  other: 'Other lines may be positive or negative.'
};

function emptyLine() {
  return { key: crypto.randomUUID(), productId: '', quantityDelta: '-1', unitCost: '', note: '' };
}

export function AdjustmentsPage() {
  const { auth } = useAuth();
  const canCreate = CREATE_ROLES.includes(auth.membership.role);
  const canApprove = APPROVE_ROLES.includes(auth.membership.role);
  const currency = auth.business.currency;

  const [state, setState] = useState({
    status: 'loading',
    adjustments: [],
    stores: [],
    products: [],
    meta: { page: 1, totalPages: 1, total: 0 },
    error: ''
  });
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState('');
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  const [storeId, setStoreId] = useState('');
  const [reasonCode, setReasonCode] = useState('damage');
  const [lines, setLines] = useState([emptyLine()]);
  const [editing, setEditing] = useState(null);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      const [adjustmentsResponse, storesResponse, productsResponse] = await Promise.all([
        apiRequest(`/adjustments?${params.toString()}`),
        apiRequest('/stores'),
        apiRequest('/products?limit=100&isActive=true')
      ]);
      setState({
        status: 'ready',
        adjustments: adjustmentsResponse.data.adjustments,
        stores: storesResponse.data.stores,
        products: productsResponse.data.products,
        meta: adjustmentsResponse.meta,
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
    setStoreId('');
    setReasonCode('damage');
    setLines([emptyLine()]);
  }

  function startEdit(adjustment) {
    setEditing({ id: adjustment.id, adjustmentNumber: adjustment.adjustmentNumber });
    setStoreId(adjustment.storeId);
    setReasonCode(adjustment.reasonCode);
    setLines(
      adjustment.items.map((item) => ({
        key: crypto.randomUUID(),
        productId: item.productId,
        quantityDelta: String(item.quantityDelta),
        unitCost: item.unitCost === null ? '' : formatMoneyInput(item.unitCost),
        note: item.note || ''
      }))
    );
    setExpandedId('');
    setFormError('');
    setNotice('');
    document.getElementById('adjustment-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function updateLine(key, field, value) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, [field]: value } : line)));
  }

  async function handleSave(event) {
    event.preventDefault();
    setFormError('');
    setNotice('');

    if (!storeId) {
      setFormError('Choose a store.');
      return;
    }

    const items = [];
    for (const line of lines) {
      if (!line.productId) {
        setFormError('Choose a product on every line.');
        return;
      }
      const quantityDelta = Number(line.quantityDelta);
      if (!Number.isFinite(quantityDelta) || quantityDelta === 0) {
        setFormError('Every line needs a non-zero quantity change.');
        return;
      }
      const unitCost = line.unitCost ? parseMoneyToMinor(line.unitCost) : undefined;
      if (unitCost === null) {
        setFormError('Unit cost must be an amount like 12.50.');
        return;
      }
      items.push({
        productId: line.productId,
        quantityDelta,
        ...(unitCost === undefined ? {} : { unitCost }),
        note: line.note || ''
      });
    }

    const wrongSign = items.find((item) => {
      if (reasonCode === 'damage' || reasonCode === 'loss') return item.quantityDelta > 0;
      if (reasonCode === 'found') return item.quantityDelta < 0;
      return false;
    });
    if (wrongSign) {
      setFormError(SIGN_HINT[reasonCode]);
      return;
    }

    setPending(true);
    try {
      const body = { storeId, reasonCode, items };
      if (editing) {
        await apiRequest(`/adjustments/${editing.id}`, { method: 'PATCH', body });
        setNotice(`${editing.adjustmentNumber} updated.`);
      } else {
        const response = await apiRequest('/adjustments', { method: 'POST', body });
        setNotice(
          `Draft ${response.data.adjustment.adjustmentNumber} created. Submit it for approval when ready.`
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

  async function runAction(adjustment, path, options = {}) {
    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(path, options);
      setNotice(
        `${response.data.adjustment.adjustmentNumber} is now ${response.data.adjustment.status.replace('_', ' ')}.`
      );
      setExpandedId('');
      if (editing?.id === adjustment.id) resetForm();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  function handleReject(adjustment) {
    const reason = window.prompt(`Reason for rejecting ${adjustment.adjustmentNumber} (optional):`);
    if (reason === null) return;
    runAction(adjustment, `/adjustments/${adjustment.id}/reject`, {
      method: 'POST',
      body: { reason }
    });
  }

  function handlePost(adjustment) {
    if (
      !window.confirm(
        `Post ${adjustment.adjustmentNumber}? This writes immutable stock movements and cannot be undone.`
      )
    ) {
      return;
    }
    runAction(adjustment, `/adjustments/${adjustment.id}/post`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() }
    });
  }

  function handleCancel(adjustment) {
    if (!window.confirm(`Cancel ${adjustment.adjustmentNumber}? This cannot be undone.`)) return;
    runAction(adjustment, `/adjustments/${adjustment.id}/cancel`, { method: 'POST' });
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="adjustments-heading">
        <h2 id="adjustments-heading">Stock adjustments</h2>
        <p className="muted">
          Adjustments explain stock corrections. Sensitive reasons and high-value changes need
          manager approval, and posting writes immutable movements.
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

        {state.status === 'loading' && <p className="muted">Loading adjustments...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {state.status === 'ready' && state.adjustments.length === 0 && (
          <p className="muted">No adjustments yet.</p>
        )}

        {state.status === 'ready' && state.adjustments.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Adjustment</th>
                  <th scope="col">Store</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Status</th>
                  <th scope="col">Lines</th>
                  <th scope="col">Created</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.adjustments.map((adjustment) => (
                  <AdjustmentRows
                    key={adjustment.id}
                    adjustment={adjustment}
                    currency={currency}
                    canCreate={canCreate}
                    canApprove={canApprove}
                    pending={pending}
                    expanded={expandedId === adjustment.id}
                    onToggle={() =>
                      setExpandedId((prev) => (prev === adjustment.id ? '' : adjustment.id))
                    }
                    onEdit={() => startEdit(adjustment)}
                    onSubmit={() =>
                      runAction(adjustment, `/adjustments/${adjustment.id}/submit`, {
                        method: 'POST'
                      })
                    }
                    onApprove={() =>
                      runAction(adjustment, `/adjustments/${adjustment.id}/approve`, {
                        method: 'POST'
                      })
                    }
                    onReject={() => handleReject(adjustment)}
                    onPost={() => handlePost(adjustment)}
                    onCancel={() => handleCancel(adjustment)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Adjustment pages">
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
        <section className="card" aria-labelledby="adjustment-form-heading" id="adjustment-form">
          <h2 id="adjustment-form-heading">
            {editing ? `Edit draft ${editing.adjustmentNumber}` : 'New adjustment (draft)'}
          </h2>
          {state.stores.length === 0 || state.products.length === 0 ? (
            <p className="muted">
              Add at least one active store and product before creating an adjustment.
            </p>
          ) : (
            <form className="form-stack" onSubmit={handleSave}>
              <div className="form-grid">
                <label>
                  Store
                  <select
                    required
                    value={storeId}
                    onChange={(event) => setStoreId(event.target.value)}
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
                  Reason
                  <select
                    value={reasonCode}
                    onChange={(event) => setReasonCode(event.target.value)}
                  >
                    {REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                  <span className="muted">{SIGN_HINT[reasonCode]}</span>
                </label>
              </div>

              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Quantity change</th>
                      <th scope="col">Unit cost ({currency}, optional)</th>
                      <th scope="col">Note</th>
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
                            onChange={(event) => updateLine(line.key, 'productId', event.target.value)}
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
                            aria-label="Quantity change"
                            type="number"
                            step="0.001"
                            value={line.quantityDelta}
                            required
                            onChange={(event) =>
                              updateLine(line.key, 'quantityDelta', event.target.value)
                            }
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Unit cost"
                            inputMode="decimal"
                            placeholder="Defaults to cost"
                            value={line.unitCost}
                            onChange={(event) => updateLine(line.key, 'unitCost', event.target.value)}
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Line note"
                            maxLength={300}
                            value={line.note}
                            onChange={(event) => updateLine(line.key, 'note', event.target.value)}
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

function AdjustmentRows({
  adjustment,
  currency,
  canCreate,
  canApprove,
  pending,
  expanded,
  onToggle,
  onEdit,
  onSubmit,
  onApprove,
  onReject,
  onPost,
  onCancel
}) {
  const isDraft = adjustment.status === 'draft';
  const isPending = adjustment.status === 'pending_approval';
  const isApproved = adjustment.status === 'approved';
  const cancellable = canCreate && CANCELLABLE.includes(adjustment.status);

  return (
    <>
      <tr>
        <td className="mono">{adjustment.adjustmentNumber}</td>
        <td>{adjustment.storeName}</td>
        <td>{adjustment.reasonCode}</td>
        <td>
          <span className={STATUS_CLASS[adjustment.status] || 'badge'}>
            {adjustment.status.replace('_', ' ')}
          </span>
        </td>
        <td>{adjustment.items.length}</td>
        <td>{formatDateTime(adjustment.createdAt)}</td>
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
                <button type="button" className="btn" disabled={pending} onClick={onSubmit}>
                  Submit
                </button>
              </>
            )}
            {isPending && canApprove && (
              <>
                <button type="button" className="btn" disabled={pending} onClick={onApprove}>
                  Approve
                </button>
                <button type="button" className="btn" disabled={pending} onClick={onReject}>
                  Reject
                </button>
              </>
            )}
            {isApproved && canApprove && (
              <button type="button" className="btn" disabled={pending} onClick={onPost}>
                Post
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
                {adjustment.adjustmentNumber} — {adjustment.reasonCode} at {adjustment.storeName}
              </h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Change</th>
                    <th scope="col">Unit cost</th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {adjustment.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.productSku} — {item.productName}
                      </td>
                      <td>
                        {item.quantityDelta > 0 ? '+' : ''}
                        {item.quantityDelta} {item.unitOfMeasure}
                      </td>
                      <td>
                        {item.unitCost === null ? 'Current average' : formatMoney(item.unitCost, currency)}
                      </td>
                      <td>{item.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">
                Created {formatDateTime(adjustment.createdAt)}
                {adjustment.submittedAt && ` · Submitted ${formatDateTime(adjustment.submittedAt)}`}
                {adjustment.approvedAt && ` · Approved ${formatDateTime(adjustment.approvedAt)}`}
                {adjustment.rejectedAt && ` · Rejected ${formatDateTime(adjustment.rejectedAt)}`}
                {adjustment.postedAt && ` · Posted ${formatDateTime(adjustment.postedAt)}`}
                {adjustment.cancelledAt && ` · Cancelled ${formatDateTime(adjustment.cancelledAt)}`}
              </p>
              {adjustment.rejectionReason && (
                <p className="muted">Rejection reason: {adjustment.rejectionReason}</p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
