import type { ImBindingStatus, ImProvider } from '@teamflow/shared/enums';

export interface ImBindingDto {
  provider: ImProvider;
  enabled: boolean;
  status: ImBindingStatus;
  targetHint: string;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  lastDeliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImBindingsResponse {
  items: ImBindingDto[];
}

export interface ClawbotQrSessionDto {
  status:
    | 'wait'
    | 'scanned'
    | 'need_verifycode'
    | 'verify_code_blocked'
    | 'expired'
    | 'confirmed'
    | 'error';
  qrcodeUrl: string | null;
  message: string | null;
  expiresInSeconds: number;
}

export const IM_PROVIDER_META: Record<
  ImProvider,
  { name: string; description: string; tone: string; short: string }
> = {
  FEISHU: {
    name: '飞书',
    description: '群自定义机器人 Webhook，可选签名密钥。',
    tone: 'bg-sky-100 text-sky-700',
    short: '飞书',
  },
  WECOM: {
    name: '企业微信',
    description: '群机器人 Webhook，消息直接发到对应群聊。',
    tone: 'bg-emerald-100 text-emerald-700',
    short: '企微',
  },
  QQ: {
    name: 'QQ 机器人',
    description: '官方开放平台 AppID / AppSecret，主动推送到单聊或群。',
    tone: 'bg-indigo-100 text-indigo-700',
    short: 'QQ',
  },
  WECHAT_CLAWBOT: {
    name: '微信 ClawBot',
    description: '扫码绑定微信 ClawBot，推送会发到你的微信会话。',
    tone: 'bg-green-100 text-green-700',
    short: '微信',
  },
};

export const IM_ERROR_LABELS: Record<string, string> = {
  IM_DELIVERY_FAILED: '最近一次推送失败，请检查机器人配置后重试。',
  IM_CLAWBOT_NOT_ACTIVATED: '待激活：请先在微信里给机器人发送任意一条消息。',
  IM_CLAWBOT_TOKEN_EXPIRED: '微信 ClawBot 连接已失效，请重新扫码绑定。',
};

export function bindingStatusView(binding: ImBindingDto): {
  label: string;
  variant: 'success' | 'warning' | 'destructive' | 'muted';
} {
  if (binding.status === 'NEEDS_RELOGIN') return { label: '需重新扫码', variant: 'destructive' };
  if (!binding.enabled) return { label: '已停用', variant: 'muted' };
  if (binding.status === 'PENDING_ACTIVATION') return { label: '待激活', variant: 'warning' };
  return { label: '已启用', variant: 'success' };
}
