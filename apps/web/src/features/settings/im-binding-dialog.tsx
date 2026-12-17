'use client';

import { Loader2, QrCode, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import { IM_PROVIDER_SLUGS, type ImProvider } from '@teamflow/shared/enums';
import {
  feishuImConfigSchema,
  qqImConfigSchema,
  wecomImConfigSchema,
} from '@teamflow/shared/schemas';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { IM_PROVIDER_META, type ClawbotQrSessionDto, type ImBindingDto } from './im-bindings-meta';

interface ImBindingDialogProps {
  provider: ImProvider | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

export function ImBindingDialog({ provider, onOpenChange, onSaved }: ImBindingDialogProps) {
  return (
    <Dialog open={provider !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        {provider && provider !== 'WECHAT_CLAWBOT' ? (
          <ConfigForm
            key={provider}
            provider={provider}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
        {provider === 'WECHAT_CLAWBOT' ? (
          <ClawbotQrForm onSaved={onSaved} onOpenChange={onOpenChange} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.details?.[0]?.message ?? error.message;
  return fallback;
}

function ConfigForm({
  provider,
  onClose,
  onSaved,
}: {
  provider: Exclude<ImProvider, 'WECHAT_CLAWBOT'>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const meta = IM_PROVIDER_META[provider];
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [targetType, setTargetType] = useState<'user' | 'group'>('user');
  const [targetId, setTargetId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    let body: unknown;
    if (provider === 'FEISHU') {
      body = { webhookUrl: webhookUrl.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) };
    } else if (provider === 'WECOM') {
      body = { webhookUrl: webhookUrl.trim() };
    } else {
      body = {
        appId: appId.trim(),
        appSecret: appSecret.trim(),
        targetType,
        targetId: targetId.trim(),
      };
    }
    const parsed =
      provider === 'FEISHU'
        ? feishuImConfigSchema.safeParse(body)
        : provider === 'WECOM'
          ? wecomImConfigSchema.safeParse(body)
          : qqImConfigSchema.safeParse(body);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请检查填写内容');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api<ImBindingDto>(`/users/me/im-bindings/${IM_PROVIDER_SLUGS[provider]}`, {
        method: 'PUT',
        body: parsed.data,
      });
      toast.success(`${meta.name}机器人已绑定`);
      onSaved();
      onClose();
    } catch (submitError) {
      setError(apiErrorMessage(submitError, '保存失败，请稍后重试'));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>绑定{meta.name}机器人</DialogTitle>
        <DialogDescription>
          配置仅属于当前账号并加密保存；保存后可以点击“测试发送”验证连通性。
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={handleSubmit}>
        {provider === 'FEISHU' || provider === 'WECOM' ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="im-webhook-url">Webhook 地址</Label>
              <Input
                id="im-webhook-url"
                value={webhookUrl}
                onChange={(event) => setWebhookUrl(event.target.value)}
                placeholder={
                  provider === 'FEISHU'
                    ? 'https://open.feishu.cn/open-apis/bot/v2/hook/…'
                    : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…'
                }
                autoComplete="off"
                spellCheck={false}
              />
              <p className="text-[11px] text-muted-foreground">
                {provider === 'FEISHU'
                  ? '在飞书群设置 → 群机器人 → 添加自定义机器人后复制。'
                  : '在企业微信群 → 群机器人 → 添加机器人后复制。'}
              </p>
            </div>
            {provider === 'FEISHU' ? (
              <div className="space-y-1.5">
                <Label htmlFor="im-feishu-secret">签名密钥（可选）</Label>
                <Input
                  id="im-feishu-secret"
                  type="password"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  placeholder="未开启签名校验可留空"
                  autoComplete="off"
                />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="im-qq-app-id">AppID</Label>
                <Input
                  id="im-qq-app-id"
                  value={appId}
                  onChange={(event) => setAppId(event.target.value)}
                  placeholder="开放平台机器人 AppID"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="im-qq-app-secret">AppSecret</Label>
                <Input
                  id="im-qq-app-secret"
                  type="password"
                  value={appSecret}
                  onChange={(event) => setAppSecret(event.target.value)}
                  placeholder="开放平台机器人 AppSecret"
                  autoComplete="off"
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="im-qq-target-type">推送目标</Label>
                <Select
                  value={targetType}
                  onValueChange={(value) => setTargetType(value === 'group' ? 'group' : 'user')}
                >
                  <SelectTrigger id="im-qq-target-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="user">单聊用户</SelectItem>
                    <SelectItem value="group">群聊</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="im-qq-target-id">
                  {targetType === 'group' ? 'group_openid' : 'user_openid'}
                </Label>
                <Input
                  id="im-qq-target-id"
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                  placeholder={targetType === 'group' ? '群 OpenID' : '用户 OpenID'}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              主动消息受 QQ 平台频率与权限限制；若平台拒绝推送，错误会显示在绑定状态中。
            </p>
          </>
        )}

        {error ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={pending}>
              取消
            </Button>
          </DialogClose>
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            保存绑定
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function ClawbotQrForm({
  onSaved,
  onOpenChange,
}: {
  onSaved: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [session, setSession] = useState<ClawbotQrSessionDto | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyPending, setVerifyPending] = useState(false);

  const start = useCallback(async () => {
    setStarting(true);
    setStartError(null);
    setPollError(null);
    setSession(null);
    setVerifyCode('');
    try {
      const data = await api<ClawbotQrSessionDto>('/users/me/im-bindings/wechat-clawbot/qr', {
        method: 'POST',
      });
      setSession(data);
    } catch (error) {
      setStartError(apiErrorMessage(error, '生成二维码失败，请稍后重试'));
    } finally {
      setStarting(false);
    }
  }, []);

  useEffect(() => {
    void start();
  }, [start]);

  const active =
    session?.status === 'wait' ||
    session?.status === 'scanned' ||
    session?.status === 'need_verifycode';

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const next = await api<ClawbotQrSessionDto>('/users/me/im-bindings/wechat-clawbot/qr');
          if (cancelled) return;
          setPollError(null);
          setSession(next);
          if (next.status === 'confirmed') {
            toast.success('微信 ClawBot 已绑定，请在微信里给机器人发送一条消息激活推送');
            onSaved();
          }
        } catch (error) {
          if (cancelled) return;
          setPollError(apiErrorMessage(error, '查询扫码状态失败，请刷新二维码'));
          setSession(null);
        }
      })();
    }, 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, onSaved]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const content = session?.qrcodeUrl ?? null;
    if (!canvas || !content) return;
    void QRCode.toCanvas(canvas, content, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
    }).catch(() => undefined);
  }, [session?.qrcodeUrl]);

  async function submitVerifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = verifyCode.trim();
    if (!/^\d{4,8}$/.test(code) || verifyPending) return;
    setVerifyPending(true);
    setPollError(null);
    try {
      const next = await api<ClawbotQrSessionDto>(
        '/users/me/im-bindings/wechat-clawbot/qr/verify-code',
        { method: 'POST', body: { verifyCode: code } },
      );
      setSession(next);
      setVerifyCode('');
    } catch (error) {
      setPollError(apiErrorMessage(error, '提交配对码失败，请刷新二维码重试'));
    } finally {
      setVerifyPending(false);
    }
  }

  async function copyLink() {
    if (!session?.qrcodeUrl) return;
    try {
      await navigator.clipboard.writeText(session.qrcodeUrl);
      toast.success('链接已复制');
    } catch {
      toast.error('复制失败，请手动复制链接');
    }
  }

  const retryable =
    session?.status === 'expired' ||
    session?.status === 'verify_code_blocked' ||
    session?.status === 'error' ||
    (!session && !starting);

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <QrCode className="h-4 w-4 text-primary" aria-hidden="true" />
          绑定微信 ClawBot
        </DialogTitle>
        <DialogDescription>
          使用手机微信扫描二维码完成绑定；绑定后需在微信里给机器人发送任意一条消息以激活推送。
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col items-center gap-3">
        {starting ? (
          <Skeleton className="h-56 w-56 rounded-lg" />
        ) : session?.status === 'confirmed' ? (
          <div className="w-full rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            <p className="font-medium">绑定成功</p>
            <p className="mt-1 text-xs">
              现在打开微信，给 ClawBot 机器人发送任意一条消息即可激活推送（TeamFlow
              会记录最近会话用于发送通知）。
            </p>
          </div>
        ) : session?.qrcodeUrl ? (
          <canvas
            ref={canvasRef}
            width={220}
            height={220}
            role="img"
            aria-label="微信 ClawBot 绑定二维码"
            className="h-56 w-56 rounded-lg border bg-white p-2"
          />
        ) : null}

        {!starting && session && session.status !== 'confirmed' ? (
          <div className="w-full space-y-2 text-center">
            {session.status === 'wait' ? (
              <p className="text-sm text-muted-foreground">等待扫码…</p>
            ) : null}
            {session.status === 'scanned' ? (
              <p className="text-sm text-muted-foreground">已扫码，请在手机微信中确认</p>
            ) : null}
            {session.status === 'need_verifycode' ? (
              <form className="space-y-2 text-left" onSubmit={submitVerifyCode}>
                <p className="text-sm text-muted-foreground">
                  {session.message ?? '请输入手机微信显示的数字配对码'}
                </p>
                <div className="flex gap-2">
                  <Input
                    value={verifyCode}
                    onChange={(event) => setVerifyCode(event.target.value.replace(/\D/g, ''))}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={8}
                    placeholder="数字配对码"
                    aria-label="数字配对码"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!/^\d{4,8}$/.test(verifyCode) || verifyPending}
                  >
                    {verifyPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    提交
                  </Button>
                </div>
              </form>
            ) : null}
            {session.status === 'expired' ||
            session.status === 'verify_code_blocked' ||
            session.status === 'error' ? (
              <p className="text-sm text-destructive">
                {session.message ?? '二维码已失效，请刷新重试'}
              </p>
            ) : null}
            {session.expiresInSeconds > 0 && active ? (
              <p className="text-[11px] text-muted-foreground">
                二维码约 {Math.max(1, Math.ceil(session.expiresInSeconds / 60))} 分钟内有效
              </p>
            ) : null}
          </div>
        ) : null}

        {session?.qrcodeUrl && session.status !== 'confirmed' ? (
          <div className="flex w-full items-start gap-2 rounded-md border bg-muted/30 p-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 flex-1 break-all">链接：{session.qrcodeUrl}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2"
              onClick={() => void copyLink()}
            >
              复制
            </Button>
          </div>
        ) : null}

        {startError || pollError ? (
          <p
            role="alert"
            className="w-full rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive"
          >
            {startError ?? pollError}
          </p>
        ) : null}

        {retryable && !startError ? (
          <p className="text-xs text-muted-foreground">二维码已失效或尚未生成，请重新获取。</p>
        ) : null}
      </div>

      <DialogFooter>
        {retryable && !startError ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={starting}
            onClick={() => void start()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            刷新二维码
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {session?.status === 'confirmed' ? '完成' : '关闭'}
        </Button>
      </DialogFooter>
    </>
  );
}
