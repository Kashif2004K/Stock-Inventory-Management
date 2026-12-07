const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export class ApiClientError extends Error {
  constructor(message, { status = 500, code = 'API_ERROR', details = {} } = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Sends a JSON request against the API and unwraps the standard { success, data, meta } envelope.
 */
export async function apiRequest(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const url = path.startsWith('/') ? `${API_BASE_URL}${path}` : `${API_BASE_URL}/${path}`;

  const response = await fetch(url, {
    method,
    credentials: 'include',
    signal,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok || !payload?.success) {
    const errorInfo = payload?.error || {};
    throw new ApiClientError(
      errorInfo.message || `Request failed with status ${response.status}.`,
      {
        status: response.status,
        code: errorInfo.code || 'REQUEST_FAILED',
        details: errorInfo.details || {}
      }
    );
  }

  return payload;
}
