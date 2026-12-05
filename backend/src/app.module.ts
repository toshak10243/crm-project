import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { HealthController } from './health.controller';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import envConfig from './config/env.config';
import { DatabaseModule } from './database/database.module';
import { SuperAdminModule } from './modules/super-admin/super-admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { LeadsModule } from './modules/leads/leads.module';
import { IvrModule } from './modules/ivr/ivr.module';
import { BranchesModule } from './modules/branches/branches.module';
import { FormFieldsModule } from './modules/form-fields/form-fields.module';
import { SettingsModule } from './modules/settings/settings.module';
import { WorkReportModule } from './modules/work-report/work-report.module';
import { WaDaddyModule } from './modules/wadaddy/wadaddy.module';
import { DigimailModule } from './modules/digimail/digimail.module';
import { FinanceModule } from './modules/finance/finance.module';

@Module({
  controllers: [HealthController],
  providers: [{provide: APP_GUARD,useClass:ThrottlerGuard}],
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [envConfig],
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ttl:60000,limit:120}]),
    IntegrationsModule,
    DatabaseModule,
    SuperAdminModule,
    AuthModule,
    UsersModule,
    LeadsModule,
    IvrModule,
    BranchesModule,
    FormFieldsModule,
    SettingsModule,
    WorkReportModule,
    WaDaddyModule,
    DigimailModule,
    FinanceModule,
  ],
})
export class AppModule {}
