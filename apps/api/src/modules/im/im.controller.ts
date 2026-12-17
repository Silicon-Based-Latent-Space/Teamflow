import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { imProviderFromSlug, type ImProvider } from '@teamflow/shared/enums';
import {
  feishuImConfigSchema,
  imBindingEnabledSchema,
  qqImConfigSchema,
  wechatClawbotVerifyCodeSchema,
  wecomImConfigSchema,
  type FeishuImConfigInput,
  type ImBindingEnabledInput,
  type QqImConfigInput,
  type WechatClawbotVerifyCodeInput,
  type WecomImConfigInput,
} from '@teamflow/shared/schemas';
import type { ZodSchema } from 'zod';
import type { AuthenticatedUser } from '../../common/auth.types';
import { CurrentUser } from '../../common/current-user.decorator';
import { DomainError } from '../../common/domain-error';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ClawbotService } from './clawbot.service';
import { ImBindingsService } from './im-bindings.service';

function requireProvider(slug: string): ImProvider {
  const provider = imProviderFromSlug(slug);
  if (!provider) throw new DomainError('VALIDATION_ERROR', 400, '不支持的 IM 平台');
  return provider;
}

function parseBody<T>(schema: ZodSchema<T>, value: unknown): T {
  return new ZodValidationPipe(schema).transform(value);
}

@Controller('users/me/im-bindings')
export class ImController {
  constructor(
    private readonly bindings: ImBindingsService,
    private readonly clawbot: ClawbotService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.bindings.list(user.id);
  }

  @Post('wechat-clawbot/qr')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  startClawbotQr(@CurrentUser() user: AuthenticatedUser) {
    return this.clawbot.startQrLogin(user.id);
  }

  @Get('wechat-clawbot/qr')
  clawbotQrStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.clawbot.getQrStatus(user.id);
  }

  @Post('wechat-clawbot/qr/verify-code')
  @HttpCode(200)
  submitClawbotVerifyCode(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(wechatClawbotVerifyCodeSchema))
    body: WechatClawbotVerifyCodeInput,
  ) {
    return this.clawbot.submitVerifyCode(user.id, body.verifyCode);
  }

  @Put(':provider')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  upsert(
    @CurrentUser() user: AuthenticatedUser,
    @Param('provider') slug: string,
    @Body() body: unknown,
  ) {
    const provider = requireProvider(slug);
    if (provider === 'FEISHU') {
      const input: FeishuImConfigInput = parseBody(feishuImConfigSchema, body);
      return this.bindings.upsertFeishu(user.id, input);
    }
    if (provider === 'WECOM') {
      const input: WecomImConfigInput = parseBody(wecomImConfigSchema, body);
      return this.bindings.upsertWecom(user.id, input);
    }
    if (provider === 'QQ') {
      const input: QqImConfigInput = parseBody(qqImConfigSchema, body);
      return this.bindings.upsertQq(user.id, input);
    }
    throw new DomainError('VALIDATION_ERROR', 400, '微信 ClawBot 需要通过扫码绑定');
  }

  @Patch(':provider')
  setEnabled(
    @CurrentUser() user: AuthenticatedUser,
    @Param('provider') slug: string,
    @Body(new ZodValidationPipe(imBindingEnabledSchema)) body: ImBindingEnabledInput,
  ) {
    return this.bindings.setEnabled(user.id, requireProvider(slug), body.enabled);
  }

  @Delete(':provider')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('provider') slug: string) {
    await this.bindings.remove(user.id, requireProvider(slug));
  }

  @Post(':provider/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  test(@CurrentUser() user: AuthenticatedUser, @Param('provider') slug: string) {
    return this.bindings.test(user.id, requireProvider(slug));
  }
}
