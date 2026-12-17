import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NotificationType } from '@teamflow/shared/enums';
import { notificationHref, notificationSummary } from '@teamflow/shared/notification-text';
import { ImBindingStore } from './im-binding-store';
import { ImMessageSender } from './im-message-sender';
import { ImDeliveryError } from './im-provider-client';
import { isRecord } from './im-types';

export interface DeliverableNotification {
  userId: string;
  type: NotificationType;
  payload: unknown;
}

@Injectable()
export class ImDeliveryService {
  private readonly logger = new Logger(ImDeliveryService.name);

  constructor(
    private readonly store: ImBindingStore,
    private readonly sender: ImMessageSender,
    private readonly config: ConfigService,
  ) {}

  /** 逐条推送通知到接收人自己绑定的机器人；任一绑定失败不会影响其他绑定或站内通知。 */
  async dispatch(notifications: DeliverableNotification[]): Promise<void> {
    for (const notification of notifications) {
      try {
        await this.deliver(notification);
      } catch (error) {
        this.logger.warn(
          `IM delivery failed unexpectedly userId=${notification.userId}: ${(error as Error).message}`,
        );
      }
    }
  }

  async deliver(notification: DeliverableNotification): Promise<void> {
    const bindings = await this.store.findEnabledByUser(notification.userId);
    if (bindings.length === 0) return;
    const text = this.formatMessage(notification);
    for (const binding of bindings) {
      try {
        await this.sender.send(binding, text);
        await this.store.markDelivered(binding.id);
      } catch (error) {
        const code = error instanceof ImDeliveryError ? error.code : 'IM_DELIVERY_FAILED';
        this.logger.warn(
          `IM delivery failed userId=${notification.userId} provider=${binding.provider} code=${code}`,
        );
        await this.store.markError(binding.id, code);
      }
    }
  }

  formatMessage(notification: DeliverableNotification): string {
    const payload = isRecord(notification.payload) ? notification.payload : {};
    if (notification.type === 'WEEKLY_REPORT') return this.formatWeeklyReport(payload);
    const summary = notificationSummary(notification.type, payload);
    const lines = [`【TeamFlow】${summary.title}`];
    if (summary.detail) lines.push(summary.detail);
    const href = notificationHref(notification.type, payload);
    const appUrl = (this.config.get<string>('APP_URL') ?? '').replace(/\/+$/, '');
    if (href && appUrl) lines.push(`查看详情：${appUrl}${href}`);
    return lines.join('\n');
  }

  private formatWeeklyReport(payload: Record<string, unknown>): string {
    const projectName = typeof payload.projectName === 'string' ? payload.projectName.trim() : '';
    const weekStart = typeof payload.weekStart === 'string' ? payload.weekStart : '';
    const weekEnd = typeof payload.weekEnd === 'string' ? payload.weekEnd : '';
    const range =
      weekStart && weekEnd ? `${weekStart} ~ ${weekEnd}` : weekStart ? `${weekStart} 当周` : '';
    const header = `【TeamFlow 周报】${projectName || '项目周报'}`;
    const lines = [range ? `${header} · ${range}` : header];
    const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
    if (summary) {
      lines.push(summary);
    } else if (isRecord(payload.metrics)) {
      const metrics = payload.metrics;
      const created = typeof metrics.createdTasks === 'number' ? metrics.createdTasks : null;
      const completed = typeof metrics.completedTasks === 'number' ? metrics.completedTasks : null;
      const active = typeof metrics.activeTasks === 'number' ? metrics.activeTasks : null;
      const overdue = typeof metrics.overdueTasks === 'number' ? metrics.overdueTasks : null;
      if (created !== null && completed !== null && active !== null) {
        const extra = overdue !== null && overdue > 0 ? `，其中 ${overdue} 个逾期` : '';
        lines.push(
          `本周新增 ${created} 个任务，完成 ${completed} 个；当前 ${active} 个待推进${extra}。`,
        );
      }
    }
    const href = notificationHref('WEEKLY_REPORT', payload);
    const appUrl = (this.config.get<string>('APP_URL') ?? '').replace(/\/+$/, '');
    if (href && appUrl) lines.push(`查看详情：${appUrl}${href}`);
    return lines.join('\n');
  }
}
