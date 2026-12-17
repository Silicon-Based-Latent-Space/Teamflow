import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../prisma/prisma.service';
import { ClawbotService } from './clawbot.service';
import { ImBindingStore } from './im-binding-store';
import { ImBindingsService } from './im-bindings.service';
import { ImController } from './im.controller';
import { ImDeliveryService } from './im-delivery.service';
import { ImMessageSender } from './im-message-sender';
import { ImModule } from './im.module';
import { ImProviderClient } from './im-provider-client';

const prismaFake = {
  userImBinding: { findMany: jest.fn().mockResolvedValue([]) },
};
const configFake = {
  getOrThrow: (key: string) =>
    key === 'JWT_SECRET' ? 'module-test-secret-0123456789abcdef' : undefined,
};

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: prismaFake },
    { provide: ConfigService, useValue: configFake },
  ],
  exports: [PrismaService, ConfigService],
})
class TestGlobalsModule {}

describe('ImModule wiring', () => {
  it('resolves every provider/controller and boots lifecycle hooks without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestGlobalsModule, ImModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();

    expect(moduleRef.get(ImController)).toBeInstanceOf(ImController);
    expect(moduleRef.get(ImBindingStore)).toBeInstanceOf(ImBindingStore);
    expect(moduleRef.get(ImProviderClient)).toBeInstanceOf(ImProviderClient);
    expect(moduleRef.get(ClawbotService)).toBeInstanceOf(ClawbotService);
    expect(moduleRef.get(ImMessageSender)).toBeInstanceOf(ImMessageSender);
    expect(moduleRef.get(ImDeliveryService)).toBeInstanceOf(ImDeliveryService);
    expect(moduleRef.get(ImBindingsService)).toBeInstanceOf(ImBindingsService);
    expect(prismaFake.userImBinding.findMany).toHaveBeenCalled();

    await app.close();
  });
});
