export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.requiresLogin = Boolean(data.requiresLogin);
    error.requiresXbloomLogin = Boolean(data.requiresXbloomLogin);
    error.errors = data.errors ?? [];
    throw error;
  }
  return data;
}
