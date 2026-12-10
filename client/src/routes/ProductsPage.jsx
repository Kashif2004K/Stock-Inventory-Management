import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';
import { formatMoney, parseMoneyToMinor } from '../lib/format.js';

const UNITS = ['piece', 'box', 'pack', 'kg', 'litre', 'meter'];
const MANAGE_ROLES = ['owner', 'admin', 'manager'];

export function ProductsPage() {
  const { auth } = useAuth();
  const canManage = MANAGE_ROLES.includes(auth.membership.role);
  const currency = auth.business.currency;

  const [state, setState] = useState({
    status: 'loading',
    products: [],
    categories: [],
    meta: { page: 1, totalPages: 1, total: 0 },
    error: ''
  });
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (search) params.set('search', search);
      const [productsResponse, categoriesResponse] = await Promise.all([
        apiRequest(`/products?${params.toString()}`),
        apiRequest('/categories')
      ]);
      setState({
        status: 'ready',
        products: productsResponse.data.products,
        categories: categoriesResponse.data.categories,
        meta: productsResponse.meta,
        error: ''
      });
    } catch (error) {
      setState({ status: 'error', products: [], categories: [], meta: {}, error: error.message });
    }
  }, [page, search]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const baseCost = parseMoneyToMinor(formData.get('baseCost'));
    const sellingPrice = parseMoneyToMinor(formData.get('sellingPrice'));
    const reorderLevel = Number(formData.get('reorderLevel') || 0);

    setFormError('');
    setNotice('');
    if (baseCost === null || sellingPrice === null) {
      setFormError('Cost and price must be amounts like 12.50.');
      return;
    }
    if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
      setFormError('Reorder level must be a non-negative number.');
      return;
    }

    setPending(true);
    try {
      const response = await apiRequest('/products', {
        method: 'POST',
        body: {
          name: formData.get('name'),
          sku: formData.get('sku'),
          barcode: formData.get('barcode') || '',
          categoryId: formData.get('categoryId') || null,
          unitOfMeasure: formData.get('unitOfMeasure'),
          baseCost,
          sellingPrice,
          reorderLevel
        }
      });
      setNotice(`Created ${response.data.product.sku}. Add opening stock from the Inventory page.`);
      form.reset();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function handleCreateCategory(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = new FormData(form).get('categoryName');
    setFormError('');
    setPending(true);
    try {
      await apiRequest('/categories', { method: 'POST', body: { name } });
      form.reset();
      await load();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setPending(false);
    }
  }

  async function toggleActive(product) {
    setFormError('');
    try {
      await apiRequest(`/products/${product.id}`, {
        method: 'PATCH',
        body: { isActive: !product.isActive }
      });
      await load();
    } catch (error) {
      setFormError(error.message);
    }
  }

  return (
    <div className="page-stack">
      <section className="card" aria-labelledby="products-heading">
        <h2 id="products-heading">Products</h2>
        <p className="muted">
          SKUs are normalized to uppercase and stay reserved even after deactivation. Costs and
          prices are stored in {currency} minor units.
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
            Search by name, SKU, or barcode
            <input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} maxLength={100} />
          </label>
          <button type="submit" className="btn">Search</button>
        </form>

        {state.status === 'loading' && <p className="muted">Loading products...</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="form-error">{state.error}</p>
            <button type="button" className="btn" onClick={load}>Try again</button>
          </div>
        )}
        {state.status === 'ready' && state.products.length === 0 && (
          <p className="muted">No products yet.</p>
        )}
        {state.status === 'ready' && state.products.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">Name</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Base cost</th>
                  <th scope="col">Price</th>
                  <th scope="col">Reorder</th>
                  <th scope="col">Status</th>
                  {canManage && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {state.products.map((product) => (
                  <tr key={product.id}>
                    <td className="mono">{product.sku}</td>
                    <td>{product.name}</td>
                    <td>{product.unitOfMeasure}</td>
                    <td>{formatMoney(product.baseCost, currency)}</td>
                    <td>{formatMoney(product.sellingPrice, currency)}</td>
                    <td>{product.reorderLevel}</td>
                    <td>
                      <span className={`badge ${product.isActive ? 'badge-success' : 'badge-warning'}`}>
                        {product.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td>
                        <button type="button" className="btn" onClick={() => toggleActive(product)}>
                          {product.isActive ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state.status === 'ready' && state.meta.totalPages > 1 && (
          <nav className="pagination" aria-label="Product pages">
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

      {canManage && (
        <section className="card" aria-labelledby="new-product-heading">
          <h2 id="new-product-heading">New product</h2>
          <form className="form-stack" onSubmit={handleCreate}>
            <div className="form-grid">
              <label>Name<input name="name" required maxLength={150} /></label>
              <label>SKU<input name="sku" required maxLength={60} /></label>
              <label>Barcode (optional)<input name="barcode" maxLength={64} /></label>
              <label>
                Category
                <select name="categoryId" defaultValue="">
                  <option value="">Uncategorized</option>
                  {state.categories.map((category) => (
                    <option key={category.id} value={category.id}>{category.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Unit of measure
                <select name="unitOfMeasure" defaultValue="piece">
                  {UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </label>
              <label>Base cost ({currency})<input name="baseCost" inputMode="decimal" defaultValue="0.00" required /></label>
              <label>Selling price ({currency})<input name="sellingPrice" inputMode="decimal" defaultValue="0.00" required /></label>
              <label>Reorder level<input name="reorderLevel" type="number" min="0" step="0.001" defaultValue="0" required /></label>
            </div>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            {notice && <p role="status">{notice}</p>}
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? 'Creating...' : 'Create product'}
            </button>
          </form>

          <form className="toolbar" onSubmit={handleCreateCategory}>
            <label>New category name<input name="categoryName" required maxLength={80} /></label>
            <button type="submit" className="btn" disabled={pending}>Add category</button>
          </form>
        </section>
      )}
    </div>
  );
}
