import {can} from '../lib/permissions';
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
  const report = can(user,'reports.view');
  const ownerOnly = /^\/(settings|integrations|admin-users)(\/|$)/.test(pathname) || ['/master/roles','/master/branch','/master/form-fields','/master/formFields','/master/adminUser','/master/masters'].includes(pathname);
  if ((!owner && ownerOnly) || (!report && pathname.startsWith('/work-report'))) return <Navigate to="/dashboard" replace />;
  const permission = pathname.startsWith('/quotations')?'quotations.view':pathname.startsWith('/invoices')?'invoices.view':pathname.startsWith('/digimail')?'mail.manage':(/\/(crm|master)\/(add-lead|addLead)/.test(pathname))?'leads.create':(/\/crm\//.test(pathname)||/\/master\/(lead|viewLead|followup|allfollowup|birthday)/.test(pathname))?'leads.view':null;
  if(permission&&!can(user,permission))return <Navigate to="/dashboard" replace/>;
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
