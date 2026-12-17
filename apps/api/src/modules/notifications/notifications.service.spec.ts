import type { PrismaService } from '../../prisma/prisma.service';
import type { ImDeliveryService } from '../im/im-delivery.service';
import type { NotificationEventsService } from './notification-events.service';
import { NotificationsService } from './notifications.service';

function createService(overrides: {
  disabledPreferences?: Array<{ userId: string; type: string }>;
  created?: Array<Record<string, unknown>>;
}) {
  const prisma = {
    notificationPreference: {
      findMany: jest.fn().mockResolvedValue(overrides.disabledPreferences ?? []),
    },
    notification: {
      createManyAndReturn: jest.fn().mockResolvedValue(overrides.created ?? []),
    },
  };
  const events = { emit: jest.fn() };
  const imDelivery = { dispatch: jest.fn().mockResolvedValue(undefined) };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    events as unknown as NotificationEventsService,
    imDelivery as unknown as ImDeliveryService,
  );
  return { service, prisma, events, imDelivery };
}

describe('NotificationsService IM push hook', () => {
  it('dispatches created notifications to the per-account IM delivery pipeline', async () => {
    const createdAt = new Date('2026-12-17T00:00:00.000Z');
    const { service, events, imDelivery } = createService({
      created: [
        {
          id: 'n1',
          userId: 'u1',
          type: 'TASK_ASSIGNED',
          payload: { taskTitle: 'A' },
          dedupeKey: 'k1',
          readAt: null,
          createdAt,
        },
        {
          id: 'n2',
          userId: 'u2',
          type: 'TASK_OVERDUE',
          payload: { taskTitle: 'B' },
          dedupeKey: 'k2',
          readAt: null,
          createdAt,
        },
      ],
    });

    await service.createMany([
      { userId: 'u1', type: 'TASK_ASSIGNED', payload: { taskTitle: 'A' }, dedupeKey: 'k1' },
      { userId: 'u2', type: 'TASK_OVERDUE', payload: { taskTitle: 'B' }, dedupeKey: 'k2' },
    ]);

    expect(events.emit).toHaveBeenCalledTimes(2);
    expect(imDelivery.dispatch).toHaveBeenCalledWith([
      { userId: 'u1', type: 'TASK_ASSIGNED', payload: { taskTitle: 'A' } },
      { userId: 'u2', type: 'TASK_OVERDUE', payload: { taskTitle: 'B' } },
    ]);
  });

  it('does not dispatch when the user disabled that notification type', async () => {
    const { service, prisma, imDelivery } = createService({
      disabledPreferences: [{ userId: 'u1', type: 'TASK_ASSIGNED' }],
    });

    await service.createMany([{ userId: 'u1', type: 'TASK_ASSIGNED', payload: {} }]);

    expect(prisma.notification.createManyAndReturn).not.toHaveBeenCalled();
    expect(imDelivery.dispatch).not.toHaveBeenCalled();
  });
});
