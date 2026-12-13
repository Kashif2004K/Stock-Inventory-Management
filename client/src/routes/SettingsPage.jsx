import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatMoney, parseMoneyToMinor } from '../lib/format.js';

const ADMIN_ROLES = ['owner', 'admin'];

export function SettingsPage() {
  const { auth, refresh } = useAuth();
  const canManage = ADMIN_ROLES.includes(auth.membership.role);

  const [state, setState] = useState({ status: 'loading', stores: [], business: null, error: '' });
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const [storesResponse, businessResponse] = await Promise.all([
        apiRequest('/stores?includeInactive=true'),
        apiRequest('/business')
      ]);
      setState({
        status: 'ready',
        stores: storesResponse.data.stores,
        business: businessResponse.data.business,
        error: ''
      });
    } catch (error) {
      setState((prev) => ({ ...prev, status: 'error', error: error.message }));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreateStore(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    setFormError('');
    setNotice('');
    setPending(true);
    try {
      await apiRequest('/stores', {
        method: 'POST',
        body: {
          name: formData.get('name'),
          code: formData.get('code'),
          address: formData.get('address') || '',
          phone: formData.get('phone') || ''
        }
      });
      form.reset();
      setNotice('Store created.');
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function toggleStore(store) {
    setFormError('');
    try {
      await apiRequest(`/stores/${store.id}`, {
        method: 'PATCH',
        body: { isActive: !store.isActive }
      });
      await load();
    } catch (error) {
      setFormError(error.message);
    }
  }

  async function handleBusinessSettings(event) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const threshold = parseMoneyToMinor(formData.get('approvalThreshold'));
    setFormError('');
    setNotice('');
    if (threshold === null) {
      setFormError('Approval threshold must be an amount like 50.00.');
      return;
    }
    setPending(true);
    try {
      await apiRequest('/business', {
        method: 'PATCH',
        body: {
          name: formData.get('name'),
          currency: formData.get('currency'),
          timezone: formData.get('timezone'),
          adjustmentApprovalThresholdMinor: threshold,
          allowPublicRegistration: formData.get('allowPublicRegistration') === 'on'
        }
      });
      setNotice('Business settings saved.');
      await refresh();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="business-heading">
        <h2 id="business-heading">Business</h2>
        {!canManage && (
          <p className="muted">
            {state.business?.name || auth.business.name} · {auth.business.currency} ·{' '}
            {auth.business.timezone}. Only owners and administrators can change these settings.
          </p>
        )}
        {canManage && state.status === 'ready' && state.business ? (
          <>
            <form className="form-stack" onSubmit={handleBusinessSettings}>
              <div className="form-grid">
                <label>Business name<input name="name" defaultValue={state.business.name} required maxLength={120} /></label>
                <label>Currency code<input name="currency" defaultValue={auth.business.currency} required minLength={3} maxLength={3} /></label>
                <label>Time zone<input name="timezone" defaultValue={state.business.timezone} required maxLength={100} /></label>
                <label>
                  Adjustment approval threshold ({auth.business.currency})
                  <input
                    name="approvalThreshold"
                    inputMode="decimal"
                    defaultValue={((state.business.settings.adjustmentApprovalThresholdMinor ?? 0) / 100).toFixed(2)}
                    required
                  />
                </label>
              </div>
              <label className="checkbox-label">
                <input
                  name="allowPublicRegistration"
                  type="checkbox"
                  defaultChecked={state.business.settings.allowPublicRegistration ?? true}
                />
                Allow public registration
              </label>
              {formError && <p className="form-error" role="alert">{formError}</p>}
              {notice && <p role="status">{notice}</p>}
              <button type="submit" className="btn btn-primary" disabled={pending}>
                {pending ? 'Saving...' : 'Save settings'}
              </button>
            </form>
            <p className="muted">
              Current approval threshold:{' '}
              {formatMoney(state.business.settings.adjustmentApprovalThresholdMinor ?? 0, auth.business.currency)}.
            </p>
          </>
        ) : canManage && (
          <p className="muted">Loading business settings...</p>
        )}
      </section>

      <section className="card" aria-labelledby="stores-heading">
        <h2 id="stores-heading">Stores</h2>
        <p className="muted">Deactivated stores cannot be used for new stock documents.</p>

        {state.status === 'loading' && <p className="muted">Loading stores...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>Try again</button>
          </div>
        )}
        {state.status === 'ready' && state.stores.length === 0 && (
          <p className="muted">No stores yet.</p>
        )}
        {state.status === 'ready' && state.stores.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Name</th>
                  <th scope="col">Address</th>
                  <th scope="col">Status</th>
                  {canManage && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {state.stores.map((store) => (
                  <tr key={store.id}>
                    <td className="mono">{store.code}</td>
                    <td>{store.name}</td>
                    <td>{store.address || '—'}</td>
                    <td>
                      <span className={`badge ${store.isActive ? 'badge-success' : 'badge-warning'}`}>
                        {store.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td>
                        <button type="button" className="btn" onClick={() => toggleStore(store)}>
                          {store.isActive ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canManage && (
        <section className="card" aria-labelledby="new-store-heading">
          <h2 id="new-store-heading">New store</h2>
          <form className="form-stack" onSubmit={handleCreateStore}>
            <div className="form-grid">
              <label>Name<input name="name" required maxLength={120} /></label>
              <label>Code<input name="code" required maxLength={32} /></label>
              <label>Phone<input name="phone" maxLength={40} /></label>
            </div>
            <label>Address<textarea name="address" rows={2} maxLength={500} /></label>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            {notice && <p role="status">{notice}</p>}
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? 'Creating...' : 'Create store'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
