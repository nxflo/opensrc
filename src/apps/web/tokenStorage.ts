const LEGACY_WORKSPACE_TOKEN_KEY = 'nxflo_ws_token'
const LEGACY_WORKSPACE_REFRESH_TOKEN_KEY = 'nxflo_ws_refresh_token'
const ADMIN_TOKEN_KEY = 'nxflo_admin_token'

function getSessionStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function getLocalStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function migrateToken(key: string): string | null {
  const session = getSessionStorage()
  if (!session) return null

  const existing = session.getItem(key)
  if (existing) return existing

  const local = getLocalStorage()
  if (!local) return null

  const legacy = local.getItem(key)
  if (!legacy) return null

  session.setItem(key, legacy)
  local.removeItem(key)
  return legacy
}

function getToken(key: string): string | null {
  const session = getSessionStorage()
  if (!session) return null
  return session.getItem(key) ?? migrateToken(key)
}

function setToken(key: string, token: string): void {
  const session = getSessionStorage()
  if (!session) return
  session.setItem(key, token)
  getLocalStorage()?.removeItem(key)
}

function clearToken(key: string): void {
  getSessionStorage()?.removeItem(key)
  getLocalStorage()?.removeItem(key)
}

export function getWorkspaceToken(): string | null {
  // Phase-2 hardening: workspace auth no longer reads JS-accessible storage.
  return null
}

export function clearWorkspaceToken(): void {
  clearToken(LEGACY_WORKSPACE_TOKEN_KEY)
  clearToken(LEGACY_WORKSPACE_REFRESH_TOKEN_KEY)
}

export function getAdminToken(): string | null {
  return getToken(ADMIN_TOKEN_KEY)
}

export function setAdminToken(token: string): void {
  setToken(ADMIN_TOKEN_KEY, token)
}

export function clearAdminToken(): void {
  clearToken(ADMIN_TOKEN_KEY)
}
