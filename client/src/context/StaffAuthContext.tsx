import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import {
  apiClient,
  clearCachedCsrfToken,
  getApiErrorMessage,
} from '../lib/api';

export type StaffRole = 'admin' | 'mediator';

export interface StaffUser {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
}

interface StaffAuthContextValue {
  user: StaffUser | null;
  loading: boolean;
  sessionError: string | null;
  login: (email: string, password: string) => Promise<StaffUser>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const StaffAuthContext = createContext<StaffAuthContextValue | null>(null);

export function StaffAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<StaffUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    setSessionError(null);
    try {
      const res = await apiClient.get<{ ok: boolean; user: StaffUser }>('/auth/staff/me', {
        validateStatus: (status) => status === 200 || status === 401,
      });
      if (res.status === 200 && res.data.user) {
        setUser(res.data.user);
      } else {
        setUser(null);
      }
    } catch (err) {
      setUser(null);
      setSessionError(getApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(async (email: string, password: string): Promise<StaffUser> => {
    const res = await apiClient.post<{ ok: boolean; user: StaffUser }>(
      '/auth/staff/login',
      { email, password }
    );
    setUser(res.data.user);
    setSessionError(null);
    return res.data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/staff/logout', {});
    } finally {
      clearCachedCsrfToken();
      setUser(null);
    }
  }, []);

  const value = useMemo<StaffAuthContextValue>(
    () => ({
      user,
      loading,
      sessionError,
      login,
      logout,
      refreshSession,
    }),
    [user, loading, sessionError, login, logout, refreshSession]
  );

  return (
    <StaffAuthContext.Provider value={value}>{children}</StaffAuthContext.Provider>
  );
}

export function useStaffAuth(): StaffAuthContextValue {
  const ctx = useContext(StaffAuthContext);
  if (!ctx) {
    throw new Error('useStaffAuth must be used inside StaffAuthProvider.');
  }
  return ctx;
}

export function RequireStaffAuth({
  allowedRoles,
  children,
}: {
  allowedRoles: StaffRole[];
  children: ReactNode;
}) {
  const { user, loading, sessionError, refreshSession, logout } = useStaffAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF6EE] px-4">
        <div className="w-full max-w-sm rounded-xl border border-[#E5D8C0] bg-white p-6 text-center shadow-xs">
          <p className="font-display text-xl font-bold text-[#1F1A17]">
            Verifying Staff Session
          </p>
          <p className="mt-2 text-xs text-[#75685D]">
            Checking secure HTTP-only authorization...
          </p>
        </div>
      </div>
    );
  }

  if (sessionError && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF6EE] px-4">
        <div className="w-full max-w-md rounded-xl border border-[#B4431F]/40 bg-white p-6 shadow-xs">
          <h1 className="font-display text-2xl font-bold text-[#1F1A17]">
            Session Verification Failed
          </h1>
          <p className="mt-2 text-sm text-[#4A4039]">{sessionError}</p>
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              onClick={() => void refreshSession()}
              className="rounded-md bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
            >
              Retry
            </button>
            <Link
              to="/admin/login"
              className="rounded-md border border-[#E5D8C0] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
            >
              Go to Login
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/admin/login" state={{ from: location.pathname }} replace />;
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF6EE] px-4">
        <div className="w-full max-w-md rounded-xl border border-[#B4431F]/40 bg-white p-6 shadow-xs">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#B4431F]">
            403 · Forbidden
          </p>
          <h1 className="mt-2 font-display text-2xl font-bold text-[#1F1A17]">
            Administrator Access Required
          </h1>
          <p className="mt-2 text-sm text-[#4A4039]">
            Signed in as <span className="font-semibold">{user.role}</span>. Only seeded
            administrators can access this console section.
          </p>
          <div className="mt-5 flex gap-3">
            <Link
              to="/mediator/codes"
              className="rounded-md bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
            >
              Open Mediator Workspace
            </Link>
            <button
              type="button"
              onClick={() => void logout()}
              className="rounded-md border border-[#E5D8C0] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
