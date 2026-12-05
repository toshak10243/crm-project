import { isOwner, TenantUser } from '../../common/security/access-policy';
import { ForbiddenException } from '@nestjs/common';
import { Injectable, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';
import { CreateLeadDto } from './dto/create-lead.dto';

@Injectable()
export class LeadsService {
  async assertLeadAccess(pool: Pool, id: string, user: TenantUser) {
    if (isOwner(user)) return;
    if (!this.isValidUuid(id)) throw new BadRequestException('Invalid lead ID');
    const result = await pool.query('SELECT id FROM leads WHERE id = $1 AND assigned_to = $2 AND is_deleted = false', [id, user.id]);
    if (!result.rowCount) throw new ForbiddenException('You can only access leads assigned to you');
  }

  private isValidUuid(val: any): boolean {
    return typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
  }

  private toUuidOrNull(val: any): string | null {
    return this.isValidUuid(val) ? String(val).trim() : null;
  }

  private toDateOrNull(val: any): string | null {
    if (typeof val !== 'string') return null;
    const s = val.trim();
    if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : s;
  }

  private toTimeOrNull(val: any): string | null {
    if (typeof val !== 'string') return null;
    const s = val.trim();
    if (!s) return null;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return s;
    const ampm = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (ampm) {
      let h = parseInt(ampm[1], 10);
      const m = ampm[2];
      const period = ampm[3].toUpperCase();
      if (period === 'PM' && h < 12) h += 12;
      if (period === 'AM' && h === 12) h = 0;
      return `${String(h).padStart(2, '0')}:${m}`;
    }
    return null;
  }

  // Get all dynamic form options directly from database
  async getFormOptions(pool: Pool) {
    const branches = await pool.query(
      `SELECT id, name, code, city FROM branches WHERE is_active = true ORDER BY name ASC`,
    );
    const statuses = await pool.query(
      `SELECT id, name, color FROM lead_statuses ORDER BY sort_order ASC, name ASC`,
    );
    const campaigns = await pool.query(
      `SELECT id, name FROM campaigns WHERE is_active = true ORDER BY name ASC`,
    );
    const counselors = await pool.query(
      `SELECT id, name, email, role FROM users WHERE is_active = true ORDER BY name ASC`,
    );
    const receivedChannels = await pool.query(
      `SELECT id, name FROM lead_received_channels ORDER BY sort_order ASC`,
    );
    const leadSources = await pool.query(
      `SELECT id, name FROM lead_sources ORDER BY sort_order ASC, name ASC`,
    );
    const templates = await pool.query(
      `SELECT id, type, name, subject, body FROM templates WHERE is_active = true ORDER BY name ASC`,
    );
    const customFields = await pool.query(
      `SELECT 
        id, 
        field_name AS name, 
        field_label AS label, 
        field_type AS input_type, 
        options, 
        is_required AS required, 
        default_value, 
        sort_order 
       FROM custom_fields 
       WHERE is_active = true 
       ORDER BY sort_order ASC, created_at ASC`,
    );

    return {
      branches: branches.rows,
      statuses: statuses.rows,
      campaigns: campaigns.rows,
      counselors: counselors.rows,
      receivedChannels: receivedChannels.rows,
      leadSources: leadSources.rows,
      templates: templates.rows,
      customFields: customFields.rows,
    };
  }

  // Helper to extract clean digit phone number for comparison
  normalizePhoneDigits(phone: string | null | undefined): string {
    if (!phone) return '';
    return String(phone).replace(/\D/g, '');
  }

  // Find duplicate lead by phone number (matching exact or last 10 digits)
  async checkDuplicateLead(pool: Pool, phone: string, excludeLeadId?: string) {
    const rawDigits = this.normalizePhoneDigits(phone);
    if (!rawDigits || rawDigits.length < 5) return null;

    // Last 10 digits (to catch +91 / 0 prefix variations)
    const last10 = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;

    let sql = `
      SELECT id, lead_number, name, phone, email, created_at, is_deleted, assigned_to
      FROM leads
      WHERE is_deleted = false
        AND (
          phone = $1
          OR RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = $2
        )
    `;
    const params: any[] = [phone.trim(), last10];

    if (excludeLeadId && this.isValidUuid(excludeLeadId)) {
      sql += ` AND id != $3`;
      params.push(excludeLeadId);
    }

    sql += ` ORDER BY created_at DESC LIMIT 1`;

    const res = await pool.query(sql, params);
    return res.rows[0] || null;
  }

  // Create new lead with full fields & followup activity
  async createLead(pool: Pool, dto: CreateLeadDto, currentUserId: string) {
    const fullPhone = dto.country_code ? `${dto.country_code} ${dto.phone}`.trim() : dto.phone;

    // Check for duplicate phone
    if (fullPhone) {
      const existing = await this.checkDuplicateLead(pool, fullPhone);
      if (existing) {
        throw new BadRequestException(
          'A lead with this phone number already exists. Ask your administrator to check its assignment.'
        );
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const fullName = [dto.first_name, dto.middle_name, dto.last_name]
        .filter(Boolean)
        .join(' ')
        .trim();

      // If status_id is not UUID but status name or dto.lead_status was sent, resolve status_id
      let finalStatusId = dto.status_id || null;
      if (!finalStatusId && dto.lead_status) {
        const sRes = await client.query(`SELECT id FROM lead_statuses WHERE UPPER(name) = UPPER($1) LIMIT 1`, [dto.lead_status]);
        if (sRes.rows.length > 0) finalStatusId = sRes.rows[0].id;
      }
      if (!finalStatusId) {
        const defaultStatus = await client.query(`SELECT id FROM lead_statuses WHERE UPPER(name) = 'NEW' LIMIT 1`);
        if (defaultStatus.rows.length > 0) finalStatusId = defaultStatus.rows[0].id;
      }

      // Merge feedback / address / received channel into custom_data if present
      const receivedOnDate = this.toDateOrNull(dto.lead_received_on);
      const receivedChannel =
        dto.lead_received_on && !receivedOnDate ? String(dto.lead_received_on).trim() : undefined;

      const finalCustomData = {
        ...dto.custom_data,
        ...(dto.address ? { address: dto.address } : {}),
        ...(dto.feedback ? { feedback: dto.feedback } : {}),
        ...(receivedChannel ? { lead_received_channel: receivedChannel } : {}),
      };

      // Parameterized INSERT query - 100% SQL injection safe
      const insertSql = `
        INSERT INTO leads (
          name, first_name, middle_name, last_name, phone, email,
          branch_id, gender, date_of_birth, city, address, lead_received_on,
          status_id, lead_from, campaign_id, remark, refer_by,
          custom_data, next_followup_date, followup_time_from, followup_time_to,
          assigned_to, assigned_by, assigned_at, followup_remark, created_by, photo_url
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, COALESCE($12::timestamptz, NOW()),
          $13, $14, $15, $16, $17,
          $18, $19, $20, $21,
          $22, $23, CASE WHEN $22::uuid IS NOT NULL THEN NOW() ELSE NULL END, $24, $25, $26
        ) RETURNING id, lead_number, name, phone, email, created_at
      `;

      const fullPhone = dto.country_code ? `${dto.country_code} ${dto.phone}`.trim() : dto.phone;
      let safeAssignedTo = this.toUuidOrNull(dto.assigned_to);
      if (!safeAssignedTo) {
        const auto = await client.query("SELECT value FROM settings WHERE key='auto_assign_leads'");
        if ([true,'true'].includes(auto.rows[0]?.value)) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext('crm_auto_assign'))");
          const source = await client.query(`SELECT u.id FROM lead_sources s JOIN users u ON u.id=s.assigned_manager_id AND u.is_active=true WHERE s.name=$1 LIMIT 1`,[dto.lead_from || '']);
          const candidate = source.rowCount ? source : await client.query(`SELECT u.id FROM users u LEFT JOIN leads l ON l.assigned_to=u.id AND l.is_deleted=false
            WHERE u.is_active=true AND u.role IN ('agent','sales_executive','counselor','telecaller','manager') AND ($1::uuid IS NULL OR u.branch_id=$1)
            GROUP BY u.id ORDER BY COUNT(l.id),u.created_at,u.id LIMIT 1`,[this.toUuidOrNull(dto.branch_id)]);
          safeAssignedTo=candidate.rows[0]?.id || null;
        }
      }

      const params = [
        fullName,
        dto.first_name,
        dto.middle_name || null,
        dto.last_name || null,
        fullPhone,
        dto.email || null,
        this.toUuidOrNull(dto.branch_id),
        dto.gender || null,
        this.toDateOrNull(dto.date_of_birth),
        dto.city || null,
        dto.address || null,
        receivedOnDate,
        this.toUuidOrNull(finalStatusId),
        dto.lead_from || null,
        this.toUuidOrNull(dto.campaign_id),
        dto.remark || null,
        dto.refer_by || null,
        JSON.stringify(finalCustomData),
        this.toDateOrNull(dto.next_followup_date),
        this.toTimeOrNull(dto.followup_time_from),
        this.toTimeOrNull(dto.followup_time_to),
        safeAssignedTo,
        safeAssignedTo ? currentUserId : null,
        dto.followup_remark || null,
        currentUserId,
        dto.photo_url || null,
      ];

      const res = await client.query(insertSql, params);
      const newLead = res.rows[0];

      // If next followup date was provided, create a Task entry automatically
      if (dto.next_followup_date) {
        await client.query(
          `INSERT INTO tasks (
            entity_type, entity_id, title, description, due_date, assigned_to, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            'lead',
            newLead.id,
            `Follow-up call with ${newLead.name}`,
            dto.followup_remark || 'Scheduled followup from lead creation',
            dto.next_followup_date,
            safeAssignedTo || currentUserId,
            currentUserId,
          ],
        );
      }

      await client.query('COMMIT');
      return newLead;
    } catch (err: any) {
      await client.query('ROLLBACK');
      throw new BadRequestException(err.message || 'Failed to create lead');
    } finally {
      client.release();
    }
  }

  // Get paginated leads with all filters matching reference UI
  async getLeads(pool: Pool, query: any) {
    const page = Math.max(1, parseInt(query.page || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(query.limit || '10', 10)));
    const offset = (page - 1) * limit;

    const conditions: string[] = ['l.is_deleted = false'];
    const values: any[] = [];
    let paramIndex = 1;

    // Search by name, phone, email, or city
    if (query.search && query.search.trim()) {
      conditions.push(
        `(l.name ILIKE $${paramIndex} OR l.phone ILIKE $${paramIndex} OR l.email ILIKE $${paramIndex} OR l.city ILIKE $${paramIndex} OR l.lead_from ILIKE $${paramIndex})`,
      );
      values.push(`%${query.search.trim()}%`);
      paramIndex++;
    }

    // Status filter
    if (query.status_id && query.status_id !== 'all') {
      conditions.push(`l.status_id = $${paramIndex}`);
      values.push(query.status_id);
      paramIndex++;
    }

    // Manager / Assigned to filter
    if (query.manager_id && query.manager_id !== 'all') {
      conditions.push(`l.assigned_to = $${paramIndex}`);
      values.push(query.manager_id);
      paramIndex++;
    }

    // Start Date (created_at >= start_date)
    if (query.start_date) {
      conditions.push(`l.created_at >= $${paramIndex}::date`);
      values.push(query.start_date);
      paramIndex++;
    }

    // End Date (created_at <= end_date 23:59:59)
    if (query.end_date) {
      conditions.push(`l.created_at <= ($${paramIndex}::date + interval '1 day')`);
      values.push(query.end_date);
      paramIndex++;
    }

    // Updated On filter
    if (query.updated_on) {
      conditions.push(`l.updated_at::date = $${paramIndex}::date`);
      values.push(query.updated_on);
      paramIndex++;
    }

    // Follow-up Date filter (e.g. today's followups or specific followup date)
    if (query.followup_date) {
      conditions.push(`l.next_followup_date::date = $${paramIndex}::date`);
      values.push(query.followup_date);
      paramIndex++;
    } else if (query.has_followup === 'true' || query.has_followup === true) {
      conditions.push(`l.next_followup_date IS NOT NULL`);
    }

    // Birthday filter (by date MM-DD or specific full date)
    if (query.birthday_date) {
      conditions.push(`TO_CHAR(l.date_of_birth, 'MM-DD') = TO_CHAR($${paramIndex}::date, 'MM-DD')`);
      values.push(query.birthday_date);
      paramIndex++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Total count query
    const countSql = `SELECT COUNT(*) FROM leads l ${whereClause}`;
    const countRes = await pool.query(countSql, values);
    const totalRecords = parseInt(countRes.rows[0].count, 10);

    // Main records query with JOINs
    const querySql = `
      SELECT 
        l.id,
        l.lead_number,
        l.name,
        l.first_name,
        l.last_name,
        l.phone,
        l.email,
        l.city,
        l.address,
        l.date_of_birth,
        l.gender,
        l.campaign_id,
        l.custom_data,
        l.lead_from,
        l.remark,
        l.lead_received_on,
        l.created_at,
        l.updated_at,
        l.next_followup_date,
        l.followup_time_from,
        l.followup_time_to,
        l.followup_remark,
        l.photo_url,
        ls.name AS status_name,
        ls.color AS status_color,
        u.name AS assigned_to_name,
        u.id AS assigned_to_id,
        b.name AS branch_name
      FROM leads l
      LEFT JOIN lead_statuses ls ON l.status_id = ls.id
      LEFT JOIN users u ON l.assigned_to = u.id
      LEFT JOIN branches b ON l.branch_id = b.id
      ${whereClause}
      ORDER BY l.created_at DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    const recordsRes = await pool.query(querySql, [...values, limit, offset]);

    // Fetch up to 5 recent remarks for all fetched leads
    const leadIds = recordsRes.rows.map((r: any) => r.id);
    let remarksByLead: Record<string, any[]> = {};
    let remarksCountByLead: Record<string, number> = {};

    if (leadIds.length > 0) {
      const remarksRes = await pool.query(
        `SELECT id, lead_id, remark, created_by_name, created_at
         FROM lead_remarks
         WHERE lead_id = ANY($1::uuid[])
         ORDER BY created_at DESC`,
        [leadIds],
      );

      for (const rem of remarksRes.rows) {
        if (!remarksByLead[rem.lead_id]) {
          remarksByLead[rem.lead_id] = [];
          remarksCountByLead[rem.lead_id] = 0;
        }
        remarksCountByLead[rem.lead_id]++;
        if (remarksByLead[rem.lead_id].length < 5) {
          remarksByLead[rem.lead_id].push(rem);
        }
      }
    }

    const enhancedRecords = recordsRes.rows.map((r: any) => ({
      ...r,
      recent_remarks: remarksByLead[r.id] || [],
      total_remarks: remarksCountByLead[r.id] || 0,
      latest_remark: remarksByLead[r.id]?.[0] || null,
    }));

    return {
      records: enhancedRecords,
      pagination: {
        totalRecords,
        page,
        limit,
        totalPages: Math.ceil(totalRecords / limit) || 1,
      },
    };
  }

  // Delete lead (soft delete)
  async deleteLead(pool: Pool, leadId: string) {
    await pool.query(
      `UPDATE leads SET is_deleted = true, deleted_at = NOW() WHERE id = $1`,
      [leadId],
    );
    return { success: true };
  }

  // Bulk update leads (Set follow-up, Assign manager, or Delete all selected)
  async bulkUpdate(pool: Pool, body: any, currentUserId: string) {
    const { lead_ids, action, assigned_to, status_id, next_followup_date, followup_time_from, followup_remark } = body;
    if (!lead_ids || !Array.isArray(lead_ids) || lead_ids.length === 0) {
      throw new BadRequestException('No leads selected');
    }

    if (action === 'delete') {
      await pool.query(
        `UPDATE leads SET is_deleted = true, deleted_at = NOW() WHERE id = ANY($1::uuid[])`,
        [lead_ids],
      );
      return { success: true, count: lead_ids.length, message: `${lead_ids.length} lead(s) deleted successfully` };
    }

    if (action === 'assign' && assigned_to) {
      await pool.query(
        `UPDATE leads SET assigned_to = $1, assigned_by = $2, assigned_at = NOW(), updated_at = NOW() WHERE id = ANY($3::uuid[])`,
        [assigned_to, currentUserId, lead_ids],
      );
      return { success: true, count: lead_ids.length, message: `${lead_ids.length} lead(s) assigned successfully` };
    }

    if (action === 'followup' && next_followup_date) {
      await pool.query(
        `UPDATE leads SET 
          next_followup_date = $1, 
          followup_time_from = $2, 
          followup_remark = COALESCE($3, followup_remark),
          updated_at = NOW() 
        WHERE id = ANY($4::uuid[])`,
        [next_followup_date, followup_time_from || null, followup_remark || null, lead_ids],
      );
      return { success: true, count: lead_ids.length, message: `Follow-up set for ${lead_ids.length} lead(s)` };
    }

    if (action === 'status' && status_id) {
      await pool.query(
        `UPDATE leads SET status_id = $1, updated_at = NOW() WHERE id = ANY($2::uuid[])`,
        [status_id, lead_ids],
      );
      return { success: true, count: lead_ids.length, message: `Status updated for ${lead_ids.length} lead(s)` };
    }

    return { success: true, message: 'Updated' };
  }

  // Add new remark to a lead (Enter to save)
  async addRemark(pool: Pool, leadId: string, remark: string, user: any) {
    if (!remark || !remark.trim()) {
      throw new BadRequestException('Remark cannot be empty');
    }

    const ins = await pool.query(
      `INSERT INTO lead_remarks (lead_id, remark, created_by, created_by_name)
       VALUES ($1, $2, $3, $4)
       RETURNING id, lead_id, remark, created_by_name, created_at`,
      [leadId, remark.trim(), user.id, user.name || 'Admin'],
    );

    // Also update remark on lead table for quick access
    await pool.query(
      `UPDATE leads SET remark = $1, updated_at = NOW() WHERE id = $2`,
      [remark.trim(), leadId],
    );

    return ins.rows[0];
  }

  // Get full history of remarks for a lead (Read more popup)
  async getLeadRemarks(pool: Pool, leadId: string) {
    const res = await pool.query(
      `SELECT id, lead_id, remark, created_by_name, created_at
       FROM lead_remarks
       WHERE lead_id = $1
       ORDER BY created_at DESC`,
      [leadId],
    );
    return res.rows;
  }

  // Get single lead by ID for View Lead page
  async getLeadById(pool: Pool, leadId: string) {
    const res = await pool.query(
      `SELECT 
        l.*,
        ls.name AS status_name,
        ls.color AS status_color,
        u.name AS assigned_to_name,
        u.email AS assigned_to_email,
        b.name AS branch_name,
        c.name AS campaign_name
      FROM leads l
      LEFT JOIN lead_statuses ls ON l.status_id = ls.id
      LEFT JOIN users u ON l.assigned_to = u.id
      LEFT JOIN branches b ON l.branch_id = b.id
      LEFT JOIN campaigns c ON l.campaign_id = c.id
      WHERE l.id = $1 AND l.is_deleted = false`,
      [leadId],
    );

    if (res.rows.length === 0) {
      throw new BadRequestException('Lead not found');
    }

    const lead = res.rows[0];

    // Also fetch remarks history safely
    let remarksRows: any[] = [];
    try {
      const remarks = await pool.query(
        `SELECT id, remark, created_by_name, created_at
         FROM lead_remarks
         WHERE lead_id = $1
         ORDER BY created_at DESC`,
        [leadId],
      );
      remarksRows = remarks.rows;
    } catch {
      remarksRows = [];
    }

    // Also fetch activity history safely
    let historyRows: any[] = [];
    try {
      const history = await pool.query(
        `SELECT id, event_type, lead_status, event_date, data, updated_by_name, created_at
         FROM lead_activity_history
         WHERE lead_id = $1
         ORDER BY created_at DESC`,
        [leadId],
      );
      historyRows = history.rows;
    } catch {
      historyRows = [];
    }

    return {
      ...lead,
      remarks: remarksRows,
      history: historyRows,
    };
  }

  // Bulk import leads from CSV / Excel (No validation block, saves everything)
  async importLeads(pool: Pool, leads: any[], currentUserId: string) {
    if (!leads || !Array.isArray(leads) || leads.length === 0) {
      throw new BadRequestException('No leads provided to import');
    }
    if (leads.length > 5000) throw new BadRequestException('Import at most 5,000 leads per file');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Default status ID (NEW)
      const stRes = await client.query(`SELECT id FROM lead_statuses WHERE UPPER(name) = 'NEW' LIMIT 1`);
      const defaultStatusId = stRes.rows[0]?.id || null;

      let insertedCount = 0;

      for (const row of leads) {
        // Dynamic field extraction - supports any header names case-insensitively
        const getVal = (...keys: string[]) => {
          for (const k of keys) {
            for (const rk of Object.keys(row)) {
              if (rk.trim().toLowerCase() === k.trim().toLowerCase() && row[rk] !== undefined && row[rk] !== null && String(row[rk]).trim() !== '') {
                return String(row[rk]).trim();
              }
            }
          }
          return null;
        };

        const firstName = getVal('first_name', 'firstname', 'first name', 'name') || 'Lead';
        const middleName = getVal('middle_name', 'middlename', 'middle name') || null;
        const lastName = getVal('last_name', 'lastname', 'last name') || null;
        const phone = getVal('phone', 'mobile', 'mobile number', 'phone number', 'contact', 'contact number') || 'N/A';
        const email = getVal('email', 'email id', 'email address') || null;
        const city = getVal('city', 'location') || null;
        const address = getVal('address', 'full address') || null;
        const leadFrom = getVal('lead_from', 'lead from', 'source', 'lead source') || 'Bulk Import';
        const _leadReceivedOn = getVal('lead_received_on', 'lead received on', 'received on') || 'Excel Upload';
        const remark = getVal('remark', 'remarks', 'note', 'notes', 'comment') || null;
        const referBy = getVal('refer', 'refer by', 'referred by') || null;

        const fullName = [firstName, middleName, lastName].filter(Boolean).join(' ').trim() || 'Lead';

        // Check if phone already exists to avoid importing duplicates
        if (phone && phone !== 'N/A') {
          const dup = await this.checkDuplicateLead(client as any, phone);
          if (dup) {
            // Skip duplicate row
            continue;
          }
        }

        const insertSql = `
          INSERT INTO leads (
            name, first_name, middle_name, last_name, phone, email,
            city, address, lead_from, remark, refer_by, status_id,
            custom_data, created_by, lead_received_on, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12,
            $13, $14, NOW(), NOW(), NOW()
          ) RETURNING id
        `;

        // Store entire raw row into custom_data so NO fields are lost
        const customDataJson = JSON.stringify(row);

        const res = await client.query(insertSql, [
          fullName,
          firstName,
          middleName,
          lastName,
          phone,
          email,
          city,
          address,
          leadFrom,
          remark,
          referBy,
          defaultStatusId,
          customDataJson,
          currentUserId,
        ]);

        if (remark && res.rows[0]) {
          await client.query(
            `INSERT INTO lead_remarks (lead_id, remark, created_by, created_by_name)
             VALUES ($1, $2, $3, $4)`,
            [res.rows[0].id, remark, currentUserId, 'Bulk Import'],
          );
        }

        insertedCount++;
      }

      await client.query('COMMIT');
      return {
        success: true,
        count: insertedCount,
        message: `${insertedCount} lead(s) imported successfully`,
      };
    } catch (err: any) {
      await client.query('ROLLBACK');
      throw new BadRequestException(err.message || 'Failed to import leads');
    } finally {
      client.release();
    }
  }

  // Update lead details from Edit Lead modal
  async updateLead(pool: Pool, leadId: string, body: any, user: any) {
    if (!this.isValidUuid(leadId)) {
      throw new BadRequestException('Invalid lead ID');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const currentRes = await client.query(
        'SELECT * FROM leads WHERE id = $1 AND is_deleted = false',
        [leadId],
      );
      if (currentRes.rows.length === 0) {
        throw new BadRequestException('Lead not found');
      }
      const old = currentRes.rows[0];

      const hasProp = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
      const pickStr = (k: string, prev: string | null) =>
        hasProp(k) ? (typeof body[k] === 'string' ? body[k].trim() || null : body[k] || null) : prev;

      const firstName = pickStr('first_name', old.first_name);
      const middleName = pickStr('middle_name', old.middle_name);
      const lastName = pickStr('last_name', old.last_name);

      const fullName =
        hasProp('first_name') || hasProp('middle_name') || hasProp('last_name')
          ? [firstName, middleName, lastName].filter(Boolean).join(' ').trim() || old.name
          : hasProp('name')
            ? String(body.name || '').trim() || old.name
            : old.name;

      // Handle lead_received_on safely: valid dates update timestamp column; channel strings go into custom_data
      const receivedOnDate = hasProp('lead_received_on') ? this.toDateOrNull(body.lead_received_on) : null;
      const receivedChannel =
        hasProp('lead_received_on') && !receivedOnDate && typeof body.lead_received_on === 'string' && body.lead_received_on.trim()
          ? body.lead_received_on.trim()
          : undefined;

      const finalCustomData: Record<string, any> = {
        ...old.custom_data,
        ...(body.custom_data && typeof body.custom_data === 'object' ? body.custom_data : {}),
      };
      if (receivedChannel !== undefined) {
        finalCustomData.lead_received_channel = receivedChannel;
      }
      if (hasProp('address')) {
        finalCustomData.address = body.address || '';
      }
      if (hasProp('feedback')) {
        finalCustomData.feedback = body.feedback || '';
      }
      if (hasProp('appointment_date')) {
        finalCustomData.appointment_date = body.appointment_date || '';
      }
      if (hasProp('service_type')) {
        finalCustomData.service_type = body.service_type || '';
      }

      const finalStatusId = hasProp('status_id')
        ? this.toUuidOrNull(body.status_id) || old.status_id
        : old.status_id;

      const finalBranchId = hasProp('branch_id') ? this.toUuidOrNull(body.branch_id) : old.branch_id;
      const finalCampaignId = hasProp('campaign_id') ? this.toUuidOrNull(body.campaign_id) : old.campaign_id;
      const finalAssignedTo = hasProp('assigned_to') ? this.toUuidOrNull(body.assigned_to) : old.assigned_to;

      const finalDob = hasProp('date_of_birth') ? this.toDateOrNull(body.date_of_birth) : old.date_of_birth;
      const finalNextFollowup = hasProp('next_followup_date')
        ? this.toDateOrNull(body.next_followup_date)
        : old.next_followup_date;
      const finalTimeFrom = hasProp('followup_time_from')
        ? this.toTimeOrNull(body.followup_time_from)
        : old.followup_time_from;
      const finalTimeTo = hasProp('followup_time_to')
        ? this.toTimeOrNull(body.followup_time_to)
        : old.followup_time_to;

      const finalPhotoUrl =
        hasProp('photo_url') ? (typeof body.photo_url === 'string' ? body.photo_url.trim() || null : null) : old.photo_url;

      const assignedChanged = finalAssignedTo && finalAssignedTo !== old.assigned_to;

      const updateSql = `
        UPDATE leads SET
          name = $1,
          first_name = $2,
          middle_name = $3,
          last_name = $4,
          phone = $5,
          email = $6,
          branch_id = $7,
          gender = $8,
          date_of_birth = $9,
          city = $10,
          address = $11,
          lead_received_on = COALESCE($12::timestamptz, lead_received_on),
          status_id = $13,
          lead_from = $14,
          campaign_id = $15,
          remark = $16,
          refer_by = $17,
          custom_data = $18,
          next_followup_date = $19,
          followup_time_from = $20,
          followup_time_to = $21,
          assigned_to = $22,
          assigned_by = CASE WHEN $23::boolean THEN $24::uuid ELSE assigned_by END,
          assigned_at = CASE WHEN $23::boolean THEN NOW() ELSE assigned_at END,
          followup_remark = $25,
          photo_url = $26,
          updated_at = NOW()
        WHERE id = $27
        RETURNING *
      `;

      const finalPhone = pickStr('phone', old.phone) || old.phone;

      // Duplicate phone check on update (if phone changed)
      if (finalPhone && finalPhone !== old.phone) {
        const existing = await this.checkDuplicateLead(pool, finalPhone, leadId);
        if (existing) {
          throw new BadRequestException(
            `Another lead already exists with this phone number (${existing.phone}) as "${existing.name}" (Lead #${existing.lead_number}).`
          );
        }
      }

      const finalCity = pickStr('city', old.city);
      const finalLeadFrom = pickStr('lead_from', old.lead_from);
      const finalRemark = pickStr('remark', old.remark);

      const params = [
        fullName,
        firstName,
        middleName,
        lastName,
        finalPhone,
        pickStr('email', old.email),
        finalBranchId,
        pickStr('gender', old.gender),
        finalDob,
        finalCity,
        pickStr('address', old.address),
        receivedOnDate,
        finalStatusId,
        finalLeadFrom,
        finalCampaignId,
        finalRemark,
        pickStr('refer_by', old.refer_by),
        JSON.stringify(finalCustomData),
        finalNextFollowup,
        finalTimeFrom,
        finalTimeTo,
        finalAssignedTo,
        Boolean(assignedChanged),
        this.toUuidOrNull(user?.id),
        pickStr('followup_remark', old.followup_remark),
        finalPhotoUrl,
        leadId,
      ];

      const updateRes = await client.query(updateSql, params);

      // Record Activity History
      let statusName = 'UPDATED';
      if (finalStatusId) {
        const statusRes = await client.query('SELECT name FROM lead_statuses WHERE id = $1', [finalStatusId]);
        statusName = statusRes.rows[0]?.name || 'UPDATED';
      }

      const historyData = {
        'Lead Status': statusName,
        'Phone Number': finalPhone,
        'Name': fullName,
        'City': finalCity || 'N/A',
        'Remark': finalRemark || '',
        'Assigned To': user?.name || 'Admin',
        'Lead From': finalLeadFrom || 'N/A',
      };

      {
        await client.query(
          `INSERT INTO lead_activity_history (
            lead_id, event_type, lead_status, data, updated_by_name
          ) VALUES ($1, $2, $3, $4, $5)`,
          [leadId, 'Lead Updated', statusName, JSON.stringify(historyData), user?.name || 'Admin'],
        );
      }

      // If remark changed, also add to remarks table safely
      if (finalRemark && finalRemark !== old.remark) {
        {
          await client.query(
            `INSERT INTO lead_remarks (lead_id, remark, created_by, created_by_name)
             VALUES ($1, $2, $3, $4)`,
            [leadId, finalRemark, this.toUuidOrNull(user?.id), user?.name || 'Admin'],
          );
        }
      }

      await client.query('COMMIT');
      return updateRes.rows[0];
    } catch (err: any) {
      await client.query('ROLLBACK');
      throw new BadRequestException(err.message || 'Failed to update lead');
    } finally {
      client.release();
    }
  }

  // GET /api/leads/dashboard-metrics - Real-time Database Dashboard Metrics & Charts
  async getDashboardMetrics(pool: Pool, filters?: {
    startDate?: string;
    endDate?: string;
    managerId?: string;
    statusId?: string;
    branchId?: string;
    source?: string;
    velocityDays?: string;
    velocityManagerId?: string;
    velocityStatusId?: string;
    sourceTimeframe?: string;
    sourceManagerId?: string;
    funnelSource?: string;
    funnelManagerId?: string;
    funnelTimeframe?: string;
    recentStatusId?: string;
    recentSource?: string;
    performersTimeframe?: string;
    performersRole?: string;
  }, restrictedUserId?: string) {
    // Helper to calculate date ranges for presets
    const getRange = (timeframe?: string) => {
      if (!timeframe || timeframe === 'all') return { start: null, end: null };
      const now = new Date();
      const fmt = (d: Date) => d.toISOString().split('T')[0];
      if (timeframe === 'today') {
        const t = fmt(now);
        return { start: t, end: t };
      }
      if (timeframe === '7days') {
        const d = new Date();
        d.setDate(d.getDate() - 6);
        return { start: fmt(d), end: fmt(now) };
      }
      if (timeframe === '14days') {
        const d = new Date();
        d.setDate(d.getDate() - 13);
        return { start: fmt(d), end: fmt(now) };
      }
      if (timeframe === '30days') {
        const d = new Date();
        d.setDate(d.getDate() - 29);
        return { start: fmt(d), end: fmt(now) };
      }
      if (timeframe === '90days') {
        const d = new Date();
        d.setDate(d.getDate() - 89);
        return { start: fmt(d), end: fmt(now) };
      }
      if (timeframe === 'this_month') {
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        return { start: fmt(startOfMonth), end: fmt(now) };
      }
      return { start: null, end: null };
    };

    // Helper to build parameterized WHERE clause for any slice
    const buildLeadWhere = (opts: {
      startDate?: string | null;
      endDate?: string | null;
      managerId?: string;
      statusId?: string;
      branchId?: string;
      source?: string;
    }) => {
      const clauses: string[] = ['l.is_deleted = false'];
      const p: any[] = [];
      let idx = 1;
      if (restrictedUserId) { clauses.push(`l.assigned_to = $${idx++}`); p.push(restrictedUserId); }

      if (opts.startDate) {
        clauses.push(`l.created_at >= $${idx++}`);
        p.push(`${opts.startDate} 00:00:00`);
      }
      if (opts.endDate) {
        clauses.push(`l.created_at <= $${idx++}`);
        p.push(`${opts.endDate} 23:59:59`);
      }
      if (opts.managerId) {
        clauses.push(`l.assigned_to = $${idx++}`);
        p.push(opts.managerId);
      }
      if (opts.statusId) {
        clauses.push(`l.status_id = $${idx++}`);
        p.push(opts.statusId);
      }
      if (opts.branchId) {
        clauses.push(`l.branch_id = $${idx++}`);
        p.push(opts.branchId);
      }
      if (opts.source) {
        clauses.push(`l.lead_from ILIKE $${idx++}`);
        p.push(`%${opts.source}%`);
      }

      return { sql: clauses.join(' AND '), params: p };
    };

    // Global filters applied to top cards & KPIs
    const globalWhere = buildLeadWhere({
      startDate: filters?.startDate,
      endDate: filters?.endDate,
      managerId: filters?.managerId,
      statusId: filters?.statusId,
      branchId: filters?.branchId,
      source: filters?.source,
    });

    // 1. Total Leads matching filter
    const totalLeadsRes = await pool.query(
      `SELECT count(*) FROM leads l WHERE ${globalWhere.sql}`,
      globalWhere.params,
    );
    const totalLeads = parseInt(totalLeadsRes.rows[0]?.count || '0', 10);

    // 2. Today Followups
    const todayFollowupsRes = await pool.query(
      `SELECT count(*) FROM leads l WHERE DATE(l.next_followup_date) = CURRENT_DATE AND l.is_deleted = false AND ($1::uuid IS NULL OR l.assigned_to=$1)`, [restrictedUserId || null],
    );
    const todayFollowup = parseInt(todayFollowupsRes.rows[0]?.count || '0', 10);

    // 3. All Followups (pending future or overdue)
    const allFollowupsRes = await pool.query(
      `SELECT count(*) FROM leads l WHERE l.next_followup_date IS NOT NULL AND l.is_deleted = false AND ($1::uuid IS NULL OR l.assigned_to=$1)`, [restrictedUserId || null],
    );
    const allFollowup = parseInt(allFollowupsRes.rows[0]?.count || '0', 10);

    // 4. Today Birthdays
    const todayBirthdaysRes = await pool.query(
      `SELECT count(*) FROM leads l 
       WHERE l.date_of_birth IS NOT NULL 
         AND EXTRACT(MONTH FROM l.date_of_birth) = EXTRACT(MONTH FROM CURRENT_DATE) 
         AND EXTRACT(DAY FROM l.date_of_birth) = EXTRACT(DAY FROM CURRENT_DATE)
         AND l.is_deleted = false AND ($1::uuid IS NULL OR l.assigned_to=$1)`, [restrictedUserId || null],
    );
    const todayBirthday = parseInt(todayBirthdaysRes.rows[0]?.count || '0', 10);

    // 4b. Total Active Branches
    const branchesRes = await pool.query(`SELECT count(*) FROM branches WHERE is_active = true`);
    const totalBranches = parseInt(branchesRes.rows[0]?.count || '0', 10);

    // 4c. Total Counselors / Agents
    const counselorsRes = await pool.query(`SELECT count(*) FROM users WHERE is_active = true AND ($1::uuid IS NULL OR id=$1)`, [restrictedUserId || null]);
    const totalCounselors = parseInt(counselorsRes.rows[0]?.count || '0', 10);

    // 5. Total IVR Calls & durations (Safe fallback)
    let callStats = { total_calls: 0, incoming_calls: 0, outgoing_calls: 0, total_duration_seconds: 0 };
    try {
      const callsRes = await pool.query(`
        SELECT 
          COUNT(*) AS total_calls,
          COUNT(*) FILTER (WHERE call_type = 'incoming') AS incoming_calls,
          COUNT(*) FILTER (WHERE call_type = 'outgoing') AS outgoing_calls,
          COALESCE(SUM(NULLIF(regexp_replace(call_duration, '[^0-9]', '', 'g'), '')::int), 0) AS total_duration_seconds
        FROM ivr_calls WHERE ($1::uuid IS NULL OR lead_id IN (SELECT id FROM leads WHERE assigned_to=$1))
      `,[restrictedUserId || null]);
      if (callsRes.rows[0]) {
        callStats = callsRes.rows[0];
      }
    } catch {
      // Graceful fallback if table is empty or uninitialized
    }

    // =========================================================================
    // 6. Lead Flow Trend (Graph 1: Leads Inflow Velocity with dynamic filters)
    // =========================================================================
    const vDays = parseInt(filters?.velocityDays || '7', 10) || 7;
    let trendStart = filters?.startDate;
    let trendEnd = filters?.endDate;

    if (!trendStart || !trendEnd) {
      const now = new Date();
      const past = new Date();
      past.setDate(now.getDate() - (vDays - 1));
      trendStart = past.toISOString().split('T')[0];
      trendEnd = now.toISOString().split('T')[0];
    }

    const trendManager = restrictedUserId || filters?.velocityManagerId || filters?.managerId;
    const trendStatus = filters?.velocityStatusId || filters?.statusId;
    const trendBranch = filters?.branchId;
    const trendSource = filters?.source;

    const trendLeadFilters: string[] = [];
    const trendParams: any[] = [trendStart, trendEnd];
    let tIdx = 3;

    if (trendManager) {
      trendLeadFilters.push(`AND l.assigned_to = $${tIdx++}`);
      trendParams.push(trendManager);
    }
    if (trendStatus) {
      trendLeadFilters.push(`AND l.status_id = $${tIdx++}`);
      trendParams.push(trendStatus);
    }
    if (trendBranch) {
      trendLeadFilters.push(`AND l.branch_id = $${tIdx++}`);
      trendParams.push(trendBranch);
    }
    if (trendSource) {
      trendLeadFilters.push(`AND l.lead_from ILIKE $${tIdx++}`);
      trendParams.push(`%${trendSource}%`);
    }

    const trendSql = `
      WITH date_series AS (
        SELECT generate_series($1::date, $2::date, '1 day')::date AS day
      )
      SELECT 
        TO_CHAR(ds.day, 'DD/MM') AS date,
        COUNT(l.id) AS leads
      FROM date_series ds
      LEFT JOIN leads l ON DATE(l.created_at) = ds.day AND l.is_deleted = false ${trendLeadFilters.join(' ')}
      GROUP BY ds.day
      ORDER BY ds.day ASC
    `;
    const trendRes = await pool.query(trendSql, trendParams);

    // =========================================================================
    // 7. Lead Sources Distribution (Graph 2: Lead Source Attribution Donut)
    // =========================================================================
    const srcRange = getRange(filters?.sourceTimeframe);
    const srcWhere = buildLeadWhere({
      startDate: srcRange.start || filters?.startDate,
      endDate: srcRange.end || filters?.endDate,
      managerId: filters?.sourceManagerId || filters?.managerId,
      statusId: filters?.statusId,
      branchId: filters?.branchId,
      source: filters?.source,
    });

    const sourcesRes = await pool.query(`
      SELECT 
        COALESCE(NULLIF(TRIM(l.lead_from), ''), 'Direct') AS name,
        COUNT(l.id) AS value
      FROM leads l
      WHERE ${srcWhere.sql}
      GROUP BY COALESCE(NULLIF(TRIM(l.lead_from), ''), 'Direct')
      ORDER BY value DESC
      LIMIT 8
    `, srcWhere.params);

    const sourcePalette = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#14b8a6', '#6366f1'];
    const leadSources = sourcesRes.rows.map((r, i) => ({
      name: r.name,
      value: parseInt(r.value, 10),
      color: sourcePalette[i % sourcePalette.length],
    }));

    // =========================================================================
    // 8. Conversion Pipeline Funnel (Graph 3: Pipeline Stage Conversion Bar)
    // =========================================================================
    const fnlRange = getRange(filters?.funnelTimeframe);
    const fnlWhere = buildLeadWhere({
      startDate: fnlRange.start || filters?.startDate,
      endDate: fnlRange.end || filters?.endDate,
      managerId: filters?.funnelManagerId || filters?.managerId,
      branchId: filters?.branchId,
      source: filters?.funnelSource || filters?.source,
    });

    const funnelRes = await pool.query(`
      SELECT 
        COALESCE(ls.name, 'Unassigned') AS stage,
        COALESCE(ls.color, '#003884') AS color,
        COUNT(l.id) AS count
      FROM leads l
      LEFT JOIN lead_statuses ls ON ls.id = l.status_id
      WHERE ${fnlWhere.sql}
      GROUP BY COALESCE(ls.name, 'Unassigned'), COALESCE(ls.color, '#003884'), ls.sort_order
      ORDER BY COALESCE(ls.sort_order, 99) ASC, count DESC
    `, fnlWhere.params);

    const funnel = funnelRes.rows.map((r) => ({
      stage: r.stage,
      count: parseInt(r.count, 10),
      color: r.color || '#003884',
    }));

    // =========================================================================
    // 9. Recent Leads list (Recent Inquiries with status/source filter)
    // =========================================================================
    const rcntWhere = buildLeadWhere({
      startDate: filters?.startDate,
      endDate: filters?.endDate,
      managerId: filters?.managerId,
      statusId: filters?.recentStatusId || filters?.statusId,
      branchId: filters?.branchId,
      source: filters?.recentSource || filters?.source,
    });

    const recentLeadsRes = await pool.query(`
      SELECT 
        l.id,
        l.lead_number,
        l.name,
        l.phone,
        l.email,
        l.city,
        l.lead_from,
        l.created_at,
        l.photo_url,
        ls.name AS status_name,
        ls.color AS status_color,
        u.name AS counselor_name
      FROM leads l
      LEFT JOIN lead_statuses ls ON ls.id = l.status_id
      LEFT JOIN users u ON u.id = l.assigned_to
      WHERE ${rcntWhere.sql}
      ORDER BY l.created_at DESC
      LIMIT 6
    `, rcntWhere.params);

    // =========================================================================
    // 10. Top Sales Team Performers (Team Allocation with timeframe/role filter)
    // =========================================================================
    const perfRange = getRange(filters?.performersTimeframe);
    const perfLeadClauses: string[] = [];
    const perfParams: any[] = [];
    let pfIdx = 1;

    const pStart = perfRange.start || filters?.startDate;
    const pEnd = perfRange.end || filters?.endDate;

    if (pStart) {
      perfLeadClauses.push(`AND l.created_at >= $${pfIdx++}`);
      perfParams.push(`${pStart} 00:00:00`);
    }
    if (pEnd) {
      perfLeadClauses.push(`AND l.created_at <= $${pfIdx++}`);
      perfParams.push(`${pEnd} 23:59:59`);
    }
    if (filters?.statusId) {
      perfLeadClauses.push(`AND l.status_id = $${pfIdx++}`);
      perfParams.push(filters.statusId);
    }
    if (filters?.branchId) {
      perfLeadClauses.push(`AND l.branch_id = $${pfIdx++}`);
      perfParams.push(filters.branchId);
    }

    let perfRoleClause = '';
    if (filters?.performersRole) {
      perfRoleClause = `AND u.role = $${pfIdx++}`;
      perfParams.push(filters.performersRole);
    }

    if (restrictedUserId) { perfRoleClause += ` AND u.id=$${pfIdx++}`; perfParams.push(restrictedUserId); }
    const performersRes = await pool.query(`
      SELECT 
        u.id,
        u.name,
        u.role,
        COUNT(DISTINCT l.id) AS leads_handled
      FROM users u
      LEFT JOIN leads l ON l.assigned_to = u.id AND l.is_deleted = false ${perfLeadClauses.join(' ')}
      WHERE u.is_active = true ${perfRoleClause}
      GROUP BY u.id, u.name, u.role
      ORDER BY leads_handled DESC
      LIMIT 5
    `, perfParams);

    return {
      metrics: {
        totalLeads,
        todayFollowup,
        allFollowup,
        todayBirthday,
        totalBranches,
        totalCounselors,
        totalCalls: Number(callStats?.total_calls || 0),
        incomingCalls: Number(callStats?.incoming_calls || 0),
        outgoingCalls: Number(callStats?.outgoing_calls || 0),
        totalDurationSeconds: Number(callStats?.total_duration_seconds || 0),
      },
      chartData: trendRes.rows.map(r => ({ date: r.date, leads: parseInt(r.leads, 10) })),
      leadSourceData: leadSources.length > 0 ? leadSources : [{ name: 'Direct', value: 0, color: '#3b82f6' }],
      funnelData: funnel,
      recentLeads: recentLeadsRes.rows,
      performers: performersRes.rows.map(p => ({
        id: p.id,
        name: p.name,
        role: p.role,
        leads: parseInt(p.leads_handled, 10),
        calls: parseInt(p.calls_count, 10),
      })),
    };
  }
}
