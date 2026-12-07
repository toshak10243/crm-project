import {CORE_ROLES,resolveRole} from '../../common/security/role-permissions';
import {IntegrationsService} from '../integrations/integrations.service';
import * as crypto from 'crypto';
    // Admin ki team management -- users create, update, delete, password reset
// Sirf Admin aur Manager access kar sakte hain

import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import * as bcrypt from 'bcrypt';
import { Pool } from 'pg';

@Injectable()
export class UsersService {
  constructor(private integrations:IntegrationsService) {}

  // Temporary pool banao
  private createPool(dbName: string): Pool {
    return new Pool({
      host: process.env.MASTER_DB_HOST || 'localhost',
      port: parseInt(process.env.MASTER_DB_PORT || '5432', 10),
      database: dbName,
      user: process.env.MASTER_DB_USER || 'postgres',
      password: process.env.MASTER_DB_PASSWORD || 'password',
      max: 2,
    });
  }

  private async validateManager(pool:Pick<Pool,'query'>,managerId:string|undefined,role:string,id?:string){
    if(!managerId)return;
    if((await resolveRole(pool as Pool,role)).scope==='team'||managerId===id)throw new ForbiddenException('Only sales users can report to a manager');
    const manager=await pool.query("SELECT u.id FROM users u LEFT JOIN crm_roles r ON r.id=u.role WHERE u.id=$1 AND (u.role='manager' OR r.scope='team') AND u.is_active=true",[managerId]);
    if(!manager.rowCount)throw new ForbiddenException('Select an active manager');
  }
  private async validateRole(pool:Pick<Pool,'query'>,role:string){if(!CORE_ROLES.includes(role)&&!(await pool.query('SELECT id FROM crm_roles WHERE id=$1',[role])).rowCount)throw new BadRequestException('Select an existing role');}
  private async queueWelcome(pool:Pick<Pool,'query'>,user:any,password:string,companySlug:string,event='created'){
    const credential=(await pool.query('SELECT password_hash FROM users WHERE id=$1',[user.id])).rows[0];
    await pool.query("UPDATE account_mail_outbox SET status='cancelled',payload=NULL WHERE user_id=$1 AND status IN ('pending','needs_review')",[user.id]);
    const payload=this.integrations.encrypt(JSON.stringify({credentialHash:crypto.createHash('sha256').update(credential.password_hash).digest('hex'),name:user.name,password,loginUrl:(process.env.FRONTEND_URL || 'http://localhost:5173')+'/login?workspace='+encodeURIComponent(companySlug),companySlug}));
    await pool.query('INSERT INTO account_mail_outbox(user_id,recipient,payload) VALUES($1,$2,$3)',[user.id,user.email,payload]);
    await pool.query(`INSERT INTO crm_notifications(user_id,event_key,title,body,email_status) SELECT id,$1,'Team account updated',$2,'pending' FROM users WHERE is_active=true AND role IN ('admin','extra_admin') ON CONFLICT DO NOTHING`,[event+':'+user.id+':'+crypto.randomUUID(),user.name+' ('+user.email+'): '+event]);
    await pool.query("INSERT INTO crm_notifications(user_id,event_key,title,body,email_status) VALUES($1,$2,'Welcome to your workspace','Change your temporary password before continuing.','not_required') ON CONFLICT DO NOTHING",[user.id,'welcome:'+user.id]);
  }
  private async preserveOwner(pool:Pick<Pool,'query'>,id:string){const target=(await pool.query('SELECT role,is_active FROM users WHERE id=$1',[id])).rows[0];if(target?.is_active&&['admin','extra_admin'].includes(target.role)&&!(await pool.query("SELECT id FROM users WHERE id<>$1 AND is_active=true AND role IN ('admin','extra_admin') LIMIT 1",[id])).rowCount)throw new ForbiddenException('At least one active administrator must remain');}
  // Saare users list karo -- pagination ke saath
  async getAllUsers(
    dbName: string,
    page: number = 1,
    limit: number = 20,
    search?: string,
    role?: string,
    isActive?: boolean,
  ) {
    const pool = this.createPool(dbName);

    try {
      const offset = (page - 1) * limit;
      const conditions: string[] = ['1=1'];
      const params: any[] = [];
      let paramCount = 1;

      if (search) {
        conditions.push(
          `(name ILIKE $${paramCount} OR email ILIKE $${paramCount} OR phone ILIKE $${paramCount})`,
        );
        params.push(`%${search}%`);
        paramCount++;
      }

      if(role==='administrators'){conditions.push("role IN ('admin','extra_admin')");}
      else if(role==='team'){conditions.push("role NOT IN ('admin','extra_admin')");}
      else if(role==='supervisors'){conditions.push("(role='manager' OR role IN (SELECT id FROM crm_roles WHERE scope='team'))");}
      else if (role) {
        conditions.push(`role = $${paramCount}`);
        params.push(role);
        paramCount++;
      }

      if (isActive !== undefined) {
        conditions.push(`is_active = $${paramCount}`);
        params.push(isActive);
        paramCount++;
      }

      const whereClause = conditions.join(' AND ');

      // Total count
      const countResult = await pool.query(
        `SELECT COUNT(*) FROM users WHERE ${whereClause}`,
        params,
      );

      // Users list
      const usersResult = await pool.query(
        `SELECT id, name, email, phone, username, role, 
                department_id, branch_id, manager_id, is_active, avatar_url,
                last_login_at, created_at,
                (SELECT status FROM account_mail_outbox m WHERE m.user_id=users.id ORDER BY m.created_at DESC LIMIT 1) AS email_status
         FROM users 
         WHERE ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${paramCount} OFFSET $${paramCount + 1}`,
        [...params, limit, offset],
      );

      const total = parseInt(countResult.rows[0].count, 10);

      return {
        data: usersResult.rows,
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      };
    } finally {
      await pool.end();
    }
  }

  // Single user detail
  async getUserById(dbName: string, userId: string) {
    const pool = this.createPool(dbName);

    try {
      const result = await pool.query(
        `SELECT id, name, email, phone, username, role,
                department_id, branch_id, manager_id, is_active, avatar_url,
                must_change_password, last_login_at, created_at
         FROM users WHERE id = $1`,
        [userId],
      );

      if (result.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      return result.rows[0];
    } finally {
      await pool.end();
    }
  }

  // Naya user create karo
  async createUser(
    dbName: string,
    dto: CreateUserDto,
    createdBy: string,
    companySlug: string,
  ) {
    const parent = this.createPool(dbName);
    const pool=await parent.connect();

    try {
      // Email already exist karta hai check karo
      const existing = await pool.query(
        `SELECT id FROM users 
         WHERE email = $1 OR phone = $2 OR username = $3`,
        [dto.email, dto.phone || null, dto.username || null],
      );

      if (existing.rows.length > 0) {
        throw new ConflictException(
          'User with this email, phone or username already exists',
        );
      }

      // Temp password generate karo
      if(dto.password && (dto.password.length<12 || dto.password.length>128))throw new BadRequestException('Use a password between 12 and 128 characters');
      const tempPassword = dto.password || this.generateTempPassword();
      const passwordHash = await bcrypt.hash(tempPassword, 12);

      await this.validateManager(pool,dto.managerId,dto.role || 'sales_executive');
      await this.validateRole(pool,dto.role || 'sales_executive');
      await pool.query('BEGIN');
      // User insert karo
      const result = await pool.query(
        `INSERT INTO users 
         (name, email, phone, username, password_hash, role, department_id, 
          must_change_password, created_by, manager_id, branch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9,$10)
         RETURNING id, name, email, phone, username, role, is_active, created_at`,
        [
          dto.name,
          dto.email,
          dto.phone || null,
          dto.username || null,
          passwordHash,
          dto.role || 'sales_executive',
          dto.departmentId || null,
          createdBy,
          dto.managerId || null,
          dto.branchId || null,
        ],
      );

      await this.queueWelcome(pool,result.rows[0],tempPassword,companySlug);
      await pool.query('COMMIT');
      return {...result.rows[0],temporary_password: dto.password ? undefined : tempPassword,email_status:'queued'};
    } catch(error){await pool.query('ROLLBACK');throw error;} finally {
      pool.release();await parent.end();
    }
  }

  // User update karo
  async updateUser(
    dbName: string,
    userId: string,
    dto: UpdateUserDto,
    currentUserId: string,
    currentUserRole: string,
  ) {
    const parent=this.createPool(dbName);const pool=await parent.connect();
    await pool.query('BEGIN');

    try {
      // User exist karta hai check karo
      const existing = await pool.query(
        `SELECT * FROM users WHERE id = $1`,
        [userId],
      );

      if (existing.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      const targetUser = existing.rows[0];
      if(dto.isActive===false || (dto.role && !['admin','extra_admin'].includes(dto.role)))await this.preserveOwner(pool,userId);
      if(dto.role)await this.validateRole(pool,dto.role);

      // Manager sirf agent ko update kar sakta hai
      if (
        currentUserRole === 'manager' &&
        targetUser.role !== 'agent'
      ) {
        throw new ForbiddenException(
          'Managers can only update agent accounts',
        );
      }

      if (!['admin', 'extra_admin'].includes(currentUserRole) && (dto.role || dto.password || dto.isActive !== undefined)) {
        throw new ForbiddenException('Only administrators can change account access');
      }
      await this.validateManager(pool,dto.managerId === undefined ? targetUser.manager_id : dto.managerId,dto.role || targetUser.role,userId);
      if(dto.role && dto.role!=='manager' && targetUser.role==='manager' && (await pool.query('SELECT id FROM users WHERE manager_id=$1 LIMIT 1',[userId])).rowCount)throw new ForbiddenException('Move the sales team to another manager before changing this manager role');
      // Dynamic update query banao
      const updates: string[] = [];
      const params: any[] = [];
      let paramCount = 1;

      if (dto.name) {
        updates.push(`name = $${paramCount}`);
        params.push(dto.name);
        paramCount++;
      }

      if (dto.email) {
        updates.push(`email = $${paramCount}`);
        params.push(dto.email);
        paramCount++;
      }

      if (dto.phone !== undefined) {
        updates.push(`phone = $${paramCount}`);
        params.push(dto.phone);
        paramCount++;
      }

      if (dto.username !== undefined) {
        updates.push(`username = $${paramCount}`);
        params.push(dto.username);
        paramCount++;
      }

      if (dto.role) {
        updates.push(`role = $${paramCount}`);
        params.push(dto.role);
        paramCount++;
      }

      if (dto.managerId !== undefined) {updates.push(`manager_id = $${paramCount++}`);params.push(dto.managerId || null);}
      if (dto.branchId !== undefined) {
        updates.push(`branch_id = $${paramCount}`);
        params.push(dto.branchId || null);
        paramCount++;
      }

      if (dto.password) {
        updates.push('must_change_password = true');
        const newHash = await bcrypt.hash(dto.password, 10);
        updates.push(`password_hash = $${paramCount}`);
        params.push(newHash);
        paramCount++;
      }
      if (dto.departmentId !== undefined) {
        updates.push(`department_id = $${paramCount}`);
        params.push(dto.departmentId);
        paramCount++;
      }

      if (dto.isActive !== undefined) {
        updates.push(`is_active = $${paramCount}`);
        params.push(dto.isActive);
        paramCount++;
      }

      if (updates.length === 0) {
        await pool.query('COMMIT');
        const {id,name,email,role,is_active}=existing.rows[0];return {id,name,email,role,is_active};
      }

      updates.push(`updated_at = NOW()`);
      if (dto.password || dto.role || dto.isActive !== undefined) updates.push(`session_version = session_version + 1`);
      params.push(userId);

      const result = await pool.query(
        `UPDATE users SET ${updates.join(', ')} 
         WHERE id = $${paramCount}
         RETURNING id, name, email, phone, username, role, is_active, updated_at`,
        params,
      );

      if(dto.password)await this.queueWelcome(pool,result.rows[0],dto.password,'','password reset');
      await pool.query('COMMIT');
      return {...result.rows[0],email_status:dto.password?'queued':undefined};
    } catch(error){await pool.query('ROLLBACK');throw error;} finally {
      pool.release();await parent.end();
    }
  }

  
  // User delete karo
  async deleteUser(dbName: string, userId: string) {
    const pool = this.createPool(dbName);
    try {
      await this.preserveOwner(pool,userId);
      const res = await pool.query('DELETE FROM users WHERE id = $1 RETURNING id, name, email', [userId]);
      if (res.rows.length === 0) {
        throw new NotFoundException('User not found');
      }
      return res.rows[0];
    } finally {
      await pool.end();
    }
  }

  // User activate karo
  async activateUser(dbName: string, userId: string) {
    const pool = this.createPool(dbName);

    try {
      const result = await pool.query(
        `UPDATE users SET is_active = true, updated_at = NOW()
         WHERE id = $1
         RETURNING id, name, email, is_active`,
        [userId],
      );

      if (result.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      return result.rows[0];
    } finally {
      await pool.end();
    }
  }

  // User deactivate karo
  async deactivateUser(dbName: string, userId: string) {
    const pool = this.createPool(dbName);

    try {
      await this.preserveOwner(pool,userId);
      const result = await pool.query(
        `UPDATE users SET is_active = false, updated_at = NOW()
         WHERE id = $1
         RETURNING id, name, email, is_active`,
        [userId],
      );

      if (result.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      return result.rows[0];
    } finally {
      await pool.end();
    }
  }

  // Admin user ka password reset kare
  async resetUserPassword(
    dbName: string,
    userId: string,
    currentUserRole: string,
  ) {
    const pool = this.createPool(dbName);

    try {
      const userResult = await pool.query(
        `SELECT * FROM users WHERE id = $1`,
        [userId],
      );

      if (userResult.rows.length === 0) {
        throw new NotFoundException('User not found');
      }

      const user = userResult.rows[0];

      // Manager sirf agent ka password reset kar sakta hai
      if (currentUserRole === 'manager' && user.role !== 'agent') {
        throw new ForbiddenException(
          'Managers can only reset agent passwords',
        );
      }

      // Naya temp password generate karo
      const tempPassword = this.generateTempPassword();
      const passwordHash = await bcrypt.hash(tempPassword, 12);

      await pool.query(
        `UPDATE users 
         SET password_hash = $1, must_change_password = true, session_version=session_version+1, updated_at = NOW()
         WHERE id = $2`,
        [passwordHash, userId],
      );

      await this.queueWelcome(pool,user,tempPassword,'','password reset');
      return {message:'Password reset. Temporary password email queued.',temporary_password:tempPassword,email_status:'queued'};

    } finally {
      await pool.end();
    }
  }

  // Departments list
  async getDepartments(dbName: string) {
    const pool = this.createPool(dbName);

    try {
      const result = await pool.query(
        `SELECT * FROM departments WHERE is_active = true ORDER BY name`,
      );
      return result.rows;
    } finally {
      await pool.end();
    }
  }

  // Department create karo
  async createDepartment(dbName: string, name: string, description?: string) {
    const pool = this.createPool(dbName);

    try {
      const result = await pool.query(
        `INSERT INTO departments (name, description)
         VALUES ($1, $2)
         RETURNING *`,
        [name, description || null],
      );
      return result.rows[0];
    } finally {
      await pool.end();
    }
  }

  // Temp password generate karo
  private generateTempPassword(): string {
    const chars =
      'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789@#$!';
    let password = '';
    for (let i = 0; i < 12; i++) {
      password += chars.charAt(crypto.randomInt(chars.length));
    }
    return password;
  }
}