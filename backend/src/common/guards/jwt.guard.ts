import { resolveRole } from '../security/role-permissions';
import { IpGuard } from './ip.guard';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TenantPoolService } from '../../database/tenant-pool.service';
import * as jwt from 'jsonwebtoken';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantAccessGuard } from './tenant-access.guard';

// Har protected route pe ye guard lagta hai
// JWT verify karta hai aur tenant DB pool inject karta hai request mein
@Injectable()
export class JwtGuard implements CanActivate {
  constructor(
    private configService: ConfigService,
    private tenantPoolService: TenantPoolService,
    private dbManager: DbManagerService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    // Authorization header se token nikalo
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token not provided');
    }

    const token = authHeader.split(' ')[1];

    try {
      // Token verify karo
      const secret = this.configService.get<string>('jwt.accessSecret');
      const payload = jwt.verify(token, secret) as any;

      // Super admin token client routes pe use nahi ho sakta
      if (payload.type !== 'access' || !/^crm_(client|tenant)_[a-z0-9_]+$/.test(payload.dbName || '')) {
        throw new UnauthorizedException('Invalid token type');
      }

      const company = await this.dbManager.getMasterPool().query(
        `SELECT id FROM companies WHERE db_name = $1 AND slug = $2 AND is_active = true
         AND (expires_at IS NULL OR expires_at > NOW())
         AND plan NOT IN ('expired','suspended')
         AND (plan <> 'trial' OR trial_ends_at IS NULL OR trial_ends_at > NOW())
         AND (plan <> 'active' OR subscription_ends_at IS NULL OR subscription_ends_at > NOW())`, [payload.dbName, payload.companySlug]);
      if (!company.rowCount) throw new UnauthorizedException('Workspace is inactive');
      const pool = this.tenantPoolService.getPool(payload.dbName);
      const result = await pool.query('SELECT id, name, email, phone, role, branch_id, must_change_password, session_version FROM users WHERE id = $1 AND is_active = true', [payload.sub]);
      const activeUser = result.rows[0];
      if (!activeUser || (payload.version ?? -1) !== activeUser.session_version) throw new UnauthorizedException('Session has been revoked');
      const allowedDuringReset = /\/auth\/(me|change-password|logout)$/.test(request.path);
      if (activeUser.must_change_password && !allowedDuringReset) {
        throw new ForbiddenException('Change your temporary password before continuing');
      }
      const roleDefinition=await resolveRole(pool,activeUser.role);
      // User info request mein attach karo
      request.user = {
        id: payload.sub,
        role: activeUser.role,
        permissions:roleDefinition.permissions,
        scope:roleDefinition.scope,
        name: activeUser.name,
        email: activeUser.email,
        phone: activeUser.phone,
        branchId: activeUser.branch_id,
        dbName: payload.dbName,
        companySlug: payload.companySlug,
      };

      // Tenant DB pool inject karo — service mein use hoga
      request.dbPool = this.tenantPoolService.getPool(payload.dbName);

      await new IpGuard().canActivate(context);
      return new TenantAccessGuard().canActivate(context);
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof UnauthorizedException) throw error;
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError || error instanceof jwt.NotBeforeError) throw new UnauthorizedException('Invalid or expired token');
      throw new ServiceUnavailableException('Session verification is temporarily unavailable');
    }
  }
}
