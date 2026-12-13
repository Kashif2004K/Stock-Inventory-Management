import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatDateTime, formatMoney } from '../lib/format.js';

const REPORTS = [
  { key: 'stock-summary', label: 'Stock summary', paginated: true, search: true },
  { key: 'low-stock', label: 'Low stock', paginated: true, search: true },
  { key: 'stock-valuation', label: 'Valuation', financial: true },
  { key: 'stock-movement', label: 'Movements', financial: true, paginated: true, dated: true },
  { key: 'purchase-summary', label: 'Purchasing', financial: true, dated: true },
  { key: 'adjustment-summary', label: 'Adjustments', financial: true, dated: true },
  { key: 'transfer-performance', label: 'Transfers', financial: true, paginated: true, dated: true },
  { key: 'audit-logs', label: 'Audit log', financial: true, audit: true, paginated: true, dated: true }
];

const MOVEMENT_TYPES = [
  'opening',
  'purchase_receipt',
  'transfer_out',
  'transfer_in',
  'adjustment_in',
  'adjustment_out',
  'count_variance'
];

function toIsoStart(value) {
  return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : '';
}

function toIsoEnd(value) {
  return value ? new Date(`${value}T23:59:59.999Z`).toISOString() : '';
}

export function ReportsPage() {
  const { auth } = useAuth();
  const currency = auth.business.currency;
  const canFinancial = ['owner', 'admin', 'manager', 'viewer'].includes(auth.membership.role);
  const availableReports = REPORTS.filter((report) => !report.financial || canFinancial);

  const [activeKey, setActiveKey] = useState(availableReports[0].key);
  const active = availableReports.find((report) => report.key === activeKey) || availableReports[0];

  const [stores, setStores] = useState([]);
  const [filters, setFilters] = useState({
    storeId: '',
    from: '',
    to: '',
    search: '',
    movementType: '',
    action: '',
    groupBy: 'store'
  });
  const [page, setPage] = useState(1);
  const [state, setState] = useState({
    status: 'loading',
    data: null,
    meta: null,
    error: ''
  });

  useEffect(() => {
    apiRequest('/stores')
      .then((response) => setStores(response.data.stores))
      .catch(() => setStores([]));
  }, []);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams();
      if (active.paginated) {
        params.set('page', String(page));
        params.set('limit', '20');
      }
      if (filters.storeId) params.set('storeId', filters.storeId);
      if (active.dated) {
        if (filters.from) params.set('from', toIsoStart(filters.from));
        if (filters.to) params.set('to', toIsoEnd(filters.to));
      }
      if (active.search && filters.search) params.set('search', filters.search);
      if (active.key === 'stock-movement' && filters.movementType) {
        params.set('movementType', filters.movementType);
      }
      if (active.key === 'audit-logs' && filters.action) params.set('action', filters.action);
      if (active.key === 'stock-valuation') params.set('groupBy', filters.groupBy);

      const path = active.audit ? '/audit-logs' : `/reports/${active.key}`;
      const response = await apiRequest(`${path}?${params.toString()}`);
      setState({ status: 'ready', data: response.data, meta: response.meta, error: '' });
    } catch (error) {
      setState({ status: 'error', data: null, meta: null, error: error.message });
    }
  }, [active, filters, page]);

  useEffect(() => {
    load();
  }, [load]);

  function switchReport(key) {
    setActiveKey(key);
    setPage(1);
  }

  function updateFilter(field, value) {
    setPage(1);
    setFilters((prev) => ({ ...prev, [field]: value }));
  }

  const rows = useMemo(() => {
    if (!state.data) return [];
    if (active.audit) return state.data.entries || [];
    return state.data.rows || [];
  }, [active.audit, state.data]);

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="reports-heading">
        <h2 id="reports-heading">Reports</h2>
        <p className="muted">
          Read-only views scoped to your assigned stores. Valuation uses per-store moving weighted
          average cost. Date ranges default to the last 90 days and are capped at one year.
        </p>

        <div className="tab-list" role="tablist" aria-label="Reports">
          {availableReports.map((report) => (
            <button
              key={report.key}
              id={`report-tab-${report.key}`}
              type="button"
              role="tab"
              aria-selected={report.key === active.key}
              aria-controls="report-panel"
              className={`btn ${report.key === active.key ? 'btn-primary' : ''}`}
              onClick={() => switchReport(report.key)}
            >
              {report.label}
            </button>
          ))}
        </div>

        <div
          id="report-panel"
          role="tabpanel"
          aria-labelledby={`report-tab-${active.key}`}
          className="tab-panel"
        >
          <div className="filter-grid">
            <label>
              Store
              <select
                value={filters.storeId}
                onChange={(event) => updateFilter('storeId', event.target.value)}
              >
                <option value="">All assigned stores</option>
                {stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name} ({store.code})
                  </option>
                ))}
              </select>
            </label>

            {active.dated && (
              <>
                <label>
                  From
                  <input
                    type="date"
                    value={filters.from}
                    onChange={(event) => updateFilter('from', event.target.value)}
                  />
                </label>
                <label>
                  To
                  <input
                    type="date"
                    value={filters.to}
                    onChange={(event) => updateFilter('to', event.target.value)}
                  />
                </label>
              </>
            )}

            {active.search && (
              <label>
                Search SKU
                <input
                  type="search"
                  maxLength={100}
                  value={filters.search}
                  onChange={(event) => updateFilter('search', event.target.value)}
                />
              </label>
            )}

            {active.key === 'stock-movement' && (
              <label>
                Movement type
                <select
                  value={filters.movementType}
                  onChange={(event) => updateFilter('movementType', event.target.value)}
                >
                  <option value="">All types</option>
                  {MOVEMENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type.replaceAll('_', ' ')}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {active.key === 'stock-valuation' && (
              <label>
                Group by
                <select
                  value={filters.groupBy}
                  onChange={(event) => updateFilter('groupBy', event.target.value)}
                >
                  <option value="store">Store</option>
                  <option value="product">Product</option>
                </select>
              </label>
            )}

            {active.key === 'audit-logs' && (
              <label>
                Action
                <input
                  type="search"
                  maxLength={80}
                  placeholder="e.g. adjustment.posted"
                  value={filters.action}
                  onChange={(event) => updateFilter('action', event.target.value)}
                />
              </label>
            )}
          </div>

          {state.status === 'loading' && <p className="muted">Loading {active.label}...</p>}
          {state.status === 'error' && (
            <div role="alert">
              <p className="form-error">{state.error}</p>
              <button type="button" className="btn" onClick={load}>
                Try again
              </button>
            </div>
          )}
          {state.status === 'ready' && rows.length === 0 && (
            <p className="muted">No rows match this report and filter.</p>
          )}

          {state.status === 'ready' && rows.length > 0 && (
            <ReportTable report={active.key} data={state.data} currency={currency} />
          )}

          {state.status === 'ready' && active.paginated && state.meta?.totalPages > 1 && (
            <nav className="pagination" aria-label={`${active.label} pages`}>
              <button
                type="button"
                className="btn"
                disabled={page <= 1}
                onClick={() => setPage((prev) => prev - 1)}
              >
                Previous
              </button>
              <span className="muted">
                Page {state.meta.page} of {state.meta.totalPages} · {state.meta.total} rows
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
        </div>
      </section>
    </div>
  );
}

function BarChart({ title, rows }) {
  const max = Math.max(0, ...rows.map((row) => row.value));
  if (max <= 0) return null;

  return (
    <figure className="bar-chart">
      <figcaption>{title}</figcaption>
      <ul>
        {rows.map((row) => (
          <li key={row.key}>
            <span className="bar-chart-label">{row.label}</span>
            <span className="bar-chart-track" aria-hidden="true">
              <span
                className="bar-chart-fill"
                style={{ width: `${Math.max(2, Math.round((row.value / max) * 100))}%` }}
              />
            </span>
            <span className="bar-chart-value">{row.display}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function ReportTable({ report, data, currency }) {
  if (report === 'stock-summary' || report === 'low-stock') {
    const showCost = data.rows.some((row) => row.averageCost !== undefined);
    return (
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Store</th>
              <th scope="col">On hand</th>
              <th scope="col">Reserved</th>
              <th scope="col">Available</th>
              <th scope="col">Reorder level</th>
              {showCost && <th scope="col">Avg cost</th>}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={`${row.storeId}:${row.productId}`}>
                <td>
                  {row.productSku} — {row.productName}{' '}
                  {row.productIsActive === false && (
                    <span className="badge badge-warning">Inactive</span>
                  )}
                </td>
                <td>{row.storeName}</td>
                <td>{row.quantityOnHand}</td>
                <td>{row.quantityReserved}</td>
                <td>
                  {row.availableQty} {row.unitOfMeasure}
                </td>
                <td>
                  {row.reorderLevel} {row.unitOfMeasure}
                </td>
                {showCost && <td>{formatMoney(row.averageCost, currency)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (report === 'stock-valuation') {
    const label = data.groupBy === 'product' ? 'Product' : 'Store';
    return (
      <>
        <p className="muted">
          Costing method: {data.costingMethod.replaceAll('_', ' ')} · Total inventory value{' '}
          <strong>{formatMoney(data.totals.costValue, currency)}</strong> for{' '}
          {data.totals.quantityOnHand} units on hand.
        </p>
        <BarChart
          title="Inventory value by cost"
          rows={data.rows.slice(0, 10).map((row) => ({
            key: row.id,
            label:
              data.groupBy === 'product'
                ? `${row.productSku} — ${row.productName}`
                : row.storeName,
            value: row.costValue,
            display: formatMoney(row.costValue, currency)
          }))}
        />
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{label}</th>
                <th scope="col">On hand</th>
                <th scope="col">Reserved</th>
                <th scope="col">Available</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    {data.groupBy === 'product'
                      ? `${row.productSku} — ${row.productName}`
                      : `${row.storeName} (${row.storeCode})`}
                  </td>
                  <td>{row.quantityOnHand}</td>
                  <td>{row.quantityReserved}</td>
                  <td>{row.availableQty}</td>
                  <td>{formatMoney(row.costValue, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  if (report === 'stock-movement') {
    return (
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Product</th>
              <th scope="col">Store</th>
              <th scope="col">Type</th>
              <th scope="col">Change</th>
              <th scope="col">Unit cost</th>
              <th scope="col">Balance</th>
              <th scope="col">By</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.id}>
                <td>{formatDateTime(row.occurredAt)}</td>
                <td>
                  {row.productSku} — {row.productName}
                </td>
                <td>{row.storeName}</td>
                <td>{row.movementType.replaceAll('_', ' ')}</td>
                <td>
                  {row.quantityDelta > 0 ? '+' : ''}
                  {row.quantityDelta} {row.unitOfMeasure}
                </td>
                <td>{formatMoney(row.unitCost, currency)}</td>
                <td>{row.balanceAfter}</td>
                <td>{row.actorName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (report === 'purchase-summary') {
    return (
      <>
        <p className="muted">
          {data.totals.orders} orders · ordered {formatMoney(data.totals.orderedValue, currency)} ·
          received {formatMoney(data.totals.receivedValue, currency)} ·{' '}
          {data.totals.outstandingOrders} outstanding
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Supplier</th>
                <th scope="col">Orders</th>
                <th scope="col">Ordered</th>
                <th scope="col">Received</th>
                <th scope="col">Outstanding orders</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.supplierId}>
                  <td>{row.supplierName}</td>
                  <td>{row.orderCount}</td>
                  <td>{formatMoney(row.orderedValue, currency)}</td>
                  <td>{formatMoney(row.receivedValue, currency)}</td>
                  <td>{row.outstandingOrders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  if (report === 'adjustment-summary') {
    return (
      <>
        <p className="muted">
          {data.totals.adjustments} adjustments · quantity impact {data.totals.quantityImpact} ·
          value impact {formatMoney(data.totals.valueImpact, currency)}
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Reason</th>
                <th scope="col">Adjustments</th>
                <th scope="col">Posted</th>
                <th scope="col">Pending approval</th>
                <th scope="col">Quantity impact</th>
                <th scope="col">Value impact</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.reasonCode}>
                  <td>{row.reasonCode}</td>
                  <td>{row.adjustmentCount}</td>
                  <td>{row.postedCount}</td>
                  <td>{row.pendingCount}</td>
                  <td>{row.quantityImpact}</td>
                  <td>{formatMoney(row.valueImpact, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  if (report === 'transfer-performance') {
    return (
      <>
        <p className="muted">
          Requested {data.summary.requestedQty} · dispatched {data.summary.dispatchedQty} ·
          received {data.summary.receivedQty} · discrepancy {data.summary.discrepancyQty} · in
          transit {data.summary.inTransitQty}
        </p>
        <BarChart
          title="Transfer quantities"
          rows={[
            { key: 'requested', label: 'Requested', value: data.summary.requestedQty },
            { key: 'dispatched', label: 'Dispatched', value: data.summary.dispatchedQty },
            { key: 'received', label: 'Received', value: data.summary.receivedQty },
            { key: 'discrepancy', label: 'Discrepancy', value: data.summary.discrepancyQty },
            { key: 'inTransit', label: 'In transit', value: data.summary.inTransitQty }
          ].map((row) => ({ ...row, display: String(row.value) }))}
        />
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Transfer</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Status</th>
                <th scope="col">Requested</th>
                <th scope="col">Dispatched</th>
                <th scope="col">Received</th>
                <th scope="col">Discrepancy</th>
                <th scope="col">In transit</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.transferId}>
                  <td className="mono">{row.transferNumber}</td>
                  <td>{row.fromStoreName}</td>
                  <td>{row.toStoreName}</td>
                  <td>{row.status.replaceAll('_', ' ')}</td>
                  <td>{row.requestedQty}</td>
                  <td>{row.dispatchedQty}</td>
                  <td>{row.receivedQty}</td>
                  <td>{row.discrepancyQty}</td>
                  <td>{row.inTransitQty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Action</th>
            <th scope="col">Summary</th>
            <th scope="col">Store</th>
            <th scope="col">By</th>
          </tr>
        </thead>
        <tbody>
          {data.entries.map((entry) => (
            <tr key={entry.id}>
              <td>{formatDateTime(entry.createdAt)}</td>
              <td className="mono">{entry.action}</td>
              <td>{entry.summary || '—'}</td>
              <td>{entry.storeName || 'Business'}</td>
              <td>{entry.actorName}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
