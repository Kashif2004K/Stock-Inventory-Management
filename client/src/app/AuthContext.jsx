import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../lib/apiClient.js';
import { AuthContext } from './authContext.js';

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading');
  const [auth, setAuth] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const response = await apiRequest('/auth/me');
      setAuth(response.data);
      setStatus('authenticated');
    } catch (requestError) {
      if (requestError.status === 401) {
        setAuth(null);
        setStatus('unauthenticated');
      } else {
        setError(requestError.message || 'Unable to verify your sign-in.');
        setStatus('error');
      }
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const completeAuth = useCallback(async (path, body) => {
    const response = await apiRequest(path, { method: 'POST', body });
    setAuth(response.data);
    setError(null);
    setStatus('authenticated');
    return response.data;
  }, []);

  const login = useCallback((body) => completeAuth('/auth/login', body), [completeAuth]);
  const register = useCallback((body) => completeAuth('/auth/register', body), [completeAuth]);
  const acceptInvitation = useCallback(
    (body) => completeAuth('/auth/invitations/accept', body),
    [completeAuth]
  );

  const logout = useCallback(async () => {
    await apiRequest('/auth/logout', { method: 'POST' });
    setAuth(null);
    setStatus('unauthenticated');
  }, []);

  const value = useMemo(
    () => ({ status, auth, error, refresh, login, register, acceptInvitation, logout }),
    [status, auth, error, refresh, login, register, acceptInvitation, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
