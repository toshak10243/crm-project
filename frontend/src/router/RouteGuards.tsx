import type {ReactNode} from 'react';
import {Navigate,useLocation} from 'react-router-dom';
import {useAuthStore} from '../store/auth.store';
// Super Admin Route Guard
export const SuperAdminRoute = ({ children }: { children: ReactNode }) => {
  const { isSuperAdmin, accessToken } = useAuthStore();
  if (!accessToken || !isSuperAdmin) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
};

// Private Route Guard -- CRM users (Admin / Agent)
export const PrivateRoute = ({ children }: { children: ReactNode }) => {
  const { accessToken, isSuperAdmin, user } = useAuthStore();
  const {pathname} = useLocation();
  if (!accessToken) return <Navigate to="/login" replace />;
  if (isSuperAdmin) return <Navigate to="/super-admin/dashboard" replace />;
  if (user?.mustChangePassword && !['/change-password','/master/changePassword'].includes(pathname)) return <Navigate to="/change-password" replace />;
  const owner = ['admin','extra_admin'].includes(user?.role || '');
  const finance = owner || user?.role === 'accountant';
  const ownerOnly = /^\/(settings|admin-users|digimail|wa-daddy|ivr)(\/|$)/.test(pathname) || ['/master/branch','/master/form-fields','/master/formFields','/master/adminUser','/master/masters'].includes(pathname) || pathname.startsWith('/master/ivr/');
  if ((!owner && ownerOnly) || (!finance && /^\/(quotations|invoices)(\/|$)/.test(pathname))) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
};

// Public Route -- logged in hai to redirect
export const PublicRoute = ({ children }: { children: ReactNode }) => {
  const { accessToken, isSuperAdmin } = useAuthStore();
  if (accessToken) {
    return isSuperAdmin
      ? <Navigate to="/super-admin/dashboard" replace />
      : <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
};

