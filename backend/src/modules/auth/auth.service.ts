import {resolveRole} from '../../common/security/role-permissions';
// Admin aur User ki saari auth logic yahan hai
// Login (email/phone/username), OTP, Redis rate limiting, token blacklist

import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbManagerService } from '../../database/db-manager.service';
import { MailService } from '../../common/services/mail.service';
import { RedisService } from '../../common/services/redis.service';
import { LoginDto } from './dto/login.dto';
import { UnifiedLoginDto } from './dto/unified-login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import * as bcrypt from 'bcrypt';
import * as jwt from 'jsonwebtoken';
import * as crypto from 'crypto';
import { Pool, PoolClient } from 'pg';

@Injectable()
export class AuthService {
  async changeSuperAdminPassword(id: string, dto: ChangePasswordDto) {
    const pool=this.dbManager.getMasterPool();
    if (dto.newPassword !== dto.confirmPassword) throw new BadRequestException('Passwords do not match');
    const result=await pool.query('SELECT password_hash FROM super_admins WHERE id=$1 AND is_active=true',[id]);
    if (!result.rowCount || !(await bcrypt.compare(dto.currentPassword,result.rows[0].password_hash))) throw new BadRequestException('Current password is incorrect');
    if (await bcrypt.compare(dto.newPassword,result.rows[0].password_hash)) throw new BadRequestException('Choose a different password');
    await pool.query('UPDATE super_admins SET password_hash=$1,session_version=session_version+1,updated_at=NOW() WHERE id=$2',[await bcrypt.hash(dto.newPassword,12),id]);
    await pool.query('DELETE FROM super_admin_tokens WHERE super_admin_id=$1',[id]);
  }

  private async verifyResetOtp(key: string, otp: string, password: string, confirmation: string) {
    if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      throw new BadRequestException('Use a password of 12–128 characters with letters and numbers');
    }
    if (password !== confirmation) throw new BadRequestException('Passwords do not match');
    const attempts = await this.redisService.incrementLoginAttempts(`otp:${key}`);
    if (attempts > 5) { await this.redisService.deleteOtp(key); throw new HttpException('Too many OTP attempts. Request a new code later.', 429); }
    if (typeof otp !== 'string' || !/^\d{6}$/.test(otp) || !(await this.redisService.consumeOtp(key, otp))) {
      throw new BadRequestException('Invalid or expired OTP');
    }
  }

  constructor(
    private dbManager: DbManagerService,
    private configService: ConfigService,
    private mailService: MailService,
    private redisService: RedisService,
  ) {}

  // Temporary client pool banao -- internally use hota hai
  private createClientPool(dbName: string): Pool {
    return new Pool({
      host: process.env.MASTER_DB_HOST || 'localhost',
      port: parseInt(process.env.MASTER_DB_PORT || '5432', 10),
      database: dbName,
      user: process.env.MASTER_DB_USER || 'postgres',
      password: process.env.MASTER_DB_PASSWORD || 'password',
      max: 2,
    });
  }

  // Email, phone, ya username se user dhundo
  private async findUserByIdentifier(pool: Pool, identifier: string) {
    const result = await pool.query(
      `SELECT * FROM users 
       WHERE (email = $1 OR phone = $1 OR username = $1)
       AND is_active = true`,
      [identifier],
    );
    const user=result.rows[0];if(!user)return null;return {...user,roleDefinition:await resolveRole(pool,user.role)};
  }

  // Admin/User login -- email, phone, ya username se
  async login(dto: LoginDto, ipAddress: string, _userAgent: string) {
    const masterPool = this.dbManager.getMasterPool();

    // IP block check karo -- too many failed attempts
    const isIpBlocked = await this.redisService.isBlocked(`ip:${ipAddress}`);
    if (isIpBlocked) {
      const ttl = await this.redisService.getBlockTtl(`ip:${ipAddress}`);
      throw new HttpException(
        `Too many failed attempts. Try again in ${Math.ceil(ttl / 60)} minutes.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Slug se company dhundo
    const companyResult = await masterPool.query(
      `SELECT db_name, is_active, name FROM companies WHERE slug = $1 AND (expires_at IS NULL OR expires_at > NOW()) AND plan NOT IN ('expired','suspended') AND (plan <> 'trial' OR trial_ends_at IS NULL OR trial_ends_at > NOW()) AND (plan <> 'active' OR subscription_ends_at IS NULL OR subscription_ends_at > NOW())`,
      [dto.slug],
    );

    if (companyResult.rows.length === 0) {
      throw new UnauthorizedException('Invalid company or credentials');
    }

    const company = companyResult.rows[0];

    if (!company.is_active) {
      throw new UnauthorizedException(
        'Company account is inactive. Contact administrator.',
      );
    }

    const clientPool = this.createClientPool(company.db_name);

    try {
      // Email, phone, ya username se user dhundo
      const user = await this.findUserByIdentifier(clientPool, dto.email);

      if (!user) {
        // Failed attempt count karo
        await this.handleFailedLogin(ipAddress, dto.email);
        throw new UnauthorizedException('Invalid credentials');
      }

      // User block check karo
      const isUserBlocked = await this.redisService.isBlocked(
        `user:${user.id}`,
      );
      if (isUserBlocked) {
        const ttl = await this.redisService.getBlockTtl(`user:${user.id}`);
        throw new HttpException(
          `Account temporarily locked. Try again in ${Math.ceil(ttl / 60)} minutes.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      // Password verify karo
      const isPasswordValid = await bcrypt.compare(
        dto.password,
        user.password_hash,
      );

      if (!isPasswordValid) {
        await this.handleFailedLogin(ipAddress, user.id);
        throw new UnauthorizedException('Invalid credentials');
      }

      // Successful login -- attempts reset karo
      await this.redisService.resetLoginAttempts(`ip:${ipAddress}`);
      await this.redisService.resetLoginAttempts(`user:${user.id}`);

      // Last login update karo
      await clientPool.query(
        `UPDATE users SET last_login_at = NOW() WHERE id = $1`,
        [user.id],
      );

      // Tokens generate karo
      const tokens = await this.generateTokens(
        user.id,
        user.role,
        company.db_name,
        dto.slug,
        clientPool,
      );

      return {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          username: user.username,
          role: user.role,
          permissions:user.roleDefinition.permissions,scope:user.roleDefinition.scope,
          mustChangePassword: user.must_change_password,
                avatarUrl:user.avatar_url,
          companySlug: dto.slug,
        },
        ...tokens,
      };
    } finally {
      await clientPool.end();
    }
  }

  // Failed login handle karo -- rate limiting
  private async handleFailedLogin(ipAddress: string, userId: string) {
    // IP attempts
    const ipAttempts = await this.redisService.incrementLoginAttempts(
      `ip:${ipAddress}`,
    );
    if (ipAttempts >= 10) {
      await this.redisService.blockAccount(`ip:${ipAddress}`, 900); // 15 min
    }

    // User attempts
    const userAttempts = await this.redisService.incrementLoginAttempts(
      `user:${userId}`,
    );
    if (userAttempts >= 5) {
      await this.redisService.blockAccount(`user:${userId}`, 900); // 15 min
    }
  }

  // Token refresh
  async refreshToken(refreshToken: string) {
    // Blacklist check karo
    const isBlacklisted =
      await this.redisService.isTokenBlacklisted(refreshToken);
    if (isBlacklisted) {
      throw new UnauthorizedException('Token has been revoked');
    }

    try {
      const secret = this.configService.get<string>('jwt.refreshSecret');
      const payload = jwt.verify(refreshToken, secret) as any;

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Invalid token type');
      }

      const company = await this.dbManager.getMasterPool().query(
        `SELECT id FROM companies WHERE db_name = $1 AND slug = $2 AND is_active = true
         AND (expires_at IS NULL OR expires_at > NOW())
         AND plan NOT IN ('expired','suspended')
         AND (plan <> 'trial' OR trial_ends_at IS NULL OR trial_ends_at > NOW())
         AND (plan <> 'active' OR subscription_ends_at IS NULL OR subscription_ends_at > NOW())`, [payload.dbName, payload.companySlug]);
      if (!company.rowCount) throw new UnauthorizedException('Workspace inactive');
      const clientPool = this.createClientPool(payload.dbName);

      let client: PoolClient | undefined;
      try {
        client = await clientPool.connect();
        await client.query('BEGIN');
        const tokenHash = crypto
          .createHash('sha256')
          .update(refreshToken)
          .digest('hex');

        const tokenResult = await client.query(
          `DELETE FROM user_tokens WHERE user_id = $1 AND token_hash = $2 AND expires_at > NOW() RETURNING id`,
          [payload.sub, tokenHash]);
        if (!tokenResult.rowCount) throw new UnauthorizedException('Invalid or expired refresh token');

        const userResult = await client.query(
          `SELECT * FROM users WHERE id = $1 AND is_active = true`,
          [payload.sub],
        );

        if (userResult.rows.length === 0) {
          throw new UnauthorizedException('User not found or inactive');
        }

        const user = userResult.rows[0];
        if ((payload.version ?? -1) !== user.session_version) throw new UnauthorizedException('Session revoked');

        const tokens = await this.generateTokens(
          user.id,
          user.role,
          payload.dbName,
          payload.companySlug,
          client,
        );

        await client.query('COMMIT');
        return tokens;
      } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client?.release();
        await clientPool.end();
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      if (error instanceof jwt.JsonWebTokenError) throw new UnauthorizedException('Invalid or expired refresh token');
      throw new ServiceUnavailableException('Session refresh is temporarily unavailable. Please retry.');
    }
  }

  // Logout -- token blacklist karo
  async logout(userId: string, refreshToken: string, dbName: string) {
    const clientPool = this.createClientPool(dbName);

    try {
      const tokenHash = crypto
        .createHash('sha256')
        .update(refreshToken)
        .digest('hex');

      // DB se delete karo
      await clientPool.query(
        `DELETE FROM user_tokens WHERE user_id = $1 AND token_hash = $2`,
        [userId, tokenHash],
      );

      // Redis blacklist mein add karo -- 30 days
      await this.redisService.blacklistToken(refreshToken, 30 * 24 * 60 * 60);
    } finally {
      await clientPool.end();
    }
  }

  // Password change -- logged in user ke liye
  async changePassword(
    userId: string,
    dbName: string,
    dto: ChangePasswordDto,
  ) {
    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException(
        'New password and confirm password do not match',
      );
    }

    const clientPool = this.createClientPool(dbName);

    try {
      const userResult = await clientPool.query(
        `SELECT * FROM users WHERE id = $1`,
        [userId],
      );

      if (userResult.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      const user = userResult.rows[0];

      // Current password verify karo
      const isCurrentValid = await bcrypt.compare(
        dto.currentPassword,
        user.password_hash,
      );

      if (!isCurrentValid) {
        throw new BadRequestException('Current password is incorrect');
      }

      // Naya password same to nahi -- security check
      const isSamePassword = await bcrypt.compare(
        dto.newPassword,
        user.password_hash,
      );
      if (isSamePassword) {
        throw new BadRequestException(
          'New password cannot be same as current password',
        );
      }

      const newPasswordHash = await bcrypt.hash(dto.newPassword, 12);

      await clientPool.query(
        `UPDATE users 
         SET password_hash = $1, must_change_password = false, session_version = session_version + 1, updated_at = NOW()
         WHERE id = $2`,
        [newPasswordHash, userId],
      );

      // Saare refresh tokens delete karo -- security
      await clientPool.query(
        `DELETE FROM user_tokens WHERE user_id = $1`,
        [userId],
      );
    } finally {
      await clientPool.end();
    }
  }

  // Forgot password -- OTP bhejo
  // Email, phone, ya username se user dhundta hai
  async forgotPassword(identifier: string, slug: string) {
    const masterPool = this.dbManager.getMasterPool();

    const companyResult = await masterPool.query(
      `SELECT db_name FROM companies WHERE slug = $1 AND is_active = true`,
      [slug],
    );

    if (companyResult.rows.length === 0) {
      throw new NotFoundException(
        'No account found with this email, phone or username',
      );
    }

    const clientPool = this.createClientPool(companyResult.rows[0].db_name);

    try {
      // Email, phone, ya username se dhundo
      const user = await this.findUserByIdentifier(clientPool, identifier);

      if (!user) {
        throw new NotFoundException(
          'No account found with this email, phone or username',
        );
      }

      // Resend cooldown check karo -- 60 seconds
      const cooldown = await this.redisService.canResendOtp(
        `forgot:${user.id}`,
      );
      if (!cooldown.allowed) {
        throw new HttpException(
          `Please wait ${cooldown.remainingSeconds} seconds before requesting another OTP`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      // 6 digit OTP generate karo
      const otp = crypto.randomInt(100000, 1000000).toString();

      // Redis mein save karo -- 10 min TTL
      await this.redisService.setOtp(`forgot:${user.id}`, otp, 600);

      // Cooldown set karo -- 60 seconds
      await this.redisService.setOtpCooldown(`forgot:${user.id}`);

      // Email bhejo
      if (user.email) {
        await this.mailService.sendOtpEmail(user.email, user.name, otp);
      }

      return {
        message: 'OTP sent successfully',
        userId: user.id,
        email: user.email
          ? user.email.replace(/(.{2}).*(@.*)/, '$1***$2')
          : null,
      };
    } finally {
      await clientPool.end();
    }
  }

  // OTP resend karo
  async resendOtp(userId: string, dbName: string) {
    // Cooldown check karo
    const cooldown = await this.redisService.canResendOtp(`forgot:${userId}`);
    if (!cooldown.allowed) {
      throw new HttpException(
        `Please wait ${cooldown.remainingSeconds} seconds before requesting another OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const clientPool = this.createClientPool(dbName);

    try {
      const userResult = await clientPool.query(
        `SELECT * FROM users WHERE id = $1 AND is_active = true`,
        [userId],
      );

      if (userResult.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      const user = userResult.rows[0];

      const otp = crypto.randomInt(100000, 1000000).toString();

      // Redis mein save karo -- 10 min
      await this.redisService.setOtp(`forgot:${user.id}`, otp, 600);

      // Cooldown reset karo -- 60 seconds
      await this.redisService.setOtpCooldown(`forgot:${user.id}`);

      if (user.email) {
        await this.mailService.sendOtpEmail(user.email, user.name, otp);
      }

      return { message: 'OTP resent successfully' };
    } finally {
      await clientPool.end();
    }
  }

  // OTP verify karke password reset karo
  async resetPasswordWithOtp(
    userId: string,
    slug: string,
    otp: string,
    newPassword: string,
    confirmPassword: string,
  ) {
    await this.verifyResetOtp(`forgot:${userId}`, otp, newPassword, confirmPassword);

    const masterPool = this.dbManager.getMasterPool();

    const companyResult = await masterPool.query(
      `SELECT db_name FROM companies WHERE slug = $1 AND is_active = true`,
      [slug],
    );

    if (companyResult.rows.length === 0) {
      throw new BadRequestException('Invalid request');
    }

    const clientPool = this.createClientPool(companyResult.rows[0].db_name);

    try {
      const passwordHash = await bcrypt.hash(newPassword, 12);

      await clientPool.query(
        `UPDATE users 
         SET password_hash = $1, must_change_password = false, session_version = session_version + 1, updated_at = NOW()
         WHERE id = $2`,
        [passwordHash, userId],
      );

      // Saare tokens delete karo
      await clientPool.query(
        `DELETE FROM user_tokens WHERE user_id = $1`,
        [userId],
      );

      // OTP delete karo Redis se
      await this.redisService.deleteOtp(`forgot:${userId}`);

      return { message: 'Password reset successfully' };
    } finally {
      await clientPool.end();
    }
  }

  // Super Admin forgot password
  async superAdminForgotPassword(identifier: string) {
    const masterPool = this.dbManager.getMasterPool();

    // Email, phone, ya username se dhundo
    const result = await masterPool.query(
      `SELECT * FROM super_admins 
       WHERE (email = $1 OR phone = $1 OR username = $1) 
       AND is_active = true`,
      [identifier],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException(
        'No account found with this email, phone or username',
      );
    }

    const superAdmin = result.rows[0];

    // Cooldown check karo
    const cooldown = await this.redisService.canResendOtp(
      `sa_forgot:${superAdmin.id}`,
    );
    if (!cooldown.allowed) {
      throw new HttpException(
        `Please wait ${cooldown.remainingSeconds} seconds before requesting another OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const otp = crypto.randomInt(100000, 1000000).toString();

    // Redis mein save karo -- 10 min
    await this.redisService.setOtp(`sa_forgot:${superAdmin.id}`, otp, 600);

    // Cooldown set karo
    await this.redisService.setOtpCooldown(`sa_forgot:${superAdmin.id}`);

    if (superAdmin.email) {
      await this.mailService.sendOtpEmail(
        superAdmin.email,
        superAdmin.name,
        otp,
      );
    }

    return {
      message: 'OTP sent successfully',
      userId: superAdmin.id,
      email: superAdmin.email
        ? superAdmin.email.replace(/(.{2}).*(@.*)/, '$1***$2')
        : null,
    };
  }

  // Super Admin OTP resend
  async superAdminResendOtp(userId: string) {
    const cooldown = await this.redisService.canResendOtp(
      `sa_forgot:${userId}`,
    );
    if (!cooldown.allowed) {
      throw new HttpException(
        `Please wait ${cooldown.remainingSeconds} seconds before requesting another OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const masterPool = this.dbManager.getMasterPool();
    const result = await masterPool.query(
      `SELECT * FROM super_admins WHERE id = $1 AND is_active = true`,
      [userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('Super Admin not found');
    }

    const superAdmin = result.rows[0];
    const otp = crypto.randomInt(100000, 1000000).toString();

    await this.redisService.setOtp(`sa_forgot:${superAdmin.id}`, otp, 600);
    await this.redisService.setOtpCooldown(`sa_forgot:${superAdmin.id}`);

    if (superAdmin.email) {
      await this.mailService.sendOtpEmail(
        superAdmin.email,
        superAdmin.name,
        otp,
      );
    }

    return { message: 'OTP resent successfully' };
  }

  // Super Admin OTP verify aur password reset
  async superAdminResetPassword(
    userId: string,
    otp: string,
    newPassword: string,
    confirmPassword: string,
  ) {
    await this.verifyResetOtp(`sa_forgot:${userId}`, otp, newPassword, confirmPassword);

    const masterPool = this.dbManager.getMasterPool();
    const passwordHash = await bcrypt.hash(newPassword, 12);

    await masterPool.query(
      `UPDATE super_admins 
       SET password_hash = $1, session_version = session_version + 1, updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, userId],
    );

    // Saare tokens delete karo
    await masterPool.query(
      `DELETE FROM super_admin_tokens WHERE super_admin_id = $1`,
      [userId],
    );

    // OTP delete karo Redis se
    await this.redisService.deleteOtp(`sa_forgot:${userId}`);

    return { message: 'Password reset successfully' };
  }

  // Profile dekho
  async getProfile(userId: string, dbName: string) {
    const clientPool = this.createClientPool(dbName);

    try {
      const result = await clientPool.query(
        `SELECT id, name, email, phone, username, role, avatar_url, 
                must_change_password, last_login_at, created_at
         FROM users WHERE id = $1`,
        [userId],
      );

      if (result.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      const user=result.rows[0];const definition=await resolveRole(clientPool,user.role);return {...user,permissions:definition.permissions,scope:definition.scope};
    } finally {
      await clientPool.end();
    }
  }

  // JWT tokens generate karo
  private async generateTokens(
    userId: string,
    role: string,
    dbName: string,
    companySlug: string,
    pool: Pool | PoolClient,
  ) {
    const accessSecret = this.configService.get<string>('jwt.accessSecret');
    const refreshSecret = this.configService.get<string>('jwt.refreshSecret');

    const account = await pool.query('SELECT session_version FROM users WHERE id = $1', [userId]);
    const version = account.rows[0].session_version;
    const accessToken = jwt.sign(
      { version, sub: userId, role, dbName, companySlug, type: 'access' },
      accessSecret,
      { expiresIn: '15m', jwtid: crypto.randomUUID() },
    );

    const refreshToken = jwt.sign(
      { version, sub: userId, role, dbName, companySlug, type: 'refresh' },
      refreshSecret,
      { expiresIn: '30d', jwtid: crypto.randomUUID() },
    );

    const tokenHash = crypto
      .createHash('sha256')
      .update(refreshToken)
      .digest('hex');

    await pool.query(
      `INSERT INTO user_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
      [userId, tokenHash],
    );

    return { accessToken, refreshToken };
  }

  // Single Unified Login -- Super Admin, Master Admin, Sales Agents
  async unifiedLogin(dto: UnifiedLoginDto, ipAddress: string, _userAgent: string) {
    const masterPool = this.dbManager.getMasterPool();
    const attemptKey = `unified:${ipAddress}`;
    if (await this.redisService.isBlocked(attemptKey)) throw new HttpException('Too many login attempts. Try again later.', 429);
    const attempts = await this.redisService.incrementLoginAttempts(attemptKey);
    if (attempts > 10) {
      await this.redisService.blockAccount(attemptKey, 900);
      throw new HttpException('Too many login attempts. Try again later.', 429);
    }

    // 1. First check if it is Super Admin (crm_master DB)
    const superAdminRes = await masterPool.query(
      `SELECT * FROM super_admins 
       WHERE (email = $1 OR phone = $1 OR username = $1) 
       AND is_active = true`,
      [dto.identifier],
    );

    if (superAdminRes.rows.length > 0) {
      const superAdmin = superAdminRes.rows[0];
      const isSuperMatch = await bcrypt.compare(dto.password, superAdmin.password_hash);
      if (isSuperMatch) {
        await this.redisService.resetLoginAttempts(attemptKey);
        const accessSecret = this.configService.get<string>('jwt.accessSecret');
        const refreshSecret = this.configService.get<string>('jwt.refreshSecret');

        const accessToken = jwt.sign(
          { version: superAdmin.session_version, sub: superAdmin.id, email: superAdmin.email, type: 'super_admin' },
          accessSecret,
          { expiresIn: '15m', jwtid: crypto.randomUUID() },
        );
        const refreshToken = jwt.sign(
          { version: superAdmin.session_version, sub: superAdmin.id, email: superAdmin.email, type: 'super_admin_refresh' },
          refreshSecret,
          { expiresIn: '30d', jwtid: crypto.randomUUID() },
        );

        const tokenHash = crypto
          .createHash('sha256')
          .update(refreshToken)
          .digest('hex');

        await masterPool.query(
          `INSERT INTO super_admin_tokens (super_admin_id, token_hash, expires_at)
           VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
          [superAdmin.id, tokenHash],
        );

        return {
          user: {
            id: superAdmin.id,
            name: superAdmin.name,
            email: superAdmin.email,
            phone: superAdmin.phone,
            username: superAdmin.username,
            role: 'super_admin',
          },
          accessToken,
          refreshToken,
          isSuperAdmin: true,
        };
      }
    }

    // 2. Tenant DB search
    let targetCompanies = [];
    if (dto.slug) {
      const compRes = await masterPool.query(
        `SELECT id, name, slug, db_name, is_active FROM companies WHERE slug = $1 AND is_active = true AND (expires_at IS NULL OR expires_at > NOW()) AND plan NOT IN ('expired','suspended') AND (plan <> 'trial' OR trial_ends_at IS NULL OR trial_ends_at > NOW()) AND (plan <> 'active' OR subscription_ends_at IS NULL OR subscription_ends_at > NOW())`,
        [dto.slug],
      );
      targetCompanies = compRes.rows;
    } else {
      const compRes = await masterPool.query(
        `SELECT id, name, slug, db_name, is_active FROM companies WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW()) AND plan NOT IN ('expired','suspended') AND (plan <> 'trial' OR trial_ends_at IS NULL OR trial_ends_at > NOW()) AND (plan <> 'active' OR subscription_ends_at IS NULL OR subscription_ends_at > NOW())`,
      );
      targetCompanies = compRes.rows;
    }

    if (!dto.slug && targetCompanies.length > 1) {
      throw new BadRequestException('Enter your workspace code to sign in. Find it in your account invitation email.');
    }
    if (targetCompanies.length === 0) {
      throw new UnauthorizedException('Invalid credentials');
    }

    for (const company of targetCompanies) {
      const clientPool = this.createClientPool(company.db_name);
      try {
        const user = await this.findUserByIdentifier(clientPool, dto.identifier);
        if (user) {
          const isPasswordValid = await bcrypt.compare(dto.password, user.password_hash);
          if (isPasswordValid) {
            await this.redisService.resetLoginAttempts(attemptKey);
            await clientPool.query(
              `UPDATE users SET last_login_at = NOW() WHERE id = $1`,
              [user.id],
            );

            const tokens = await this.generateTokens(
              user.id,
              user.role,
              company.db_name,
              company.slug,
              clientPool,
            );

            return {
              user: {
                id: user.id,
                name: user.name,
                email: user.email,
                phone: user.phone,
                username: user.username,
                role: user.role,
                permissions:user.roleDefinition.permissions,scope:user.roleDefinition.scope,
                mustChangePassword: user.must_change_password,
                avatarUrl:user.avatar_url,
                companySlug: company.slug,
                companyName: company.name,
              },
              ...tokens,
              isSuperAdmin: false,
            };
          }
        }
      } catch {
        // Continue
      } finally {
        await clientPool.end();
      }
    }

    throw new UnauthorizedException('Invalid credentials');
  }

}