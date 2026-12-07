import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '../store/auth.store';

export const SESSION_EXPIRED_EVENT = 'crm_session_expired';
export const triggerSessionExpired = () => {
  if (!/^\/(login|forgot-password|reset-password)(\/|$)/.test(window.location.pathname)) {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }
};
const baseURL = (import.meta.env.VITE_API_URL || 'http://localhost:3001/api').replace(/\/$/, '');
const api = axios.create({ baseURL, headers: { 'Content-Type': 'application/json' } });
type SessionRequest = InternalAxiosRequestConfig & { _retry?: boolean; _sessionToken?: string | null };
api.interceptors.request.use(config => {
  const request = config as SessionRequest;
  const token = useAuthStore.getState().accessToken;
  request._sessionToken = token;
  if (token) request.headers.Authorization = `Bearer ${token}`;
  else request.headers.delete('Authorization');
  return request;
});

// All failed requests in one session await the same single-use token rotation.
let refreshing: { token: string; promise: Promise<string> } | null = null;
async function coordinatedRefresh(token: string, isSuperAdmin: boolean): Promise<string> {
  const userId = useAuthStore.getState().user?.id;
  const companySlug = useAuthStore.getState().user?.companySlug;
  const rotate = async () => {
    // Another tab may have rotated this single-use token while we waited.
    await useAuthStore.persist.rehydrate();
    const current = useAuthStore.getState();
    if (current.refreshToken !== token) {
      if (current.accessToken && current.refreshToken && current.user?.id === userId && current.user?.companySlug === companySlug && current.isSuperAdmin === isSuperAdmin) return current.accessToken;
      throw new Error('Session changed while waiting to refresh');
    }
    return refreshSession(token, isSuperAdmin);
  };
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('crm-session-refresh', rotate)
    : rotate();
}
async function refreshSession(refreshToken: string, isSuperAdmin: boolean): Promise<string> {
  try {
    const response = await axios.post(`${baseURL}${isSuperAdmin ? '/super-admin/auth/refresh' : '/auth/refresh'}`, { refreshToken });
    const { accessToken, refreshToken: nextRefresh } = response.data?.data || {};
    if (useAuthStore.getState().refreshToken !== refreshToken) throw new Error('Session changed while refreshing');
    if (typeof accessToken !== 'string' || typeof nextRefresh !== 'string') throw new Error('Invalid refresh response');
    useAuthStore.getState().setAuth({ accessToken, refreshToken: nextRefresh });
    return accessToken;
  } catch (error) {
    // Network/server errors are recoverable; only rejected credentials end a session.
    if (axios.isAxiosError(error) && [401, 403].includes(error.response?.status || 0)
      && useAuthStore.getState().refreshToken === refreshToken) {
      useAuthStore.getState().logout();
      triggerSessionExpired();
    }
    throw error;
  }
}
api.interceptors.response.use(response => response, async (error: AxiosError) => {
  const request = error.config as SessionRequest | undefined;
  const publicRequest = /\/auth\/(login|unified-login|refresh|forgot-password|reset-password|verify-otp)(\/|$)/.test(request?.url || '')
    || /\/finance\/(quotations|invoices)\/public\//.test(request?.url || '');
  if (!request || error.response?.status !== 401 || request._retry || publicRequest) throw error;
  const session = useAuthStore.getState();
  // Anonymous requests and late responses from a signed-out account must never
  // open an expiry dialog or invalidate a newly signed-in account.
  if (!session.accessToken || !request._sessionToken || request._sessionToken !== session.accessToken) throw error;
  request._retry = true;
  if (!session.refreshToken) {
    session.logout();
    triggerSessionExpired();
    throw error;
  }
  const token = session.refreshToken;
  if (!refreshing || refreshing.token !== token) {
    const entry = { token, promise: coordinatedRefresh(token, session.isSuperAdmin) };
    refreshing = entry;
    // Attach cleanup without creating an unhandled rejected finally promise.
    entry.promise.then(() => { if (refreshing === entry) refreshing = null; }, () => { if (refreshing === entry) refreshing = null; });
  }
  const accessToken = await refreshing.promise;
  if (useAuthStore.getState().accessToken !== accessToken) throw error;
  request.headers.Authorization = `Bearer ${accessToken}`;
  return api(request);
});
export default api;
