import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { HealthController } from '../src/health.controller';
import { DbManagerService } from '../src/database/db-manager.service';
import { RedisService } from '../src/common/services/redis.service';

describe('Health endpoints (e2e)', () => {
  let app: INestApplication<App>;
  const query = jest.fn();
  const ping = jest.fn();

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {provide:DbManagerService,useValue:{getMasterPool:()=>({query})}},
        {provide:RedisService,useValue:{ping}},
      ],
    }).compile();
    query.mockReset().mockResolvedValue({rows:[{value:1}]});
    ping.mockReset().mockResolvedValue('PONG');
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  it('reports liveness without opening database connections', () => {
    return request(app.getHttpServer())
      .get('/api/health/live')
      .expect(200)
      .expect({status:'ok'});
  });

  it('reports readiness when required services respond',()=>request(app.getHttpServer()).get('/api/health/ready').expect(200).expect({status:'ready'}));
  it('fails readiness when PostgreSQL is unavailable',async()=>{query.mockRejectedValueOnce(new Error('private connection details'));const result=await request(app.getHttpServer()).get('/api/health/ready').expect(503);expect(JSON.stringify(result.body)).not.toContain('private connection details');});
  it('fails readiness when Redis is unavailable',async()=>{ping.mockRejectedValueOnce(new Error('Redis unavailable'));await request(app.getHttpServer()).get('/api/health/ready').expect(503);});

  afterEach(async () => {
    await app.close();
  });
});
