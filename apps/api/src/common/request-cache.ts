import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProjectAccessContext } from './auth.types';

/**
 * 请求级缓存：由 HTTP 中间件通过 `runWithRequestCache` 为每个请求创建独立实例，
 * 随 AsyncLocalStorage 上下文结束而释放，绝不跨请求共享。
 */
export interface RequestCache {
  accessContexts: Map<string, Promise<ProjectAccessContext>>;
  projectIds: Map<string, Promise<string | null>>;
}

const storage = new AsyncLocalStorage<RequestCache>();

export function createRequestCache(): RequestCache {
  return {
    accessContexts: new Map<string, Promise<ProjectAccessContext>>(),
    projectIds: new Map<string, Promise<string | null>>(),
  };
}

export function getRequestCache(): RequestCache | undefined {
  return storage.getStore();
}

export function runWithRequestCache<T>(fn: () => T): T {
  return storage.run(createRequestCache(), fn);
}

/**
 * 在当前请求缓存内对相同 key 只执行一次 loader，并发调用复用同一个 Promise。
 * 无请求上下文（后台任务、单测直接调用等）时直接执行 loader，不做缓存。
 * 查询失败不会留在缓存中，同一请求内的后续调用可重新查询。
 */
export function memoizeRequest<T>(
  cache: Map<string, Promise<T>> | undefined,
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  if (!cache) return loader();
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = Promise.resolve()
    .then(loader)
    .catch((error: unknown) => {
      if (cache.get(key) === pending) {
        cache.delete(key);
      }
      throw error;
    });
  cache.set(key, pending);
  return pending;
}
