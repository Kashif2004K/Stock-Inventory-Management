import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatDateTime, formatMoney } from '../lib/format.js';

export function OverviewPage() {
  const { auth } = useAuth();
  const currency = auth.business.currency;
  const [state, setState] = useState({ status: 'loading', data: null, error: '' });

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const response = await apiRequest('/dashboard');
      setState({ status: 'ready', data: response.data, error: '' });
    } catch (error) {
      setState({ status: 'error', data: null, error: error.message });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (state.status === 'loading') {
    return (
      <section className="card">
        <h2>Overview</h2>
        <p className="muted">Loading dashboard...</p>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section className="card" role="alert">
        <h2>Overview</h2>
        <p className="form-error">{state.error}</p>
        <button type="button" className="btn" onClick={load}>
          Try again
        </button>
      </section>
    );
  }

  const { summary, lowStock, recentMovements } = state.data;

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="kpi-heading">
        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 id="kpi-heading">Operational overview</h2>
            <p className="muted">
              Live figures for your assigned stores. Valuation uses per-store moving weighted
              average cost.
            </p>
          </div>
          <button type="button" className="btn" onClick={load}>
            Refresh
          </button>
        </div>

        <div className="card-grid">
          <article className="card">
            <p className="muted kpi-label">Active SKUs</p>
            <p className="kpi-value">{summary.activeSkus}</p>
          </article>
          <article className="card">
            <p className="muted kpi-label">Low-stock items</p>
            <p className="kpi-value">
              {summary.lowStockCount}{' '}
              {summary.lowStockCount > 0 && <span className="badge badge-warning">Action</span>}
            </p>
            <p className="muted kpi-note">Available quantity at or below reorder level.</p>
          </article>
          <article className="card">
            <p className="muted kpi-label">Inventory valuation</p>
            <p className="kpi-value">
              {summary.valuationVisible
                ? formatMoney(summary.inventoryValuationMinor, currency)
                : 'Restricted'}
            </p>
            <p className="muted kpi-note">Method: moving weighted average cost.</p>
          </article>
          <article className="card">
            <p className="muted kpi-label">POs awaiting receipt</p>
            <p className="kpi-value">{summary.purchaseOrdersAwaitingReceipt}</p>
            <p className="muted kpi-note">Submitted or partially received.</p>
          </article>
          <article className="card">
            <p className="muted kpi-label">Pending approvals</p>
            <p className="kpi-value">{summary.pendingApprovals.total}</p>
            <p className="muted kpi-note">
              {summary.pendingApprovals.adjustments} adjustments ·{' '}
              {summary.pendingApprovals.stockCounts} counts ·{' '}
              {summary.pendingApprovals.transfers} transfers
            </p>
          </article>
        </div>
      </section>

      <section className="card" aria-labelledby="low-stock-heading">
        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <h2 id="low-stock-heading">Low stock</h2>
          <Link className="btn" to="/reports">
            Open reports
          </Link>
        </div>
        {lowStock.length === 0 ? (
          <p className="muted">No products are at or below their reorder level.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col">Store</th>
                  <th scope="col">Available</th>
                  <th scope="col">Reorder level</th>
                </tr>
              </thead>
              <tbody>
                {lowStock.map((row) => (
                  <tr key={`${row.storeId}:${row.productId}`}>
                    <td>
                      {row.productSku} — {row.productName}
                    </td>
                    <td>{row.storeName}</td>
                    <td>
                      {row.availableQty} {row.unitOfMeasure}
                    </td>
                    <td>
                      {row.reorderLevel} {row.unitOfMeasure}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="recent-heading">
        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <h2 id="recent-heading">Recent movements</h2>
          <Link className="btn" to="/inventory">
            View ledger
          </Link>
        </div>
        {recentMovements.length === 0 ? (
          <p className="muted">No stock movements recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Product</th>
                  <th scope="col">Store</th>
                  <th scope="col">Type</th>
                  <th scope="col">Change</th>
                  <th scope="col">Balance</th>
                  <th scope="col">By</th>
                </tr>
              </thead>
              <tbody>
                {recentMovements.map((movement) => (
                  <tr key={movement.id}>
                    <td>{formatDateTime(movement.occurredAt)}</td>
                    <td>
                      {movement.productSku} — {movement.productName}
                    </td>
                    <td>{movement.storeName}</td>
                    <td>{movement.movementType.replaceAll('_', ' ')}</td>
                    <td>
                      {movement.quantityDelta > 0 ? '+' : ''}
                      {movement.quantityDelta} {movement.unitOfMeasure}
                    </td>
                    <td>{movement.balanceAfter}</td>
                    <td>{movement.actorName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
