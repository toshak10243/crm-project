import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Pool } from 'pg';
import { JwtGuard } from '../../common/guards/jwt.guard';
import { CurrentDb } from '../../common/decorators/current-db.decorator';
import { IntegrationsService, PROVIDER_FIELDS } from './integrations.service';

@Controller('integrations')
@UseGuards(JwtGuard)
export class IntegrationsController {
  constructor(private readonly service: IntegrationsService) {}
  @Get()
  async list(@CurrentDb() pool: Pool) { return { data: await Promise.all(Object.keys(PROVIDER_FIELDS).map(type => this.service.get(pool, this.service.provider(type)))) }; }
  @Patch(':type')
  async save(@CurrentDb() pool: Pool, @Param('type') type: string, @Body() body: { enabled: boolean; config: Record<string, string> }) {
    return { data: await this.service.save(pool, this.service.provider(type), body), message: 'Integration settings saved' };
  }
  @Post(':type/test')
  async test(@CurrentDb() pool: Pool, @Param('type') type: string) { return { data: await this.service.test(pool, this.service.provider(type)) }; }
  @Post('whatsapp/send')
  async send(@CurrentDb() pool: Pool, @Body() body: Parameters<IntegrationsService['sendWhatsApp']>[1]) { return { data: await this.service.sendWhatsApp(pool, body) }; }
}
