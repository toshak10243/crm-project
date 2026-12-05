import { Global, Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { WhatsAppWebhookController } from './whatsapp-webhook.controller';

import { LeadsModule } from '../leads/leads.module';
import { MetaLeadsController, MetaLeadsWorker } from './meta-leads.controller';

@Global()
@Module({ imports: [LeadsModule], controllers: [IntegrationsController, WhatsAppWebhookController, MetaLeadsController], providers: [IntegrationsService, MetaLeadsWorker], exports: [IntegrationsService] })
export class IntegrationsModule {}
