import { Module } from '@nestjs/common';
import { ClawbotService } from './clawbot.service';
import { ImBindingStore } from './im-binding-store';
import { ImBindingsService } from './im-bindings.service';
import { ImController } from './im.controller';
import { ImDeliveryService } from './im-delivery.service';
import { ImMessageSender } from './im-message-sender';
import { IM_FETCH, ImProviderClient } from './im-provider-client';

@Module({
  controllers: [ImController],
  providers: [
    ImBindingStore,
    { provide: IM_FETCH, useValue: fetch },
    ImProviderClient,
    ClawbotService,
    ImMessageSender,
    ImDeliveryService,
    ImBindingsService,
  ],
  exports: [ImDeliveryService],
})
export class ImModule {}
