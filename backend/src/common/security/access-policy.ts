import { permitted } from './role-permissions';
export interface TenantUser {
  id: string;
  role: string;
  dbName?: string;
  branchId?: string;
  permissions?: string[];
  scope?: string;
}

export const OWNER_ROLES = ['admin', 'extra_admin'];
export const SALES_ROLES = ['manager','sales_executive'];
export const isOwner = (user: TenantUser) => OWNER_ROLES.includes(user.role);
export const canManageTeam = (user: TenantUser) => isOwner(user);
export const canUseFinance = (user: TenantUser) => permitted(user,'quotations.view') || permitted(user,'invoices.view');

// Always derive restricted filters from the verified user, never a browser flag.
export function scopeLeadFilters(user: TenantUser, query: Record<string, any>) {
  if (isOwner(user)) return { ...query };
  return {
    ...query, manager_id: user.id, managerId: user.id,
    velocityManagerId: user.id, sourceManagerId: user.id,
  };
}

// An administrator may assign directly to any active team member. Managers may
// assign only to themselves or their own direct reports; sales cannot reassign.
import { Pool } from 'pg';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
export async function assertAssignment(pool: Pool, user: TenantUser, target: string) {
 if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target || '')) throw new BadRequestException('Select a valid team member');
 const found=await pool.query('SELECT id FROM users WHERE id=$1 AND is_active=true AND ($2::boolean OR crm_in_scope($3,id))',[target,isOwner(user),user.id]);
 if(!found.rowCount || (!isOwner(user) && !permitted(user,'leads.assign') && !permitted(user,'quotations.assign') && !permitted(user,'invoices.assign') && target!==user.id)) throw new ForbiddenException('Assign only to yourself or your own sales team');
}
