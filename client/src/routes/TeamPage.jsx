import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { useAuth } from '../app/useAuth.js';

function roleOptions(role) {
  return role === 'manager'
    ? ['clerk', 'viewer']
    : ['owner', 'admin'].includes(role)
      ? ['admin', 'manager', 'clerk', 'viewer']
      : [];
}

export function TeamPage() {
  const { auth } = useAuth();
  const [data, setData] = useState({ users: [], invitations: [], stores: [] });
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [issuedToken, setIssuedToken] = useState('');
  const availableRoles = roleOptions(auth.membership.role);

  const loadTeam = useCallback(async () => {
    setStatus('loading');
    setError('');
    try {
      const [usersResponse, storesResponse] = await Promise.all([
        apiRequest('/users'),
        apiRequest('/stores')
      ]);
      setData({
        users: usersResponse.data.users,
        invitations: usersResponse.data.invitations,
        stores: storesResponse.data.stores
      });
      setStatus('ready');
    } catch (requestError) {
      setError(requestError.message);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  async function handleInvite(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setError('');
    setIssuedToken('');
    setPending(true);
    const formData = new FormData(form);
    const role = formData.get('role');
    const storeIds = role === 'admin'
      ? []
      : Array.from(formData.getAll('storeIds'));

    try {
      const response = await apiRequest('/users/invitations', {
        method: 'POST',
        body: { email: formData.get('email'), role, storeIds }
      });
      setIssuedToken(response.data.token);
      form.reset();
      await loadTeam();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="team-page">
      <section className="card" aria-labelledby="team-heading">
        <h2 id="team-heading">Team and access</h2>
        <p className="muted">
          Memberships and store assignments control access. The API enforces these permissions on
          every request.
        </p>
        {availableRoles.length > 0 && (
          <form className="form-stack invite-form" onSubmit={handleInvite}>
            <h3>Invite a team member</h3>
            <label>
              Email
              <input name="email" type="email" required maxLength={254} />
            </label>
            <label>
              Role
              <select name="role" defaultValue={availableRoles[0]}>
                {availableRoles.map((role) => <option key={role} value={role}>{role}</option>)}
              </select>
            </label>
            <fieldset>
              <legend>Store access (required except for administrators)</legend>
              {data.stores.length === 0 ? (
                <p className="muted">No active stores are available to assign yet.</p>
              ) : (
                data.stores.map((store) => (
                  <label className="checkbox-label" key={store.id}>
                    <input type="checkbox" name="storeIds" value={store.id} />
                    {store.name} ({store.code})
                  </label>
                ))
              )}
            </fieldset>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="btn btn-primary" disabled={pending || status === 'loading'}>
              {pending ? 'Creating invitation...' : 'Create invitation'}
            </button>
          </form>
        )}
        {issuedToken && (
          <div className="invitation-token" role="status">
            <p><strong>Share this invitation token with the invitee.</strong> It expires in 24 hours and is shown only once.</p>
            <code>{issuedToken}</code>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="members-heading">
        <h2 id="members-heading">Members</h2>
        {status === 'loading' && <p className="muted">Loading team...</p>}
        {status === 'error' && (
          <div role="alert">
            <p className="form-error">{error}</p>
            <button type="button" className="btn" onClick={loadTeam}>Try again</button>
          </div>
        )}
        {status === 'ready' && data.users.length === 0 && (
          <p className="muted">No members found.</p>
        )}
        {status === 'ready' && data.users.length > 0 && (
          <ul className="member-list">
            {data.users.map((member) => (
              <li key={member.id}>
                <div>
                  <strong>{member.name}</strong>
                  <span>{member.email}</span>
                </div>
                <span className="badge badge-success">{member.role}</span>
                <span className={`badge ${member.status === 'active' ? 'badge-success' : 'badge-warning'}`}>
                  {member.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" aria-labelledby="invitations-heading">
        <h2 id="invitations-heading">Pending invitations</h2>
        {status === 'ready' && data.invitations.length === 0 && (
          <p className="muted">No pending invitations.</p>
        )}
        {status === 'ready' && data.invitations.length > 0 && (
          <ul className="member-list">
            {data.invitations.map((invitation) => (
              <li key={invitation.id}>
                <div>
                  <strong>{invitation.email}</strong>
                  <span>Expires {new Date(invitation.expiresAt).toLocaleString()}</span>
                </div>
                <span className="badge badge-warning">{invitation.role}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
