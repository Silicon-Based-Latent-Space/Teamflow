import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ImBindingStatus, ImProvider, Prisma, UserImBinding } from '@prisma/client';
import { decryptJson, encryptJson } from '../../common/secret-box';
import { PrismaService } from '../../prisma/prisma.service';
import { emptyClawbotState, isRecord } from './im-types';
import type { ClawbotImConfig, ClawbotImState, ImConfig } from './im-types';

@Injectable()
export class ImBindingStore {
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('JWT_SECRET');
  }

  find(userId: string, provider: ImProvider): Promise<UserImBinding | null> {
    return this.prisma.userImBinding.findUnique({
      where: { userId_provider: { userId, provider } },
    });
  }

  findManyByUser(userId: string): Promise<UserImBinding[]> {
    return this.prisma.userImBinding.findMany({ where: { userId } });
  }

  findEnabledByUser(userId: string): Promise<UserImBinding[]> {
    return this.prisma.userImBinding.findMany({ where: { userId, enabled: true } });
  }

  findEnabledClawbot(): Promise<UserImBinding[]> {
    return this.prisma.userImBinding.findMany({
      where: { provider: 'WECHAT_CLAWBOT', enabled: true, status: { not: 'NEEDS_RELOGIN' } },
    });
  }

  async upsertConfig(
    userId: string,
    provider: ImProvider,
    config: ImConfig,
    targetHint: string,
  ): Promise<UserImBinding> {
    const status: ImBindingStatus = 'ACTIVE';
    const data = {
      configCipher: encryptJson(config, this.secret),
      stateCipher: null,
      targetHint,
      enabled: true,
      status,
      lastErrorCode: null,
      lastErrorAt: null,
    };
    return this.prisma.userImBinding.upsert({
      where: { userId_provider: { userId, provider } },
      update: data,
      create: { userId, provider, ...data },
    });
  }

  async upsertClawbotConfig(
    userId: string,
    config: ClawbotImConfig,
    targetHint: string,
  ): Promise<UserImBinding> {
    const status: ImBindingStatus = 'PENDING_ACTIVATION';
    const data = {
      configCipher: encryptJson(config, this.secret),
      stateCipher: null,
      targetHint,
      enabled: true,
      status,
      lastErrorCode: null,
      lastErrorAt: null,
    };
    return this.prisma.userImBinding.upsert({
      where: { userId_provider: { userId, provider: 'WECHAT_CLAWBOT' } },
      update: data,
      create: { userId, provider: 'WECHAT_CLAWBOT', ...data },
    });
  }

  async updateFields(
    userId: string,
    provider: ImProvider,
    data: Prisma.UserImBindingUncheckedUpdateManyInput,
  ): Promise<void> {
    await this.prisma.userImBinding.updateMany({ where: { userId, provider }, data });
  }

  async updateState(userId: string, provider: ImProvider, state: ClawbotImState): Promise<void> {
    await this.prisma.userImBinding.updateMany({
      where: { userId, provider },
      data: { stateCipher: encryptJson(state, this.secret) },
    });
  }

  async delete(userId: string, provider: ImProvider): Promise<number> {
    const result = await this.prisma.userImBinding.deleteMany({ where: { userId, provider } });
    return result.count;
  }

  async markDelivered(id: string): Promise<void> {
    await this.prisma.userImBinding
      .update({
        where: { id },
        data: { lastDeliveredAt: new Date(), lastErrorCode: null, lastErrorAt: null },
      })
      .catch(() => undefined);
  }

  async markError(id: string, code: string): Promise<void> {
    await this.prisma.userImBinding
      .update({ where: { id }, data: { lastErrorCode: code, lastErrorAt: new Date() } })
      .catch(() => undefined);
  }

  decryptConfig<T extends ImConfig = ImConfig>(binding: UserImBinding): T {
    return decryptJson<T>(binding.configCipher, this.secret);
  }

  decryptState(binding: UserImBinding): ClawbotImState {
    if (!binding.stateCipher) return emptyClawbotState();
    try {
      const state = decryptJson<unknown>(binding.stateCipher, this.secret);
      if (!isRecord(state)) return emptyClawbotState();
      const contexts: Record<string, string> = {};
      if (isRecord(state.contexts)) {
        for (const [key, value] of Object.entries(state.contexts)) {
          if (typeof value === 'string' && value.length > 0) contexts[key] = value;
        }
      }
      return {
        getUpdatesBuf: typeof state.getUpdatesBuf === 'string' ? state.getUpdatesBuf : '',
        contexts,
        lastContact: typeof state.lastContact === 'string' ? state.lastContact : null,
      };
    } catch {
      return emptyClawbotState();
    }
  }
}
