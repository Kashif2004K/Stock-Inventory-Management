import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';

export function OverviewPage() {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });

  const checkHealth = useCallback(async (signal) => {
    setState((prev) => ({ ...prev, status: 'loading', error: null }));
    try {
      const response = await apiRequest('/health', { signal });
      setState({ status: 'ready', data: response.data, error: null });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setState({
        status: 'error',
        data: null,
        error: err.message || 'Unable to reach API health endpoint.'
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal);
    return () => controller.abort();
  }, [checkHealth]);

  const dbConnected = Boolean(state.data?.db?.connected);
  const replicaSetReady = Boolean(state.data?.db?.replicaSet);

  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      <section className="card" aria-labelledby="system-status-heading">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            flexWrap: 'wrap'
          }}
        >
          <div>
            <h2 id="system-status-heading" style={{ margin: 0, fontSize: '1rem' }}>
              Platform Foundation Status
            </h2>
            <p className="muted" style={{ margin: '0.25rem 0 0', fontSize: '0.9rem' }}>
              Live API and MongoDB replica-set transaction readiness.
            </p>
          </div>
          <button
            type="button"
            className="btn"
            disabled={state.status === 'loading'}
            onClick={() => checkHealth()}
          >
            {state.status === 'loading' ? 'Checking...' : 'Refresh status'}
          </button>
        </div>

        <div style={{ marginTop: '1rem' }}>
          {state.status === 'loading' && <p className="muted">Checking API health...</p>}

          {state.status === 'error' && (
            <div role="alert">
              <span className="badge badge-danger">Unavailable</span>
              <p style={{ margin: '0.5rem 0 0' }}>{state.error}</p>
            </div>
          )}

          {state.status === 'ready' && (
            <div className="card-grid">
              <div className="card">
                <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                  API Service
                </p>
                <p style={{ margin: '0.4rem 0 0' }}>
                  <span className="badge badge-success">Online</span>
                </p>
              </div>
              <div className="card">
                <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                  Database Connection
                </p>
                <p style={{ margin: '0.4rem 0 0' }}>
                  <span className={`badge ${dbConnected ? 'badge-success' : 'badge-danger'}`}>
                    {dbConnected ? 'Connected' : 'Disconnected'}
                  </span>
                </p>
              </div>
              <div className="card">
                <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                  Transactions (Replica Set)
                </p>
                <p style={{ margin: '0.4rem 0 0' }}>
                  <span className={`badge ${replicaSetReady ? 'badge-success' : 'badge-warning'}`}>
                    {replicaSetReady ? 'Enabled' : 'Not configured'}
                  </span>
                </p>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="kpi-empty-heading">
        <h2 id="kpi-empty-heading" style={{ margin: 0, fontSize: '1rem' }}>
          Operational Overview
        </h2>
        <p className="muted" style={{ margin: '0.5rem 0 0', fontSize: '0.9rem' }}>
          Inventory valuation (per-store Moving Weighted Average Cost), low-stock alerts, purchase
          orders awaiting receipt, pending approvals, and recent movements will appear here as M1–M5
          endpoints are connected.
        </p>
      </section>
    </div>
  );
}
