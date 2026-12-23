import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, setCsrfToken, SESSION_EXPIRED_EVENT } from './api';
import type { UserDTO } from './types';

interface AuthContextValue {
  user: UserDTO | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    api.get<{ user: UserDTO; csrfToken?: string | null }>('/api/auth/me')
      .then((d) => { setUser(d.user); setCsrfToken(d.csrfToken); })
      .catch(() => { setUser(null); setCsrfToken(null); })
      .finally(() => setLoading(false));
  }, []);

  /* Session-expiry handling: api.ts dispatches SESSION_EXPIRED_EVENT when a
   * non-auth request 401s (session died mid-use). Sign the user out and
   * redirect to /login ONCE per expiry episode — parallel page fetches can
   * all 401 together, and stacked navigations would pollute history. A
   * subsequent login re-arms the guard so the next expiry redirects again. */
  const expiryRedirected = useRef(false);
  useEffect(() => {
    const onSessionExpired = () => {
      setUser(null);
      if (expiryRedirected.current) return;
      expiryRedirected.current = true;
      navigate('/login');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [navigate]);

  useEffect(() => { if (user) expiryRedirected.current = false; }, [user]);

  const login = useCallback(async (email: string, password: string) => {
    const d = await api.post<{ user: UserDTO; csrfToken?: string }>('/api/auth/login', { email, password });
    setUser(d.user);
    setCsrfToken(d.csrfToken);
  }, []);

  const logout = useCallback(async () => {
    try { await api.post('/api/auth/logout'); } finally {
      setUser(null);
      setCsrfToken(null);
      navigate('/login');
    }
  }, [navigate]);

  const refreshUser = useCallback(async () => {
    try {
      const d = await api.get<{ user: UserDTO; csrfToken?: string | null }>('/api/auth/me');
      setUser(d.user);
      setCsrfToken(d.csrfToken);
    } catch { setUser(null); setCsrfToken(null); }
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, logout, refreshUser }),
    [user, loading, login, logout, refreshUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
