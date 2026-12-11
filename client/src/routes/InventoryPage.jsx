import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatMoney, formatDateTime, parseMoneyToMinor } from '../lib/format.js';

const POST_ROLES = ['owner', 'admin', 'manager'];
const REVERSIBLE_TYPES = ['opening', 'adjustment_in', 'adjustment_out'];

export function InventoryPage() {
  const { auth } = useAuth();
  const canPost = POST_ROLES.includes(auth.membership.role);
  const canReverse = canPost;
  const currency = auth.business.currency;

  const [state, setState] = useState({
    status: 'loading',
    balances: [],
    movements: [],
    stores: [],
    products: [],
    storeFilter: '',
    meta: { page: 1, totalPages: 1 },
    error: ''
  });
  const [page, setPage] = useState(1);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (state.storeFilter) params.set('storeId', state.storeFilter);
      const movementParams = new URLSearchParams({ limit: '10' });
      if (state.storeFilter) movementParams.set('storeId', state.storeFilter);
      const [balancesResponse, storesResponse, productsResponse, movementsResponse] =
        await Promise.all([
          apiRequest(`/inventory/balances?${params.toString()}`),
          apiRequest('/stores'),
          apiRequest('/products?limit=100&isActive=true'),
          apiRequest(`/inventory/movements?${movementParams.toString()}`)
        ]);
      setState((prev) => ({
        ...prev,
        status: 'ready',
        balances: balancesResponse.data.balances,
        movements: movementsResponse.data.movements,
        stores: storesResponse.data.stores,
        products: productsResponse.data.products,
        meta: balancesResponse.meta,
        error: ''
      }));
    } catch (error) {
      setState((prev) => ({ ...prev, status: 'error', error: error.message }));
    }
  }, [page, state.storeFilter]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleOpeningBalance(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const quantity = Number(formData.get('quantity'));
    const costInput = formData.get('unitCost');
    const unitCostMinor = costInput ? parseMoneyToMinor(costInput) : undefined;

    setFormError('');
    setNotice('');

    if (!Number.isFinite(quantity) || quantity <= 0) {
      setFormError('Quantity must be greater than zero.');
      return;
    }
    if (unitCostMinor === null) {
      setFormError('Unit cost must be an amount like 12.50.');
      return;
    }

    setPending(true);
    try {
      const response = await apiRequest('/inventory/opening-balances', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: {
          storeId: formData.get('storeId'),
          items: [{
            productId: formData.get('productId'),
            quantity,
            ...(unitCostMinor === undefined ? {} : { unitCostMinor })
          }],
          note: formData.get('note') || ''
        }
      });
      setNotice(
        `Recorded ${response.data.movements.length} opening movement(s). Average cost is now shown in the table.`
      );
      form.reset();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function handleReverse(movement) {
    const label = `${movement.movementType} of ${movement.quantityDelta} ${movement.unitOfMeasure} for ${movement.sku}`;
    if (
      !window.confirm(
        `Reverse this movement?\n\n${label}\n\nA compensating movement is written; the original stays immutable.`
      )
    ) {
      return;
    }
    const note = window.prompt('Reason for reversing (optional):', '');
    if (note === null) return;

    setFormError('');
    setNotice('');
    setPending(true);
    try {
      const response = await apiRequest(`/inventory/movements/${movement.id}/reverse`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: { note }
      });
      setNotice(
        `Reversal posted: ${response.data.movement.movementType} of ${response.data.movement.quantityDelta} ${movement.unitOfMeasure}.`
      );
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="inventory-heading">
        <h2 id="inventory-heading">Inventory balances</h2>
        <p className="muted">
          Values use per-store Moving Weighted Average Cost, shown in {currency}. Every quantity is
          backed by an immutable movement.
        </p>

        <form className="toolbar" onSubmit={(event) => { event.preventDefault(); setPage(1); load(); }}>
          <label>
            Store
            <select
              value={state.storeFilter}
              onChange={(event) => {
                setPage(1);
                setState((prev) => ({ ...prev, storeFilter: event.target.value }));
              }}
            >
              <option value="">All stores</option>
              {state.stores.map((store) => (
                <option key={store.id} value={store.id}>{store.name} ({store.code})</option>
              ))}
            </select>
          </label>
        </form>

        {state.status === 'loading' && <p className="muted">Loading balances...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>Try again</button>
          </div>
        )}
        {state.status === 'ready' && state.balances.length === 0 && (
          <p className="muted">No stock balances yet. Record an opening balance below.</p>
        )}
        {state.status === 'ready' && state.balances.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Store</th>
                  <th scope="col">Product</th>
                  <th scope="col">SKU</th>
                  <th scope="col">On hand</th>
                  <th scope="col">Reserved</th>
                  <th scope="col">Available</th>
                  <th scope="col">Avg cost</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {state.balances.map((balance) => (
                  <tr key={balance.id}>
                    <td>{balance.storeName}</td>
                    <td>{balance.productName}</td>
                    <td className="mono">{balance.sku}</td>
                    <td>{balance.quantityOnHand} {balance.unitOfMeasure}</td>
                    <td>{balance.quantityReserved} {balance.unitOfMeasure}</td>
                    <td>{balance.availableQty} {balance.unitOfMeasure}</td>
                    <td>{formatMoney(balance.averageCost, currency)}</td>
                    <td>{formatMoney(Math.round(balance.quantityOnHand * balance.averageCost), currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Balance pages">
            <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage((prev) => prev - 1)}>
              Previous
            </button>
            <span className="muted">Page {state.meta.page} of {state.meta.totalPages}</span>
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

      {state.status === 'ready' && (
        <section className="card" aria-labelledby="movements-heading">
          <h2 id="movements-heading">Recent movements</h2>
          <p className="muted">
            The stock ledger is append-only. Corrections are new movements, never edits.
          </p>
          {formError && <p className="form-error" role="alert">{formError}</p>}
          {notice && <p role="status">{notice}</p>}
          {state.movements.length === 0 && <p className="muted">No movements recorded yet.</p>}
          {state.movements.length > 0 && (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Type</th>
                    <th scope="col">Store</th>
                    <th scope="col">Product</th>
                    <th scope="col">Change</th>
                    <th scope="col">Balance after</th>
                    <th scope="col">Unit cost</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {state.movements.map((movement) => (
                    <tr key={movement.id}>
                      <td>{formatDateTime(movement.occurredAt)}</td>
                      <td className="mono">{movement.movementType}</td>
                      <td>{movement.storeName}</td>
                      <td>
                        {movement.sku} — {movement.productName}
                      </td>
                      <td>
                        {movement.quantityDelta > 0 ? '+' : ''}
                        {movement.quantityDelta} {movement.unitOfMeasure}
                      </td>
                      <td>
                        {movement.balanceAfter} {movement.unitOfMeasure}
                      </td>
                      <td>{formatMoney(movement.unitCost, currency)}</td>
                      <td>
                        {canReverse &&
                        REVERSIBLE_TYPES.includes(movement.movementType) &&
                        !movement.isReversed ? (
                          <button
                            type="button"
                            className="btn"
                            disabled={pending}
                            onClick={() => handleReverse(movement)}
                          >
                            Reverse
                          </button>
                        ) : movement.isReversed ? (
                          <span className="muted">Reversed</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {canPost && (
        <section className="card" aria-labelledby="opening-heading">
          <h2 id="opening-heading">Record opening stock</h2>
          <p className="muted">
            Allowed once per store and product. It writes a single immutable <span className="mono">opening</span>{' '}
            movement and cannot be repeated.
          </p>
          <form className="form-stack" onSubmit={handleOpeningBalance}>
            <div className="form-grid">
              <label>
                Store
                <select name="storeId" required defaultValue="">
                  <option value="" disabled>Select a store</option>
                  {state.stores.map((store) => (
                    <option key={store.id} value={store.id}>{store.name} ({store.code})</option>
                  ))}
                </select>
              </label>
              <label>
                Product
                <select name="productId" required defaultValue="">
                  <option value="" disabled>Select a product</option>
                  {state.products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.sku} — {product.name} ({product.unitOfMeasure})
                    </option>
                  ))}
                </select>
              </label>
              <label>Quantity<input name="quantity" type="number" min="0.001" step="0.001" required /></label>
              <label>
                Unit cost ({currency}, optional)
                <input name="unitCost" inputMode="decimal" placeholder="Defaults to base cost" />
              </label>
            </div>
            <label>Note<textarea name="note" rows={2} maxLength={500} /></label>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            {notice && <p role="status">{notice}</p>}
            <button type="submit" className="btn btn-primary" disabled={pending || state.stores.length === 0}>
              {pending ? 'Recording...' : 'Record opening balance'}
            </button>
            {state.stores.length === 0 && (
              <p className="muted">Create a store under Settings before recording stock.</p>
            )}
          </form>
        </section>
      )}
    </div>
  );
}
