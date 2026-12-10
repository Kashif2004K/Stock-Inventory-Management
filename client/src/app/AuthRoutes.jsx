import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from './useAuth.js';

function AuthStateMessage({ message, onRetry }) {
  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-state-heading">
        <h1 id="auth-state-heading">Stock Intelligence</h1>
        <p role="alert">{message}</p>
        {onRetry && (
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Try again
          </button>
        )}
      </section>
    </main>
  );
}

export function RequireAuth() {
  const { status, error, refresh } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <AuthStateMessage message="Checking your sign-in..." />;
  if (status === 'error') return <AuthStateMessage message={error} onRetry={refresh} />;
  if (status === 'unauthenticated') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return <Outlet />;
}

export function PublicOnly() {
  const { status, error, refresh } = useAuth();

  if (status === 'loading') return <AuthStateMessage message="Checking your sign-in..." />;
  if (status === 'error') return <AuthStateMessage message={error} onRetry={refresh} />;
  if (status === 'authenticated') return <Navigate to="/" replace />;
  return <Outlet />;
}
