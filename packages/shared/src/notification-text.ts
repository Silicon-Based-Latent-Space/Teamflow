import { PROJECT_ROLE_LABELS, type NotificationType } from './enums';

export interface NotificationSummary {
  title: string;
  detail: string | null;
}

function readString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readRoleLabel(value: unknown): string | null {
  if (value === 'OWNER' || value === 'ADMIN' || value === 'MEMBER' || value === 'VIEWER') {
    return PROJECT_ROLE_LABELS[value];
  }
  return null;
}

export function notificationSummary(
  type: NotificationType,
  payload: Record<string, unknown>,
): NotificationSummary {
  const taskTitle = readString(payload, 'taskTitle');
  const projectName = readString(payload, 'projectName');
  const excerpt = readString(payload, 'excerpt');

  switch (type) {
    case 'TASK_ASSIGNED':
      return {
        title: taskTitle ? `任务「${taskTitle}」已分配给你` : '你有新的任务指派',
        detail: projectName,
      };
    case 'TASK_COMMENTED':
      return {
        title: taskTitle ? `「${taskTitle}」有新的评论` : '你负责的任务有新评论',
        detail: excerpt,
      };
    case 'TASK_UPDATED':
      return {
        title: taskTitle ? `任务「${taskTitle}」有更新` : '你关注的任务有更新',
        detail: projectName,
      };
    case 'COMMENT_REPLY': {
      const author = readString(payload, 'commentAuthorName');
      const replyWhere = taskTitle ? `你在「${taskTitle}」的评论` : '你的评论';
      return {
        title: author ? `${author} 回复了${replyWhere}` : `${replyWhere}收到回复`,
        detail: excerpt,
      };
    }
    case 'COMMENT_REACTION': {
      const reactor = readString(payload, 'reactorName') ?? '有人';
      const emoji = readString(payload, 'emoji');
      return {
        title: `${reactor}${emoji ? `用「${emoji}」` : ''}回应了你的评论`,
        detail: taskTitle ? `任务「${taskTitle}」` : excerpt,
      };
    }
    case 'MENTION':
      return {
        title: taskTitle ? `你在「${taskTitle}」中被提及` : '有人在评论中提到了你',
        detail: excerpt,
      };
    case 'TASK_DUE_SOON':
      return {
        title: taskTitle ? `任务「${taskTitle}」即将到期` : '你有任务即将到期',
        detail: projectName,
      };
    case 'TASK_OVERDUE':
      return {
        title: taskTitle ? `任务「${taskTitle}」已逾期` : '你有任务已逾期',
        detail: projectName,
      };
    case 'MEMBER_JOINED': {
      const name = readString(payload, 'name');
      return {
        title: name ? `${name} 加入了项目` : '有新成员加入项目',
        detail: projectName,
      };
    }
    case 'MEMBER_REMOVED':
      return {
        title: projectName ? `你已被移出项目「${projectName}」` : '你已被移出项目',
        detail: null,
      };
    case 'ROLE_CHANGED': {
      const role = readRoleLabel(payload.role);
      if (payload.kind === 'permissions') {
        return { title: '你的项目权限已被更新', detail: '管理员调整了你的权限配置。' };
      }
      return {
        title: role ? `你的项目角色已变更为「${role}」` : '你的项目角色已更新',
        detail: null,
      };
    }
    case 'WEEKLY_REPORT': {
      const weekStart = readString(payload, 'weekStart');
      return {
        title: projectName ? `「${projectName}」周报已生成` : '新的项目周报已生成',
        detail: weekStart ? `${weekStart} 当周` : null,
      };
    }
    case 'INVITE': {
      const role = readRoleLabel(payload.role);
      return {
        title: projectName ? `你收到项目「${projectName}」的邀请` : '你收到一个项目邀请',
        detail: role ? `邀请角色：${role}` : null,
      };
    }
    default:
      return { title: '你有一条新通知', detail: null };
  }
}

function invitePathname(value: string): string | null {
  const trimmed = value.trim();
  if (/^\/[^\s]*$/.test(trimmed)) return trimmed;
  const match = /^https?:\/\/[^/?#\s]+(\/[^?#\s]*)?(\?[^#\s]*)?(#\S*)?$/i.exec(trimmed);
  if (!match) return null;
  return `${match[1] ?? '/'}${match[2] ?? ''}${match[3] ?? ''}`;
}

export function notificationHref(
  _type: NotificationType,
  payload: Record<string, unknown>,
): string | null {
  const projectId = readString(payload, 'projectId');
  const taskId = readString(payload, 'taskId');
  const reportId = readString(payload, 'reportId');
  const inviteUrl = readString(payload, 'inviteUrl');

  if (taskId && projectId) {
    return `/projects/${projectId}?task=${encodeURIComponent(taskId)}`;
  }
  if (reportId && projectId) {
    return `/projects/${projectId}/reports`;
  }
  if (inviteUrl) {
    const pathname = invitePathname(inviteUrl);
    if (pathname) return pathname;
  }
  if (projectId) {
    return `/projects/${projectId}`;
  }
  return null;
}
