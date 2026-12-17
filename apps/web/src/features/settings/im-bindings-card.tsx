'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Loader2, QrCode, Send, Trash2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { IM_PROVIDERS, IM_PROVIDER_SLUGS, type ImProvider } from '@teamflow/shared/enums';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { ImBindingDialog } from './im-binding-dialog';
import {
  IM_ERROR_LABELS,
  IM_PROVIDER_META,
  bindingStatusView,
  type ImBindingDto,
  type ImBindingsResponse,
} from './im-bindings-meta';

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function ImBindingsCard() {
  const queryClient = useQueryClient();
  const [dialogProvider, setDialogProvider] = useState<ImProvider | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<ImProvider | null>(null);

  const bindingsQuery = useQuery({
    queryKey: queryKeys.imBindings,
    queryFn: () => api<ImBindingsResponse>('/users/me/im-bindings'),
  });

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.imBindings });
  }, [queryClient]);

  const testMutation = useMutation({
    mutationFn: (provider: ImProvider) =>
      api<{ ok: true }>(`/users/me/im-bindings/${IM_PROVIDER_SLUGS[provider]}/test`, {
        method: 'POST',
      }),
    onSuccess: () => {
      toast.success('测试消息已发送，请查看对应的 IM');
      invalidate();
    },
    onError: (error) => toast.error(errorText(error, '测试发送失败，请稍后重试')),
  });

  const toggleMutation = useMutation({
    mutationFn: (variables: { provider: ImProvider; enabled: boolean }) =>
      api<ImBindingDto>(`/users/me/im-bindings/${IM_PROVIDER_SLUGS[variables.provider]}`, {
        method: 'PATCH',
        body: { enabled: variables.enabled },
      }),
    onSuccess: (_data, variables) => {
      toast.success(variables.enabled ? '已启用推送' : '已停用推送');
      invalidate();
    },
    onError: (error) => toast.error(errorText(error, '操作失败，请稍后重试')),
  });

  const removeMutation = useMutation({
    mutationFn: (provider: ImProvider) =>
      api<void>(`/users/me/im-bindings/${IM_PROVIDER_SLUGS[provider]}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('已解绑');
      invalidate();
    },
    onError: (error) => toast.error(errorText(error, '解绑失败，请稍后重试')),
  });

  const bindings = bindingsQuery.data?.items ?? [];
  const byProvider = new Map(bindings.map((binding) => [binding.provider, binding]));

  return (
    <>
      <Card>
        <CardHeader className="gap-1.5">
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-primary" aria-hidden="true" />
            IM 机器人推送
          </CardTitle>
          <CardDescription>
            每个账号绑定自己的机器人，配置互相隔离、仅本人可见可改；站内通知、逾期提醒与周报生成后会同步推送到你绑定的机器人。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {bindingsQuery.isPending ? (
            <div className="space-y-2" aria-hidden="true">
              {IM_PROVIDERS.map((provider) => (
                <Skeleton key={provider} className="h-20 w-full" />
              ))}
            </div>
          ) : bindingsQuery.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <span>{errorText(bindingsQuery.error, 'IM 绑定信息加载失败，请稍后重试。')}</span>
              <Button variant="outline" size="sm" onClick={() => void bindingsQuery.refetch()}>
                重试
              </Button>
            </div>
          ) : (
            <ul className="space-y-3">
              {IM_PROVIDERS.map((provider) => {
                const meta = IM_PROVIDER_META[provider];
                const binding = byProvider.get(provider);
                const statusView = binding ? bindingStatusView(binding) : null;
                const testing = testMutation.isPending && testMutation.variables === provider;
                const toggling =
                  toggleMutation.isPending && toggleMutation.variables?.provider === provider;
                const removing = removeMutation.isPending && removeMutation.variables === provider;
                const needsRelogin =
                  provider === 'WECHAT_CLAWBOT' && binding?.status === 'NEEDS_RELOGIN';
                return (
                  <li key={provider} className="rounded-lg border p-3 sm:p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span
                          className={cn(
                            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold',
                            meta.tone,
                          )}
                          aria-hidden="true"
                        >
                          {meta.short}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium">{meta.name}</span>
                            {binding && statusView ? (
                              <Badge variant={statusView.variant}>{statusView.label}</Badge>
                            ) : (
                              <Badge variant="muted">未绑定</Badge>
                            )}
                            {binding ? (
                              <span className="text-[11px] text-muted-foreground">
                                {binding.targetHint}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">{meta.description}</p>
                          {binding?.status === 'PENDING_ACTIVATION' ? (
                            <p className="mt-1 text-xs text-amber-700">
                              在微信里给机器人发送任意一条消息后即可开始接收推送。
                            </p>
                          ) : null}
                          {binding?.lastErrorCode ? (
                            <p role="status" className="mt-1 text-xs text-destructive">
                              {IM_ERROR_LABELS[binding.lastErrorCode] ??
                                `最近一次推送失败（${binding.lastErrorCode}）`}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                        {!binding ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setDialogProvider(provider)}
                          >
                            {provider === 'WECHAT_CLAWBOT' ? (
                              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : null}
                            {provider === 'WECHAT_CLAWBOT' ? '扫码绑定' : '配置绑定'}
                          </Button>
                        ) : (
                          <>
                            {!needsRelogin ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={testing}
                                onClick={() => testMutation.mutate(provider)}
                              >
                                {testing ? (
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                测试发送
                              </Button>
                            ) : null}

                            {provider === 'WECHAT_CLAWBOT' ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={needsRelogin ? 'default' : 'ghost'}
                                onClick={() => setDialogProvider(provider)}
                              >
                                <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                                重新扫码
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setDialogProvider(provider)}
                              >
                                重新配置
                              </Button>
                            )}

                            {!needsRelogin ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={toggling}
                                onClick={() =>
                                  toggleMutation.mutate({
                                    provider,
                                    enabled: !binding.enabled,
                                  })
                                }
                              >
                                {toggling ? (
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                {binding.enabled ? '停用' : '启用'}
                              </Button>
                            ) : null}

                            {confirmRemove === provider ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  disabled={removing}
                                  onClick={() => {
                                    setConfirmRemove(null);
                                    removeMutation.mutate(provider);
                                  }}
                                >
                                  {removing ? (
                                    <Loader2
                                      className="h-3.5 w-3.5 animate-spin"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  确认解绑
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={removing}
                                  onClick={() => setConfirmRemove(null)}
                                >
                                  取消
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="text-muted-foreground"
                                disabled={removing}
                                onClick={() => setConfirmRemove(provider)}
                              >
                                {removing ? (
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                解绑
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ImBindingDialog
        provider={dialogProvider}
        onOpenChange={(open) => {
          if (!open) setDialogProvider(null);
        }}
        onSaved={invalidate}
      />
    </>
  );
}
