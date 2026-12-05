export interface TenantUser {
  id: string;
  role: string;
  dbName?: string;
  branchId?: string;
}

export const OWNER_ROLES = ['admin', 'extra_admin'];
export const SALES_ROLES = ['manager', 'agent', 'sales_executive', 'counselor', 'telecaller'];
export const isOwner = (user: TenantUser) => OWNER_ROLES.includes(user.role);
export const canManageTeam = (user: TenantUser) => isOwner(user);
export const canUseFinance = (user: TenantUser) => isOwner(user) || user.role === 'accountant';

// Always derive restricted filters from the verified user, never a browser flag.
export function scopeLeadFilters(user: TenantUser, query: Record<string, any>) {
  if (isOwner(user)) return { ...query };
  return {
    ...query, manager_id: user.id, managerId: user.id,
    velocityManagerId: user.id, sourceManagerId: user.id,
  };
}
