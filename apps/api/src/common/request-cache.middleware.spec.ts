import {
  Controller,
  Get,
  Injectable,
  Module,
  Req,
  type CanActivate,
  type ExecutionContext,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { getRequestCache, memoizeRequest } from './request-cache';
import { RequestCacheMiddleware } from './request-cache.middleware';

interface ProbeResponse {
  value: string | null;
  sameCacheInstance: boolean;
}

@Injectable()
class ProbeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ cachePresentInGuard?: boolean }>();
    req.cachePresentInGuard = getRequestCache() !== undefined;
    return req.cachePresentInGuard;
  }
}

@Controller('probe')
class ProbeController {
  @Get()
  async read(@Req() req: Request): Promise<ProbeResponse> {
    const cache = getRequestCache();
    if (!cache) throw new Error('request cache missing in controller');
    const header = req.headers['x-probe'];
    const probe = typeof header === 'string' ? header : '';
    const value = await memoizeRequest(cache.projectIds, 'probe', async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return probe;
    });
    return { value, sameCacheInstance: getRequestCache() === cache };
  }
}

@Module({
  controllers: [ProbeController],
  providers: [{ provide: APP_GUARD, useClass: ProbeGuard }],
})
class ProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestCacheMiddleware).forRoutes('*');
  }
}

describe('RequestCacheMiddleware with Nest pipeline', () => {
  it('runs before global guards and isolates concurrent HTTP requests', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      const server = app.getHttpServer();
      const [first, second] = await Promise.all([
        request(server).get('/probe').set('x-probe', 'user-a'),
        request(server).get('/probe').set('x-probe', 'user-b'),
      ]);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body).toEqual({ value: 'user-a', sameCacheInstance: true });
      expect(second.body).toEqual({ value: 'user-b', sameCacheInstance: true });
    } finally {
      await app.close();
    }
  });
});
