import {queueDocumentMail} from './document-mail';
import {permitted} from '../../common/security/role-permissions';
import { assertAssignment,isOwner,TenantUser } from '../../common/security/access-policy';
import { ForbiddenException,NotFoundException } from '@nestjs/common';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FinanceService } from './finance.service';
import { JwtGuard } from '../../common/guards/jwt.guard';
import { CurrentDb } from '../../common/decorators/current-db.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Pool } from 'pg';

@Controller('finance')
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  private async access(pool:Pool,kind:'quotations'|'invoices',id:string,user:TenantUser){
    const row=(await pool.query(`SELECT d.id FROM ${kind} d LEFT JOIN leads l ON l.id=d.lead_id WHERE d.id=$1 AND d.is_deleted=false AND ($2::boolean OR crm_in_scope($3,COALESCE(d.assigned_to,l.assigned_to,d.created_by)))`,[id,isOwner(user),user.id])).rows[0];
    if(!row)throw new ForbiddenException('Document is outside your assigned team');
  }
  private async prepare(pool:Pool,user:TenantUser,body:any){
    if(body.lead_id){const lead=(await pool.query('SELECT assigned_to FROM leads WHERE id=$1 AND is_deleted=false AND ($2::boolean OR crm_in_scope($3,assigned_to))',[body.lead_id,isOwner(user),user.id])).rows[0];if(!lead)throw new ForbiddenException('Lead is outside your assigned team');body.assigned_to=body.assigned_to || lead.assigned_to || user.id;}
    else body.assigned_to=body.assigned_to || user.id;
    await assertAssignment(pool,user,body.assigned_to);
  }
  @Patch(':kind/:id/assign') @UseGuards(JwtGuard)
  async assign(@CurrentDb()pool:Pool,@CurrentUser()user:TenantUser,@Param('kind')kind:string,@Param('id')id:string,@Body('assigned_to')target:string){
    if(!['quotations','invoices'].includes(kind))throw new NotFoundException();
    if(!permitted(user,kind+'.assign'))throw new ForbiddenException('Only administrators and managers can reassign documents');
    await this.access(pool,kind as 'quotations'|'invoices',id,user);await assertAssignment(pool,user,target);
    await pool.query(`UPDATE ${kind} SET assigned_to=$1,updated_at=NOW() WHERE id=$2`,[target,id]);return {success:true};
  }
  @Post(':kind/:id/email') @UseGuards(JwtGuard)
  async emailDocument(@CurrentDb()pool:Pool,@CurrentUser()user:TenantUser,@Param('kind')kind:string,@Param('id')id:string){
    if(kind!=='quotations'&&kind!=='invoices')throw new NotFoundException();
    if(!permitted(user,kind+'.create'))throw new ForbiddenException('Document sending is not permitted');
    await this.access(pool,kind,id,user);
    const document=kind==='quotations'?await this.financeService.getQuotationById(pool,id):await this.financeService.getInvoiceById(pool,id);
    const data=await queueDocumentMail(pool,kind,document,'share:'+kind+':'+id+':'+document.client_email+':'+new Date(document.updated_at || document.created_at).toISOString());
    return {data,message:'Email queued. Delivery requires enabled workspace SMTP.'};
  }
  // ==========================================
  // PUBLIC ENDPOINTS (No login required)
  // Used by clients via shared web links
  // ==========================================

  // 1. Client views quotation via shared web link
  @Get('quotations/public/:token')
  async getPublicQuotation(@Param('token') token: string) {
    const result = await this.financeService.getPublicQuotation(token);
    return { success: true, data: result };
  }

  // 2. Client accepts quotation online
  @Post('quotations/public/:token/accept')
  async publicAcceptQuotation(
    @Param('token') token: string,
    @Body() body: { client_name: string; remarks?: string }
  ) {
    const result = await this.financeService.publicAcceptQuotation(token, body);
    return { success: true, data: result };
  }

  // 3. Client rejects quotation online
  @Post('quotations/public/:token/reject')
  async publicRejectQuotation(
    @Param('token') token: string,
    @Body() body: { reason?: string }
  ) {
    const result = await this.financeService.publicRejectQuotation(token, body?.reason);
    return { success: true, data: result };
  }

  // 4. Client views/prints invoice via shared link
  @Get('invoices/public/:token')
  async getPublicInvoice(@Param('token') token: string) {
    const result = await this.financeService.getPublicInvoice(token);
    return { success: true, data: result };
  }

  // ==========================================
  // PROTECTED CRM ENDPOINTS (Requires JWT)
  // ==========================================

  // QUOTATIONS

  @Get('quotations')
  @UseGuards(JwtGuard)
  async getQuotations(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: TenantUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('leadId') leadId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.financeService.getQuotations(pool, {
      actorId: isOwner(user) ? undefined : user.id,
      search,
      status,
      leadId,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
    return { success: true, data: result };
  }

  @Get('quotations/:id')
  @UseGuards(JwtGuard)
  async getQuotationById(@CurrentDb() pool: Pool, @Param('id') id: string, @CurrentUser() user:TenantUser) {
    await this.access(pool,'quotations',id,user);
    const result = await this.financeService.getQuotationById(pool, id);
    return { success: true, data: result };
  }

  @Post('quotations')
  @UseGuards(JwtGuard)
  async createQuotation(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: any,
    @Body() body: any
  ) {
    await this.prepare(pool,user,body);
    const result = await this.financeService.createQuotation(pool, user.id, body);
    return { success: true, data: result, message: 'Quotation created successfully' };
  }

  @Patch('quotations/:id')
  @UseGuards(JwtGuard)
  async updateQuotation(
    @CurrentUser() user: TenantUser,
    @CurrentDb() pool: Pool,
    @Param('id') id: string,
    @Body() body: any
  ) {
    await this.access(pool,'quotations',id,user);
    delete body.assigned_to;
    if(body.lead_id) await this.prepare(pool,user,body);
    const result = await this.financeService.updateQuotation(pool, id, body);
    return { success: true, data: result, message: 'Quotation updated successfully' };
  }

  @Delete('quotations/:id')
  @UseGuards(JwtGuard)
  async deleteQuotation(@CurrentDb() pool: Pool, @Param('id') id: string, @CurrentUser()user:TenantUser) {
    if(!permitted(user,'quotations.delete'))throw new ForbiddenException('Document deletion is not permitted');
    await this.access(pool,'quotations',id,user);
    const result = await this.financeService.deleteQuotation(pool, id);
    return { success: true, data: result };
  }

  @Post('quotations/:id/convert')
  @UseGuards(JwtGuard)
  async convertQuotationToInvoice(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: any,
    @Param('id') id: string
  ) {
    await this.access(pool,'quotations',id,user);
    const result = await this.financeService.convertQuotationToInvoice(pool, user.id, id);
    return { success: true, data: result };
  }

  // INVOICES

  @Get('invoices')
  @UseGuards(JwtGuard)
  async getInvoices(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: TenantUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('leadId') leadId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.financeService.getInvoices(pool, {
      actorId: isOwner(user) ? undefined : user.id,
      search,
      status,
      leadId,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
    return { success: true, data: result };
  }

  @Get('invoices/:id')
  @UseGuards(JwtGuard)
  async getInvoiceById(@CurrentDb() pool: Pool, @Param('id') id: string, @CurrentUser() user:TenantUser) {
    await this.access(pool,'invoices',id,user);
    const result = await this.financeService.getInvoiceById(pool, id);
    return { success: true, data: result };
  }

  @Post('invoices')
  @UseGuards(JwtGuard)
  async createInvoice(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: any,
    @Body() body: any
  ) {
    await this.prepare(pool,user,body);
    const result = await this.financeService.createInvoice(pool, user.id, body);
    return { success: true, data: result, message: 'Invoice created successfully' };
  }

  @Patch('invoices/:id/payment')
  @UseGuards(JwtGuard)
  async recordInvoicePayment(
    @CurrentDb() pool: Pool,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body: { amount: number; payment_mode: string; transaction_id?: string; notes?: string; idempotency_key?: string }
  ) {
    await this.access(pool,'invoices',id,user);
    const result = await this.financeService.recordInvoicePayment(pool, id, body, user.id);
    return { success: true, data: result, message: 'Payment recorded successfully' };
  }

  @Delete('invoices/:id')
  @UseGuards(JwtGuard)
  async deleteInvoice(@CurrentDb() pool: Pool, @Param('id') id: string, @CurrentUser()user:TenantUser) {
    if(!permitted(user,'invoices.delete'))throw new ForbiddenException('Document deletion is not permitted');
    await this.access(pool,'invoices',id,user);
    const result = await this.financeService.deleteInvoice(pool, id);
    return { success: true, data: result };
  }
}

