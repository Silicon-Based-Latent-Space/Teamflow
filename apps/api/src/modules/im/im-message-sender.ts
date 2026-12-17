import { Injectable } from '@nestjs/common';
import type { UserImBinding } from '@prisma/client';
import { ClawbotService } from './clawbot.service';
import { ImBindingStore } from './im-binding-store';
import { ImDeliveryError, ImProviderClient } from './im-provider-client';
import type { ClawbotImConfig, FeishuImConfig, QqImConfig, WecomImConfig } from './im-types';

@Injectable()
export class ImMessageSender {
  constructor(
    private readonly store: ImBindingStore,
    private readonly providers: ImProviderClient,
    private readonly clawbot: ClawbotService,
  ) {}

  async send(binding: UserImBinding, text: string): Promise<void> {
    switch (binding.provider) {
      case 'FEISHU':
        await this.providers.sendFeishu(this.store.decryptConfig<FeishuImConfig>(binding), text);
        return;
      case 'WECOM':
        await this.providers.sendWecom(this.store.decryptConfig<WecomImConfig>(binding), text);
        return;
      case 'QQ':
        await this.providers.sendQq(this.store.decryptConfig<QqImConfig>(binding), text);
        return;
      case 'WECHAT_CLAWBOT':
        await this.clawbot.sendMessage(
          binding,
          this.store.decryptConfig<ClawbotImConfig>(binding),
          text,
        );
        return;
      default:
        throw new ImDeliveryError('IM_DELIVERY_FAILED', '不支持的 IM 平台');
    }
  }
}
