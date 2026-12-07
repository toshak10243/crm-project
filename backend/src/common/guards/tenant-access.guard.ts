import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { canUseFinance, isOwner } from '../security/access-policy';

@Injectable()
export class TenantAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    if (!user) throw new ForbiddenException('Authentication required');
    if (isOwner(user)) return true;
    const path = request.path.replace(/^\/api\//, '');
    const method = request.method;
    const read = method === 'GET';
    const module = path.split('/')[0];
    if (module === 'work-report' && user.role !== 'manager') throw new ForbiddenException('Work reports are available to administrators and managers');
    if (['finance'].includes(module) && canUseFinance(user)) return true;
    if (['finance', 'integrations', 'users', 'digimail'].includes(module)) {
      throw new ForbiddenException('Your role does not have access to this module');
    }
    if (module === 'settings' && read && !['settings/about-company','settings/lead-sources','settings/lead-statuses','settings/statuses'].includes(path)) throw new ForbiddenException('Only administrators can view workspace settings');
    if (['settings', 'branches', 'form-fields'].includes(module) && !read) {
      throw new ForbiddenException('Only a workspace administrator can change these settings');
    }
    if (module === 'leads' && (method === 'DELETE' || path.endsWith('/import') || (path.endsWith('/bulk') && user.role !== 'manager'))) {
      throw new ForbiddenException('Only a workspace administrator can perform bulk or delete actions');
    }
    return true;
  }
}
