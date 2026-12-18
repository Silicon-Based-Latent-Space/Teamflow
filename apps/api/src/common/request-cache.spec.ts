import type { Request, Response } from 'express';
import {
  getRequestCache,
  memoizeRequest,
  runWithRequestCache,
  type RequestCache,
} from './request-cache';
import { RequestCacheMiddleware } from './request-cache.middleware';

describe('request-cache', () => {
  it('provides a cache store only inside runWithRequestCache and isolates nested runs', async () => {
    expect(getRequestCache()).toBeUndefined();

    const outerCache = await runWithRequestCache(async () => {
      const cache = getRequestCache();
      if (!cache) throw new Error('request cache missing');
      expect(cache.projectIds.size).toBe(0);
      expect(cache.accessContexts.size).toBe(0);

      const innerCache = await runWithRequestCache(async () => getRequestCache());
      expect(innerCache).toBeDefined();
      expect(innerCache).not.toBe(cache);
      expect(getRequestCache()).toBe(cache);
      return cache;
    });

    expect(outerCache).toBeDefined();
    expect(getRequestCache()).toBeUndefined();
  });

  it('does not cache outside a request context', async () => {
    expect(getRequestCache()).toBeUndefined();
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return 'project-1';
    };

    await memoizeRequest(undefined, 'task:1', loader);
    await memoizeRequest(undefined, 'task:1', loader);

    expect(calls).toBe(2);
  });

  it('reuses one lookup per key and does not cache rejected lookups', async () => {
    let creates = 0;
    let failures = 0;

    await runWithRequestCache(async () => {
      const cache = getRequestCache()?.projectIds;
      const createLoader = () => {
        creates += 1;
        return Promise.resolve(`project-${creates}`);
      };
      const [first, second] = await Promise.all([
        memoizeRequest(cache, 'task:1', createLoader),
        memoizeRequest(cache, 'task:1', createLoader),
      ]);
      expect(first).toBe('project-1');
      expect(second).toBe('project-1');
      expect(creates).toBe(1);

      const flakyLoader = () => {
        failures += 1;
        return failures === 1 ? Promise.reject(new Error('db down')) : Promise.resolve('ok');
      };
      await expect(memoizeRequest(cache, 'task:2', flakyLoader)).rejects.toThrow('db down');
      await expect(memoizeRequest(cache, 'task:2', flakyLoader)).resolves.toBe('ok');
      await expect(memoizeRequest(cache, 'task:2', flakyLoader)).resolves.toBe('ok');
      expect(failures).toBe(2);
    });
  });

  it('middleware runs downstream work in a fresh request cache and tears it down afterwards', async () => {
    const middleware = new RequestCacheMiddleware();
    const stores: Array<RequestCache | undefined> = [];
    let loaderCalls = 0;

    const invoke = () =>
      new Promise<void>((resolve, reject) => {
        middleware.use({} as Request, {} as Response, () => {
          stores.push(getRequestCache());
          void (async () => {
            try {
              await Promise.resolve();
              const loader = async () => {
                loaderCalls += 1;
                return 'project-1';
              };
              const first = await memoizeRequest(getRequestCache()?.projectIds, 'task:1', loader);
              const second = await memoizeRequest(getRequestCache()?.projectIds, 'task:1', loader);
              expect(first).toBe('project-1');
              expect(second).toBe('project-1');
              resolve();
            } catch (error) {
              reject(error);
            }
          })();
        });
      });

    await invoke();
    expect(getRequestCache()).toBeUndefined();
    await invoke();
    expect(getRequestCache()).toBeUndefined();

    expect(loaderCalls).toBe(2);
    expect(stores).toHaveLength(2);
    expect(stores[0]).toBeDefined();
    expect(stores[1]).toBeDefined();
    expect(stores[0]).not.toBe(stores[1]);
  });
});
