import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { NotificationsService } from '../notifications/notifications.service';
import type { AccessService } from '../permissions/access.service';
import { TasksService } from './tasks.service';

const NOW = new Date('2026-12-18T08:00:00.000Z');

function makeTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    projectId: 'project-1',
    columnId: 'column-1',
    title: '原标题',
    description: null,
    priority: 'MEDIUM',
    assigneeId: 'user-1',
    createdById: 'user-1',
    dueDate: null,
    estimateMinutes: null,
    actualMinutes: null,
    recurrence: 'NONE',
    recurrenceGeneratedAt: null,
    labels: [],
    version: 0,
    position: 'a0',
    completedAt: null,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    assignee: { id: 'user-1', name: '负责人', avatarUrl: null },
    createdBy: { id: 'user-1', name: '创建者' },
    subtasks: [],
    watchers: [{ userId: 'user-2' }],
    blockedByDependencies: [],
    blockingDependencies: [],
    _count: { comments: 0, attachments: 0, watchers: 1 },
    ...overrides,
  };
}

type TaskFixture = ReturnType<typeof makeTask>;

function applyUpdateFields(target: TaskFixture, data: Record<string, unknown>): void {
  const mutable = target as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (key === 'version') {
      if (typeof value === 'object' && value !== null && 'increment' in value) {
        const increment = Number((value as { increment: number }).increment);
        mutable.version = target.version + increment;
      } else if (typeof value === 'number') {
        mutable.version = value;
      }
      continue;
    }
    mutable[key] = value;
  }
}

function createHarness(initial: TaskFixture = makeTask()) {
  const task = { ...initial };

  const findFirst = jest.fn(async () => ({ ...task }));
  const txUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    applyUpdateFields(task, data);
    return { ...task };
  });
  const txUpdateMany = jest.fn(
    async ({
      where,
      data,
    }: {
      where: { id?: string; version?: number };
      data: Record<string, unknown>;
    }) => {
      if (where.id !== undefined && where.id !== task.id) return { count: 0 };
      if (where.version !== undefined && where.version !== task.version) return { count: 0 };
      applyUpdateFields(task, data);
      return { count: 1 };
    },
  );
  const watcherUpsert = jest.fn();
  const tx = {
    task: { update: txUpdate, updateMany: txUpdateMany },
    taskWatcher: { upsert: watcherUpsert },
  };
  const prisma = {
    task: { findFirst },
    projectMember: {
      findUnique: jest.fn(async () => ({ role: 'MEMBER' })),
      findMany: jest.fn(async () => [{ userId: 'user-2' }]),
    },
    $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const access = {
    getContext: jest.fn(async () => ({
      permissions: ['task:update', 'task:assign'],
      archived: false,
    })),
  };
  const activities = { record: jest.fn(async () => undefined) };
  const notifications = {
    create: jest.fn(async () => undefined),
    createMany: jest.fn(async () => undefined),
  };
  const events = { publish: jest.fn(async () => undefined) };

  const service = new TasksService(
    prisma as unknown as PrismaService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    notifications as unknown as NotificationsService,
    events as unknown as BoardEventsService,
  );

  return {
    service,
    findFirst,
    txUpdate,
    txUpdateMany,
    watcherUpsert,
    activities,
    notifications,
    events,
    getTask: () => task,
  };
}

describe('TasksService.update optimistic concurrency', () => {
  it('updates the task and increments version when expectedVersion matches', async () => {
    const harness = createHarness(makeTask({ version: 1 }));

    const detail = await harness.service.update('user-1', 'task-1', {
      title: '新标题',
      expectedVersion: 1,
    });

    expect(harness.txUpdateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 1 },
      data: expect.objectContaining({ title: '新标题', version: { increment: 1 } }),
    });
    expect(harness.txUpdate).not.toHaveBeenCalled();
    expect(harness.getTask()).toMatchObject({ title: '新标题', version: 2 });
    expect(detail).toMatchObject({ id: 'task-1', title: '新标题', version: 2 });
    expect(harness.activities.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: 'project-1',
        actorId: 'user-1',
        taskId: 'task-1',
        type: 'TASK_UPDATED',
        payload: expect.objectContaining({
          taskId: 'task-1',
          title: '新标题',
          changes: { title: ['原标题', '新标题'] },
        }),
      }),
    );
    expect(harness.notifications.createMany).toHaveBeenCalledTimes(1);
    expect(harness.events.publish).toHaveBeenCalledWith('project-1', 'task.updated', {
      taskId: 'task-1',
    });
  });

  it('rejects with 409 TASK_CONFLICT and writes no rows or side effects when expectedVersion is stale', async () => {
    const harness = createHarness(makeTask({ version: 2 }));

    await expect(
      harness.service.update('user-1', 'task-1', { title: '覆盖标题', expectedVersion: 1 }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'TASK_CONFLICT',
      status: 409,
      message: '任务已被他人修改，请刷新后重试',
    });

    expect(harness.txUpdateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 1 },
      data: expect.objectContaining({ title: '覆盖标题', version: { increment: 1 } }),
    });
    expect(harness.txUpdate).not.toHaveBeenCalled();
    expect(harness.watcherUpsert).not.toHaveBeenCalled();
    expect(harness.getTask()).toMatchObject({ title: '原标题', version: 2 });
    expect(harness.findFirst).toHaveBeenCalledTimes(1);
    expect(harness.activities.record).not.toHaveBeenCalled();
    expect(harness.notifications.create).not.toHaveBeenCalled();
    expect(harness.notifications.createMany).not.toHaveBeenCalled();
    expect(harness.events.publish).not.toHaveBeenCalled();
  });

  it('stays backward compatible and increments version when expectedVersion is omitted', async () => {
    const harness = createHarness(makeTask({ version: 0 }));

    const detail = await harness.service.update('user-1', 'task-1', { title: '兼容更新' });

    expect(harness.txUpdate).toHaveBeenCalledWith({
      where: { id: 'task-1' },
      data: expect.objectContaining({ title: '兼容更新', version: { increment: 1 } }),
    });
    expect(harness.txUpdateMany).not.toHaveBeenCalled();
    expect(harness.getTask()).toMatchObject({ title: '兼容更新', version: 1 });
    expect(detail).toMatchObject({ id: 'task-1', title: '兼容更新', version: 1 });
    expect(harness.events.publish).toHaveBeenCalledWith('project-1', 'task.updated', {
      taskId: 'task-1',
    });
  });
});
