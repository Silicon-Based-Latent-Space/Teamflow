import {
  AlertTriangle,
  AtSign,
  Bell,
  Clock,
  FileText,
  Mail,
  MessageSquare,
  Pencil,
  Reply,
  ShieldCheck,
  SmilePlus,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { NOTIFICATION_TYPES, type NotificationType } from '@teamflow/shared/enums';
import {
  notificationHref as notificationHrefFromPayload,
  notificationSummary as notificationSummaryFromPayload,
  type NotificationSummary,
} from '@teamflow/shared/notification-text';
import type { Notification } from '@/lib/types';

export type { NotificationSummary };

export interface NotificationMeta {
  label: string;
  icon: LucideIcon;
  tone: string;
}

const NOTIFICATION_META: Record<NotificationType, NotificationMeta> = {
  TASK_ASSIGNED: { label: '任务指派', icon: UserPlus, tone: 'bg-indigo-100 text-indigo-600' },
  TASK_COMMENTED: { label: '任务评论', icon: MessageSquare, tone: 'bg-sky-100 text-sky-600' },
  TASK_UPDATED: { label: '任务更新', icon: Pencil, tone: 'bg-blue-100 text-blue-600' },
  COMMENT_REPLY: { label: '回复', icon: Reply, tone: 'bg-cyan-100 text-cyan-600' },
  COMMENT_REACTION: { label: '表情回应', icon: SmilePlus, tone: 'bg-pink-100 text-pink-600' },
  MENTION: { label: '提到我', icon: AtSign, tone: 'bg-violet-100 text-violet-600' },
  TASK_DUE_SOON: { label: '即将到期', icon: Clock, tone: 'bg-amber-100 text-amber-600' },
  TASK_OVERDUE: { label: '任务逾期', icon: AlertTriangle, tone: 'bg-rose-100 text-rose-600' },
  MEMBER_JOINED: { label: '成员加入', icon: Users, tone: 'bg-emerald-100 text-emerald-600' },
  MEMBER_REMOVED: { label: '成员移除', icon: UserMinus, tone: 'bg-muted text-muted-foreground' },
  ROLE_CHANGED: { label: '角色变更', icon: ShieldCheck, tone: 'bg-teal-100 text-teal-600' },
  WEEKLY_REPORT: { label: '周报', icon: FileText, tone: 'bg-indigo-100 text-indigo-600' },
  INVITE: { label: '邀请', icon: Mail, tone: 'bg-orange-100 text-orange-600' },
};

const FALLBACK_META: NotificationMeta = {
  label: '系统通知',
  icon: Bell,
  tone: 'bg-muted text-muted-foreground',
};

export const NOTIFICATION_DESCRIPTIONS: Record<NotificationType, string> = {
  TASK_ASSIGNED: '有人把任务分配给你时提醒。',
  TASK_COMMENTED: '你负责或关注的任务收到新评论时提醒。',
  TASK_UPDATED: '你关注的任务被修改（标题、优先级、截止日期或子任务等）时提醒。',
  COMMENT_REPLY: '有人回复了你在任务下的评论时提醒。',
  COMMENT_REACTION: '有人用表情回应你的评论时提醒。',
  MENTION: '评论中有人 @ 到你时提醒。',
  TASK_DUE_SOON: '任务临近截止时间时提前提醒。',
  TASK_OVERDUE: '任务超过截止日期仍未完成时提醒。',
  MEMBER_JOINED: '有新成员加入你所在的项目时提醒。',
  MEMBER_REMOVED: '你被移出项目时提醒。',
  ROLE_CHANGED: '你的项目角色或权限发生变化时提醒。',
  WEEKLY_REPORT: '项目周报生成后提醒你查看。',
  INVITE: '收到项目邀请时提醒。',
};

export function isNotificationType(value: string): value is NotificationType {
  return NOTIFICATION_TYPES.some((type) => type === value);
}

export function notificationMeta(type: string): NotificationMeta {
  return isNotificationType(type) ? NOTIFICATION_META[type] : FALLBACK_META;
}

export function notificationSummary(notification: Notification): NotificationSummary {
  return notificationSummaryFromPayload(notification.type, notification.payload);
}

export function notificationHref(notification: Notification): string | null {
  return notificationHrefFromPayload(notification.type, notification.payload);
}
