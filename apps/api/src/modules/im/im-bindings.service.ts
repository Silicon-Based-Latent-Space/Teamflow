import { Injectable } from '@nestjs/common';
import type { ImBindingStatus, ImProvider, UserImBinding } from '@prisma/client';
import { IM_PROVIDERS } from '@teamflow/shared/enums';
import type {
  FeishuImConfigInput,
  QqImConfigInput,
  WecomImConfigInput,
} from '@teamflow/shared/schemas';
import { DomainError } from '../../common/domain-error';
import { ClawbotService } from './clawbot.service';
import { ImBindingStore } from './im-binding-store';
import { ImMessageSender } from './im-message-sender';
import { ImDeliveryError } from './im-provider-client';
import type { FeishuImConfig, QqImConfig, WecomImConfig } from './im-types';

export interface ImBindingDto {
  provider: ImProvider;
  enabled: boolean;
  status: ImBindingStatus;
  targetHint: string;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
  lastDeliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function toDto(binding: UserImBinding): ImBindingDto {
  return {
    provider: binding.provider,
    enabled: binding.enabled,
    status: binding.status,
    targetHint: binding.targetHint,
    lastErrorCode: binding.lastErrorCode,
    lastErrorAt: binding.lastErrorAt,
    lastDeliveredAt: binding.lastDeliveredAt,
    createdAt: binding.createdAt,
    updatedAt: binding.updatedAt,
  };
}

function deliveryDomainError(error: ImDeliveryError): DomainError {
  if (error.code === 'IM_CLAWBOT_NOT_ACTIVATED') {
    return new DomainError('IM_CLAWBOT_NOT_ACTIVATED', 422, error.message);
  }
  if (error.code === 'IM_CLAWBOT_TOKEN_EXPIRED') {
    return new DomainError('IM_CLAWBOT_TOKEN_EXPIRED', 409, error.message);
  }
  return new DomainError('IM_DELIVERY_FAILED', 502, error.message);
}

@Injectable()
export class ImBindingsService {
  constructor(
    private readonly store: ImBindingStore,
    private readonly sender: ImMessageSender,
    private readonly clawbot: ClawbotService,
  ) {}

  async list(userId: string): Promise<{ items: ImBindingDto[] }> {
    const rows = await this.store.findManyByUser(userId);
    const rank = new Map<ImProvider, number>(
      IM_PROVIDERS.map((provider, index) => [provider, index]),
    );
    const items = rows
      .slice()
      .sort((a, b) => (rank.get(a.provider) ?? 99) - (rank.get(b.provider) ?? 99))
      .map(toDto);
    return { items };
  }

  async upsertFeishu(userId: string, input: FeishuImConfigInput): Promise<ImBindingDto> {
    const config: FeishuImConfig = {
      webhookUrl: input.webhookUrl,
      ...(input.secret ? { secret: input.secret } : {}),
    };
    const row = await this.store.upsertConfig(userId, 'FEISHU', config, '飞书群机器人');
    return toDto(row);
  }

  async upsertWecom(userId: string, input: WecomImConfigInput): Promise<ImBindingDto> {
    const config: WecomImConfig = { webhookUrl: input.webhookUrl };
    const row = await this.store.upsertConfig(userId, 'WECOM', config, '企业微信群机器人');
    return toDto(row);
  }

  async upsertQq(userId: string, input: QqImConfigInput): Promise<ImBindingDto> {
    const config: QqImConfig = {
      appId: input.appId,
      appSecret: input.appSecret,
      targetType: input.targetType,
      targetId: input.targetId,
    };
    const hint = input.targetType === 'group' ? 'QQ 群机器人' : 'QQ 单聊机器人';
    const row = await this.store.upsertConfig(userId, 'QQ', config, hint);
    return toDto(row);
  }

  async setEnabled(userId: string, provider: ImProvider, enabled: boolean): Promise<ImBindingDto> {
    const binding = await this.requireBinding(userId, provider);
    if (enabled && provider === 'WECHAT_CLAWBOT' && binding.status === 'NEEDS_RELOGIN') {
      throw new DomainError(
        'IM_CLAWBOT_TOKEN_EXPIRED',
        409,
        '微信 ClawBot 凭证已失效，请重新扫码绑定',
      );
    }
    await this.store.updateFields(userId, provider, { enabled });
    if (provider === 'WECHAT_CLAWBOT') {
      if (enabled) this.clawbot.ensurePolling(userId);
      else this.clawbot.stopPolling(userId);
    }
    return toDto({ ...binding, enabled });
  }

  async remove(userId: string, provider: ImProvider): Promise<void> {
    const count = await this.store.delete(userId, provider);
    if (count === 0) throw new DomainError('NOT_FOUND', 404, 'IM 绑定不存在');
    if (provider === 'WECHAT_CLAWBOT') this.clawbot.stopPolling(userId);
  }

  async test(userId: string, provider: ImProvider): Promise<{ ok: true }> {
    const binding = await this.requireBinding(userId, provider);
    try {
      await this.sender.send(
        binding,
        '【TeamFlow】测试消息：你的 IM 机器人绑定已生效，后续通知会推送到这里。',
      );
    } catch (error) {
      if (error instanceof ImDeliveryError) {
        await this.store.markError(binding.id, error.code);
        throw deliveryDomainError(error);
      }
      throw error;
    }
    await this.store.markDelivered(binding.id);
    return { ok: true };
  }

  private async requireBinding(userId: string, provider: ImProvider): Promise<UserImBinding> {
    const binding = await this.store.find(userId, provider);
    if (!binding) throw new DomainError('NOT_FOUND', 404, 'IM 绑定不存在');
    return binding;
  }
}
