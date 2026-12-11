import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './AuthContext.jsx';
import { PublicOnly, RequireAuth } from './AuthRoutes.jsx';
import { AppLayout } from './AppLayout.jsx';
import { NAV_ITEMS } from './navigation.js';
import { AcceptInvitationPage, LoginPage, RegisterPage } from '../routes/AuthPages.jsx';
import { OverviewPage } from '../routes/OverviewPage.jsx';
import { SectionPage } from '../routes/SectionPage.jsx';
import { TeamPage } from '../routes/TeamPage.jsx';
import { ProductsPage } from '../routes/ProductsPage.jsx';
import { SuppliersPage } from '../routes/SuppliersPage.jsx';
import { InventoryPage } from '../routes/InventoryPage.jsx';
import { PurchaseOrdersPage } from '../routes/PurchaseOrdersPage.jsx';
import { AdjustmentsPage } from '../routes/AdjustmentsPage.jsx';
import { StockCountsPage } from '../routes/StockCountsPage.jsx';
import { TransfersPage } from '../routes/TransfersPage.jsx';
import { ReportsPage } from '../routes/ReportsPage.jsx';
import { SettingsPage } from '../routes/SettingsPage.jsx';

const IMPLEMENTED_PATHS = new Set([
  '/products',
  '/suppliers',
  '/inventory',
  '/purchase-orders',
  '/adjustments',
  '/stock-counts',
  '/transfers',
  '/reports',
  '/settings'
]);

export function App() {
  const sectionRoutes = NAV_ITEMS.filter(
    (item) => item.path !== '/' && item.path !== '/team' && !IMPLEMENTED_PATHS.has(item.path)
  );

  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<PublicOnly />}>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
          </Route>
          <Route element={<RequireAuth />}>
            <Route element={<AppLayout />}>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/team" element={<TeamPage />} />
              <Route path="/products" element={<ProductsPage />} />
              <Route path="/suppliers" element={<SuppliersPage />} />
              <Route path="/inventory" element={<InventoryPage />} />
              <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
              <Route path="/adjustments" element={<AdjustmentsPage />} />
              <Route path="/stock-counts" element={<StockCountsPage />} />
              <Route path="/transfers" element={<TransfersPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              {sectionRoutes.map((item) => (
                <Route
                  key={item.path}
                  path={item.path}
                  element={<SectionPage title={item.label} milestone={item.milestone} />}
                />
              ))}
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
