import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../app/useAuth.js';

function AuthFrame({ title, children }) {
  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-heading">
        <p className="brand-subtitle">Stock Intelligence · Multi-Store Operations</p>
        <h1 id="auth-heading">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function RequestError({ error }) {
  return error ? <p className="form-error" role="alert">{error}</p> : null;
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    const formData = new FormData(event.currentTarget);
    try {
      await login({
        email: formData.get('email'),
        password: formData.get('password')
      });
      navigate('/', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame title="Sign in">
      <form className="form-stack" onSubmit={handleSubmit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <RequestError error={error} />
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <p className="auth-links">
        New business? <Link to="/register">Create a workspace</Link>
      </p>
      <p className="auth-links">
        Have an invitation? <Link to="/accept-invitation">Accept it</Link>
      </p>
    </AuthFrame>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    const formData = new FormData(event.currentTarget);
    try {
      await register({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
        businessName: formData.get('businessName'),
        businessSlug: formData.get('businessSlug') || undefined,
        currency: formData.get('currency'),
        timezone: formData.get('timezone')
      });
      navigate('/', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame title="Create a business workspace">
      <form className="form-stack" onSubmit={handleSubmit}>
        <label>
          Your name
          <input name="name" autoComplete="name" required maxLength={100} />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label>
          Password <span className="muted">(at least 12 characters)</span>
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
          />
        </label>
        <label>
          Business name
          <input name="businessName" required maxLength={120} />
        </label>
        <label>
          Workspace slug <span className="muted">(optional)</span>
          <input name="businessSlug" maxLength={80} />
        </label>
        <div className="form-row">
          <label>
            Currency code
            <input name="currency" defaultValue="USD" required minLength={3} maxLength={3} />
          </label>
          <label>
            Time zone
            <input name="timezone" defaultValue="UTC" required maxLength={100} />
          </label>
        </div>
        <RequestError error={error} />
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? 'Creating workspace...' : 'Create workspace'}
        </button>
      </form>
      <p className="auth-links">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthFrame>
  );
}

export function AcceptInvitationPage() {
  const { acceptInvitation } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    const formData = new FormData(event.currentTarget);
    try {
      await acceptInvitation({
        token: formData.get('token').trim(),
        name: formData.get('name'),
        password: formData.get('password')
      });
      navigate('/', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame title="Accept invitation">
      <p className="muted">Enter the invitation token supplied by your business administrator.</p>
      <form className="form-stack" onSubmit={handleSubmit}>
        <label>
          Invitation token
          <input name="token" autoComplete="off" required minLength={32} maxLength={128} />
        </label>
        <label>
          Your name
          <input name="name" autoComplete="name" required maxLength={100} />
        </label>
        <label>
          Create password <span className="muted">(at least 12 characters)</span>
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
          />
        </label>
        <RequestError error={error} />
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? 'Accepting invitation...' : 'Accept invitation'}
        </button>
      </form>
      <p className="auth-links"><Link to="/login">Back to sign in</Link></p>
    </AuthFrame>
  );
}
