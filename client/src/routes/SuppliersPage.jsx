import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';

const MANAGE_ROLES = ['owner', 'admin', 'manager'];

export function SuppliersPage() {
  const { auth } = useAuth();
  const canManage = MANAGE_ROLES.includes(auth.membership.role);
  const [state, setState] = useState({ status: 'loading', suppliers: [], error: '' });
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const response = await apiRequest('/suppliers?limit=100');
      setState({ status: 'ready', suppliers: response.data.suppliers, error: '' });
    } catch (error) {
      setState({ status: 'error', suppliers: [], error: error.message });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    setFormError('');
    setPending(true);
    try {
      await apiRequest('/suppliers', {
        method: 'POST',
        body: {
          name: formData.get('name'),
          contactName: formData.get('contactName') || '',
          phone: formData.get('phone') || '',
          email: formData.get('email') || '',
          address: formData.get('address') || '',
          notes: formData.get('notes') || ''
        }
      });
      form.reset();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function toggleActive(supplier) {
    setFormError('');
    try {
      await apiRequest(`/suppliers/${supplier.id}`, {
        method: 'PATCH',
        body: { isActive: !supplier.isActive }
      });
      await load();
    } catch (error) {
      setFormError(error.message);
    }
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="suppliers-heading">
        <h2 id="suppliers-heading">Suppliers</h2>
        <p className="muted">Deactivated suppliers stay visible for historical purchase orders.</p>

        {state.status === 'loading' && <p className="muted">Loading suppliers...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>Try again</button>
          </div>
        )}
        {state.status === 'ready' && state.suppliers.length === 0 && (
          <p className="muted">No suppliers yet.</p>
        )}
        {state.status === 'ready' && state.suppliers.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Contact</th>
                  <th scope="col">Phone</th>
                  <th scope="col">Email</th>
                  <th scope="col">Status</th>
                  {canManage && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {state.suppliers.map((supplier) => (
                  <tr key={supplier.id}>
                    <td>{supplier.name}</td>
                    <td>{supplier.contactName || '—'}</td>
                    <td>{supplier.phone || '—'}</td>
                    <td>{supplier.email || '—'}</td>
                    <td>
                      <span className={`badge ${supplier.isActive ? 'badge-success' : 'badge-warning'}`}>
                        {supplier.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td>
                        <button type="button" className="btn" onClick={() => toggleActive(supplier)}>
                          {supplier.isActive ? 'Deactivate' : 'Reactivate'}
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
        <section className="card" aria-labelledby="new-supplier-heading">
          <h2 id="new-supplier-heading">New supplier</h2>
          <form className="form-stack" onSubmit={handleCreate}>
            <div className="form-grid">
              <label>Name<input name="name" required maxLength={150} /></label>
              <label>Contact name<input name="contactName" maxLength={120} /></label>
              <label>Phone<input name="phone" maxLength={40} /></label>
              <label>Email<input name="email" type="email" maxLength={254} /></label>
            </div>
            <label>Address<textarea name="address" rows={2} maxLength={500} /></label>
            <label>Notes<textarea name="notes" rows={2} maxLength={1000} /></label>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? 'Creating...' : 'Create supplier'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
