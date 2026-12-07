import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './AppLayout.jsx';
import { NAV_ITEMS } from './navigation.js';
import { OverviewPage } from '../routes/OverviewPage.jsx';
import { SectionPage } from '../routes/SectionPage.jsx';

export function App() {
  const sectionRoutes = NAV_ITEMS.filter((item) => item.path !== '/');

  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={<OverviewPage />} />
          {sectionRoutes.map((item) => (
            <Route
              key={item.path}
              path={item.path}
              element={<SectionPage title={item.label} milestone={item.milestone} />}
            />
          ))}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
