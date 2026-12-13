import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { NAV_ITEMS } from './navigation.js';
import { useAuth } from './useAuth.js';

export function AppLayout() {
  const [navOpen, setNavOpen] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const location = useLocation();
  const currentItem = NAV_ITEMS.find((item) => item.path === location.pathname);
  const { auth, logout } = useAuth();
  const visibleNavItems = NAV_ITEMS.filter(
    (item) =>
      item.path !== '/team' ||
      ['owner', 'admin', 'manager'].includes(auth.membership.role)
  );

  async function handleLogout() {
    setLogoutError('');
    try {
      await logout();
    } catch (error) {
      setLogoutError(error.message);
    }
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <aside
        id="primary-navigation"
        className={`sidebar ${navOpen ? 'is-open' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="brand">
          <p className="brand-title">Stock Intelligence</p>
          <p className="brand-subtitle">Multi-Store Operations</p>
        </div>

        <nav>
          <ul className="nav-list">
            {visibleNavItems.map((item) => (
              <li key={item.path}>
                <NavLink
                  to={item.path}
                  end={item.path === '/'}
                  className="nav-link"
                  onClick={() => setNavOpen(false)}
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <h1 className="topbar-title">{currentItem ? currentItem.label : 'Overview'}</h1>
          <div className="topbar-actions">
            <span className="topbar-user">
              {auth.user.name} · {auth.membership.role}
            </span>
            <button type="button" className="btn" onClick={handleLogout}>Sign out</button>
            <button
              type="button"
              className="mobile-nav-toggle"
              aria-expanded={navOpen}
              aria-controls="primary-navigation"
              onClick={() => setNavOpen((prev) => !prev)}
            >
              {navOpen ? 'Close menu' : 'Menu'}
            </button>
          </div>
        </header>

        <main id="main-content" className="content">
          {logoutError && <p className="form-error" role="alert">{logoutError}</p>}
          <Outlet />
        </main>
      </div>
    </div>
  );
}
