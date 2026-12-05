import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DbManagerService } from './database/db-manager.service';
import { RedisService } from './common/services/redis.service';

@Controller('health')
export class HealthController {
  constructor(private db: DbManagerService, private redis: RedisService) {}
  @Get('live')
  live() { return {status:'ok'}; }
  @Get('ready')
  async ready() {
    try { await Promise.all([this.db.getMasterPool().query('SELECT 1'),this.redis.ping()]); return {status:'ready'}; }
    catch { throw new ServiceUnavailableException('Required services are unavailable'); }
  }
}
