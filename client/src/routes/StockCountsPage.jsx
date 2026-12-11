import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatDateTime } from '../lib/format.js';

const CREATE_ROLES = ['owner', 'admin', 'manager', 'clerk'];
const APPROVE_ROLES = ['owner', 'admin', 'manager'];
const STATUSES = ['draft', 'counting', 'submitted', 'approved', 'posted', 'cancelled'];
const CANCELLABLE = ['draft', 'counting', 'submitted', 'approved'];

const STATUS_CLASS = {
  draft: 'badge',
  counting: 'badge badge-warning',
  submitted: 'badge badge-warning',
  approved: 'badge badge-warning',
  posted: 'badge badge-success',
  cancelled: 'badge badge-danger'
};

function emptyLine() {
  return { key: crypto.randomUUID(), productId: '' };
}

function inputKey(countId, productId) {
  return `${countId}:${productId}`;
}

export function StockCountsPage() {
  const { auth } = useAuth();
  const canCreate = CREATE_ROLES.includes(auth.membership.role);
  const canApprove = APPROVE_ROLES.includes(auth.membership.role);

  const [state, setState] = useState({
    status: 'loading',
    counts: [],
    stores: [],
    products: [],
    meta: { page: 1, totalPages: 1, total: 0 },
    error: ''
  });
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState('');
  const [countInputs, setCountInputs] = useState({});
  const [reconciliationNotes, setReconciliationNotes] = useState({});
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  const [storeId, setStoreId] = useState('');
  const [lines, setLines] = useState([emptyLine()]);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      const [countsResponse, storesResponse, productsResponse] = await Promise.all([
        apiRequest(`/stock-counts?${params.toString()}`),
        apiRequest('/stores'),
        apiRequest('/products?limit=100&isActive=true')
      ]);
      setState({
        status: 'ready',
        counts: countsResponse.data.stockCounts,
        stores: storesResponse.data.stores,
        products: productsResponse.data.products,
        meta: countsResponse.meta,
        error: ''
      });
    } catch (error) {
      setState((prev) => ({ ...prev, status: 'error', error: error.message }));
    }
  }, [page, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  function openCount(count) {
    const nextExpanded = expandedId === count.id ? '' : count.id;
    setExpandedId(nextExpanded);
    if (nextExpanded && count.status === 'counting') {
      setCountInputs((prev) => {
        const next = { ...prev };
        for (const item of count.items) {
          const key = inputKey(count.id, item.productId);
          if (next[key] === undefined) {
            next[key] = item.countedQty === null ? '' : String(item.countedQty);
          }
        }
        return next;
      });
    }
    setFormError('');
    setNotice('');
  }

  async function handleCreate(event) {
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
      items.push({ productId: line.productId });
    }

    setPending(true);
    try {
      const response = await apiRequest('/stock-counts', {
        method: 'POST',
        body: { storeId, items }
      });
      setNotice(
        `Draft ${response.data.stockCount.countNumber} created. Start it to snapshot system quantities.`
      );
      setStoreId('');
      setLines([emptyLine()]);
      setPage(1);
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function runAction(count, path, options = {}, successMessage) {
    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(path, options);
      const updated = response.data.stockCount;
      setNotice(
        successMessage ||
          `${updated.countNumber} is now ${updated.status.replace('_', ' ')}.`
      );
      if (updated.status !== 'counting') setExpandedId('');
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function handleSaveCounts(count) {
    const items = [];
    for (const item of count.items) {
      const raw = countInputs[inputKey(count.id, item.productId)];
      if (raw === undefined || raw === '') continue;
      const countedQty = Number(raw);
      if (!Number.isFinite(countedQty) || countedQty < 0) {
        setFormError(`Enter a non-negative counted quantity for ${item.productSku}.`);
        return;
      }
      items.push({ productId: item.productId, countedQty });
    }
    if (items.length === 0) {
      setFormError('Enter at least one counted quantity before saving.');
      return;
    }

    setFormError('');
    setNotice('');
    setPending(true);
    try {
      await apiRequest(`/stock-counts/${count.id}/items`, {
        method: 'PATCH',
        body: { items }
      });
      setNotice(`Counted quantities saved for ${count.countNumber}.`);
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  function handleReject(count) {
    const reason = window.prompt(`Reason for returning ${count.countNumber} to counting (optional):`);
    if (reason === null) return;
    runAction(count, `/stock-counts/${count.id}/reject`, {
      method: 'POST',
      body: { reason }
    });
  }

  function handlePost(count) {
    if (
      !window.confirm(
        `Post ${count.countNumber}? This applies the counted variance to stock and writes immutable movements.`
      )
    ) {
      return;
    }
    runAction(count, `/stock-counts/${count.id}/post`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() }
    });
  }

  function handleCancel(count) {
    if (!window.confirm(`Cancel ${count.countNumber}? This cannot be undone.`)) return;
    runAction(count, `/stock-counts/${count.id}/cancel`, { method: 'POST' });
  }

  function approve(count) {
    const note = reconciliationNotes[count.id] || '';
    if (count.interveningMovementsDetected && !note.trim()) {
      setFormError(
        'Stock moved after this count started. Add a reconciliation note before approving.'
      );
      return;
    }
    runAction(count, `/stock-counts/${count.id}/approve`, {
      method: 'POST',
      body: { reconciliationNote: note }
    });
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="counts-heading">
        <h2 id="counts-heading">Stock counts</h2>
        <p className="muted">
          Counts snapshot system quantities at start, never overwrite live balances while counting,
          and post the reconciled variance as immutable movements.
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

        {state.status === 'loading' && <p className="muted">Loading stock counts...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {state.status === 'ready' && state.counts.length === 0 && (
          <p className="muted">No stock counts yet.</p>
        )}

        {state.status === 'ready' && state.counts.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Count</th>
                  <th scope="col">Store</th>
                  <th scope="col">Status</th>
                  <th scope="col">Lines</th>
                  <th scope="col">Started</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.counts.map((count) => (
                  <CountRows
                    key={count.id}
                    count={count}
                    canCreate={canCreate}
                    canApprove={canApprove}
                    pending={pending}
                    expanded={expandedId === count.id}
                    countInputs={countInputs}
                    setCountInputs={setCountInputs}
                    reconciliationNote={reconciliationNotes[count.id] || ''}
                    setReconciliationNote={(value) =>
                      setReconciliationNotes((prev) => ({ ...prev, [count.id]: value }))
                    }
                    onToggle={() => openCount(count)}
                    onStart={() =>
                      runAction(count, `/stock-counts/${count.id}/start`, { method: 'POST' })
                    }
                    onSaveCounts={() => handleSaveCounts(count)}
                    onSubmit={() =>
                      runAction(count, `/stock-counts/${count.id}/submit`, { method: 'POST' })
                    }
                    onApprove={() => approve(count)}
                    onReject={() => handleReject(count)}
                    onPost={() => handlePost(count)}
                    onCancel={() => handleCancel(count)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Stock count pages">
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
        <section className="card" aria-labelledby="count-form-heading">
          <h2 id="count-form-heading">New stock count (draft)</h2>
          {state.stores.length === 0 || state.products.length === 0 ? (
            <p className="muted">
              Add at least one active store and product before creating a stock count.
            </p>
          ) : (
            <form className="form-stack" onSubmit={handleCreate}>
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
              </div>

              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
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
                              setLines((prev) =>
                                prev.map((entry) =>
                                  entry.key === line.key
                                    ? { ...entry, productId: event.target.value }
                                    : entry
                                )
                              )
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
                  {pending ? 'Creating...' : 'Create draft'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

function CountRows({
  count,
  canCreate,
  canApprove,
  pending,
  expanded,
  countInputs,
  setCountInputs,
  reconciliationNote,
  setReconciliationNote,
  onToggle,
  onStart,
  onSaveCounts,
  onSubmit,
  onApprove,
  onReject,
  onPost,
  onCancel
}) {
  const isDraft = count.status === 'draft';
  const isCounting = count.status === 'counting';
  const isSubmitted = count.status === 'submitted';
  const isApproved = count.status === 'approved';
  const cancellable = canCreate && CANCELLABLE.includes(count.status);

  return (
    <>
      <tr>
        <td className="mono">{count.countNumber}</td>
        <td>{count.storeName}</td>
        <td>
          <span className={STATUS_CLASS[count.status] || 'badge'}>
            {count.status.replace('_', ' ')}
          </span>
        </td>
        <td>{count.items.length}</td>
        <td>{formatDateTime(count.startedAt)}</td>
        <td>
          <div className="row-actions">
            <button type="button" className="btn" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? 'Close' : 'Details'}
            </button>
            {isDraft && canCreate && (
              <button type="button" className="btn" disabled={pending} onClick={onStart}>
                Start
              </button>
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
          <td colSpan={6}>
            <div className="order-detail">
              <h3>
                {count.countNumber} at {count.storeName}
              </h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">System at start</th>
                    <th scope="col">Counted</th>
                    <th scope="col">Variance</th>
                    <th scope="col">Moved since start</th>
                    {isCounting && <th scope="col">Count now</th>}
                  </tr>
                </thead>
                <tbody>
                  {count.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.productSku} — {item.productName}
                      </td>
                      <td>
                        {item.systemQtyAtStart === null
                          ? '—'
                          : `${item.systemQtyAtStart} ${item.unitOfMeasure}`}
                      </td>
                      <td>
                        {item.countedQty === null ? '—' : `${item.countedQty} ${item.unitOfMeasure}`}
                      </td>
                      <td>
                        {item.variance === null
                          ? '—'
                          : `${item.variance > 0 ? '+' : ''}${item.variance} ${item.unitOfMeasure}`}
                      </td>
                      <td>
                        {item.interveningMovementQty > 0 ? '+' : ''}
                        {item.interveningMovementQty} {item.unitOfMeasure}
                      </td>
                      {isCounting && (
                        <td>
                          <input
                            aria-label={`Counted quantity for ${item.productSku}`}
                            type="number"
                            min="0"
                            step={item.unitOfMeasure === 'piece' ? '1' : '0.001'}
                            value={countInputs[inputKey(count.id, item.productId)] ?? ''}
                            onChange={(event) =>
                              setCountInputs((prev) => ({
                                ...prev,
                                [inputKey(count.id, item.productId)]: event.target.value
                              }))
                            }
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>

              <p className="muted">
                Created {formatDateTime(count.createdAt)}
                {count.startedAt && ` · Started ${formatDateTime(count.startedAt)}`}
                {count.submittedAt && ` · Submitted ${formatDateTime(count.submittedAt)}`}
                {count.approvedAt && ` · Approved ${formatDateTime(count.approvedAt)}`}
                {count.rejectedAt && ` · Rejected ${formatDateTime(count.rejectedAt)}`}
                {count.postedAt && ` · Posted ${formatDateTime(count.postedAt)}`}
                {count.cancelledAt && ` · Cancelled ${formatDateTime(count.cancelledAt)}`}
              </p>
              {count.rejectionReason && (
                <p className="muted">Rejection reason: {count.rejectionReason}</p>
              )}
              {count.reconciliationNote && (
                <p className="muted">Reconciliation: {count.reconciliationNote}</p>
              )}

              {isCounting && canCreate && (
                <div className="row-actions">
                  <button type="button" className="btn" disabled={pending} onClick={onSaveCounts}>
                    Save counts
                  </button>
                  <button type="button" className="btn btn-primary" disabled={pending} onClick={onSubmit}>
                    Submit for approval
                  </button>
                </div>
              )}

              {isSubmitted && canApprove && (
                <>
                  {count.interveningMovementsDetected && (
                    <label>
                      Reconciliation note (required: stock moved after the count started)
                      <textarea
                        rows={2}
                        maxLength={1000}
                        value={reconciliationNote}
                        onChange={(event) => setReconciliationNote(event.target.value)}
                      />
                    </label>
                  )}
                  <div className="row-actions">
                    <button type="button" className="btn btn-primary" disabled={pending} onClick={onApprove}>
                      Approve
                    </button>
                    <button type="button" className="btn" disabled={pending} onClick={onReject}>
                      Return to counting
                    </button>
                  </div>
                </>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
