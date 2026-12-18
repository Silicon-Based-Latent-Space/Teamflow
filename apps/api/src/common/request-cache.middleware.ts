import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runWithRequestCache } from './request-cache';

/**
 * 为每个 HTTP 请求开启独立的请求级缓存上下文（在 Guard 之前执行），
 * 使 PermissionGuard 与后续 Service 调用共享同一次请求内的权限/归属查询结果。
 */
@Injectable()
export class RequestCacheMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    runWithRequestCache(() => {
      next();
    });
  }
}
