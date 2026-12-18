import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import { TaskDependenciesService } from './task-dependencies.service';

const CREATED_AT = new Date('2026-12-01T00:00:00.000Z');

type MockFn = jest.Mock;

interface PrismaMock {
  task: { findFirst: MockFn };
  taskDependency: {
    findMany: MockFn;
    findUnique: MockFn;
    create: MockFn;
    delete: MockFn;
  };
  $executeRaw: MockFn;
  $transaction: MockFn;
}

interface RelatedTaskRow {
  id: string;
  title: string;
  columnId: string;
  completedAt: Date | null;
  column: { id: string; name: string; isDone: boolean };
}

function relatedTask(overrides: Partial<RelatedTaskRow> = {}): RelatedTaskRow {
  return {
    id: 'task-b',
    title: '前置任务',
    columnId: 'col-1',
    completedAt: null,
    column: { id: 'col-1', name: '待办', isDone: false },
    ...overrides,
  };
}

const RELATED_TASK_SELECT = {
  id: true,
  title: true,
  columnId: true,
  completedAt: true,
  column: { select: { id: true, name: true, isDone: true } },
};

function createHarness() {
  const prisma: PrismaMock = {
    task: { findFirst: jest.fn() },
    taskDependency: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (input: unknown): Promise<unknown> => {
    if (typeof input === 'function') {
      return (input as (tx: PrismaMock) => Promise<unknown>)(prisma);
    }
    return Promise.all(input as Array<Promise<unknown>>);
  });
  const activities = { record: jest.fn().mockResolvedValue(undefined) };
  const events = { publish: jest.fn().mockResolvedValue(undefined) };
  const service = new TaskDependenciesService(
    prisma as unknown as PrismaService,
    activities as unknown as ActivitiesService,
    events as unknown as BoardEventsService,
  );
  return { service, prisma, activities, events };
}

function activityInput(activities: { record: MockFn }, index = 0): Record<string, unknown> {
  const call = activities.record.mock.calls[index] as unknown as
    [unknown, Record<string, unknown>] | undefined;
  return call?.[1] ?? {};
}

describe('TaskDependenciesService', () => {
  it('rejects self-dependencies before touching the database', async () => {
    const { service, prisma, events } = createHarness();

    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-a' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_SELF', status: 422 });

    expect(prisma.task.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('rejects dependencies across projects before opening a transaction', async () => {
    const { service, prisma } = createHarness();
    prisma.task.findFirst
      .mockResolvedValueOnce({ id: 'task-a', projectId: 'project-1', title: '任务 A' })
      .mockResolvedValueOnce({ id: 'task-b', projectId: 'project-2', title: '任务 B' });

    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_CROSS_PROJECT', status: 422 });

    expect(prisma.task.findFirst).toHaveBeenNthCalledWith(1, {
      where: { id: 'task-a', deletedAt: null },
      select: { id: true, projectId: true, title: true },
    });
    expect(prisma.task.findFirst).toHaveBeenNthCalledWith(2, {
      where: { id: 'task-b', deletedAt: null },
      select: { id: true, projectId: true, title: true },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns 404 when either task is missing or soft-deleted', async () => {
    const { service, prisma } = createHarness();
    const blocker = { id: 'task-b', projectId: 'project-1', title: '任务 B' };
    const task = { id: 'task-a', projectId: 'project-1', title: '任务 A' };

    prisma.task.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(blocker);
    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    prisma.task.findFirst.mockResolvedValueOnce(task).mockResolvedValueOnce(null);
    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects direct and transitive dependency cycles', async () => {
    const { service, prisma, activities, events } = createHarness();
    const taskA = { id: 'task-a', projectId: 'project-1', title: '任务 A' };
    const taskB = { id: 'task-b', projectId: 'project-1', title: '任务 B' };

    // 直接环：B 已依赖 A，再让 A 依赖 B
    prisma.task.findFirst.mockResolvedValueOnce(taskA).mockResolvedValueOnce(taskB);
    prisma.taskDependency.findUnique.mockResolvedValueOnce(null);
    prisma.taskDependency.findMany.mockResolvedValueOnce([
      { taskId: 'task-b', blockedById: 'task-a' },
    ]);
    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_CYCLE', status: 409 });

    expect(prisma.taskDependency.findMany).toHaveBeenNthCalledWith(1, {
      where: {
        task: { projectId: 'project-1', deletedAt: null },
        blockedBy: { deletedAt: null },
      },
      select: { taskId: true, blockedById: true },
    });

    // 传递环：B -> C -> A，再让 A 依赖 B
    prisma.task.findFirst.mockResolvedValueOnce(taskA).mockResolvedValueOnce(taskB);
    prisma.taskDependency.findUnique.mockResolvedValueOnce(null);
    prisma.taskDependency.findMany.mockResolvedValueOnce([
      { taskId: 'task-b', blockedById: 'task-c' },
      { taskId: 'task-c', blockedById: 'task-a' },
    ]);
    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_CYCLE', status: 409 });

    expect(prisma.taskDependency.create).not.toHaveBeenCalled();
    expect(activities.record).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('creates a dependency under an advisory lock, records activity and returns the summary', async () => {
    const { service, prisma, activities, events } = createHarness();
    const taskA = { id: 'task-a', projectId: 'project-1', title: '依赖任务' };
    const taskB = { id: 'task-b', projectId: 'project-1', title: '前置任务' };
    prisma.task.findFirst.mockResolvedValueOnce(taskA).mockResolvedValueOnce(taskB);
    prisma.taskDependency.findUnique.mockResolvedValue(null);
    prisma.taskDependency.create.mockResolvedValue({ id: 'dep-1' });
    prisma.taskDependency.findMany
      // 依赖图里存在与 A 无关的边，不构成环
      .mockResolvedValueOnce([{ taskId: 'task-b', blockedById: 'task-c' }])
      .mockResolvedValueOnce([
        {
          blockedBy: relatedTask({
            id: 'task-b',
            title: '前置任务',
            columnId: 'col-1',
            completedAt: null,
            column: { id: 'col-1', name: '待办', isDone: false },
          }),
        },
        {
          blockedBy: relatedTask({
            id: 'task-f',
            title: '已完成列任务',
            columnId: 'col-3',
            completedAt: null,
            column: { id: 'col-3', name: '已完成', isDone: true },
          }),
        },
      ])
      .mockResolvedValueOnce([
        {
          task: relatedTask({
            id: 'task-d',
            title: '下游任务',
            columnId: 'col-2',
            completedAt: CREATED_AT,
            column: { id: 'col-2', name: '进行中', isDone: false },
          }),
        },
        {
          task: relatedTask({
            id: 'task-e',
            title: '下游任务二',
            columnId: 'col-2',
            completedAt: null,
            column: { id: 'col-2', name: '进行中', isDone: false },
          }),
        },
      ]);

    const result = await service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' });

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function));
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const lockCall = prisma.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, string];
    expect(lockCall[1]).toBe('project:project-1');

    expect(prisma.taskDependency.findUnique).toHaveBeenCalledWith({
      where: { taskId_blockedById: { taskId: 'task-a', blockedById: 'task-b' } },
      select: { id: true },
    });
    expect(prisma.taskDependency.create).toHaveBeenCalledWith({
      data: { taskId: 'task-a', blockedById: 'task-b', createdById: 'user-1' },
    });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'user-1',
      taskId: 'task-a',
      type: 'TASK_DEPENDENCY_ADDED',
      payload: {
        taskId: 'task-a',
        title: '依赖任务',
        blockedByTaskId: 'task-b',
        blockedByTitle: '前置任务',
      },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-a' });

    expect(prisma.taskDependency.findMany).toHaveBeenNthCalledWith(2, {
      where: { taskId: 'task-a', blockedBy: { deletedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { blockedBy: { select: RELATED_TASK_SELECT } },
    });
    expect(prisma.taskDependency.findMany).toHaveBeenNthCalledWith(3, {
      where: { blockedById: 'task-a', task: { deletedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { task: { select: RELATED_TASK_SELECT } },
    });
    expect(result).toEqual({
      blockedBy: [
        {
          taskId: 'task-b',
          title: '前置任务',
          columnId: 'col-1',
          columnName: '待办',
          completed: false,
        },
        {
          taskId: 'task-f',
          title: '已完成列任务',
          columnId: 'col-3',
          columnName: '已完成',
          completed: true,
        },
      ],
      blocking: [
        {
          taskId: 'task-d',
          title: '下游任务',
          columnId: 'col-2',
          columnName: '进行中',
          completed: true,
        },
        {
          taskId: 'task-e',
          title: '下游任务二',
          columnId: 'col-2',
          columnName: '进行中',
          completed: false,
        },
      ],
    });
  });

  it('treats duplicate dependency adds as idempotent without creating activity', async () => {
    const { service, prisma, activities, events } = createHarness();
    prisma.task.findFirst
      .mockResolvedValueOnce({ id: 'task-a', projectId: 'project-1', title: 'A' })
      .mockResolvedValueOnce({ id: 'task-b', projectId: 'project-1', title: 'B' });
    prisma.taskDependency.findUnique.mockResolvedValueOnce({ id: 'dep-existing' });
    prisma.taskDependency.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const result = await service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' });

    expect(prisma.taskDependency.create).not.toHaveBeenCalled();
    expect(activities.record).not.toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', {
      taskId: 'task-a',
    });
    expect(result).toEqual({ blockedBy: [], blocking: [] });
  });

  it('swallows only dependency unique-key races and rethrows other failures', async () => {
    const { service, prisma, activities } = createHarness();
    const task = { id: 'task-a', projectId: 'project-1', title: 'A' };
    const blocker = { id: 'task-b', projectId: 'project-1', title: 'B' };

    prisma.task.findFirst.mockResolvedValueOnce(task).mockResolvedValueOnce(blocker);
    prisma.taskDependency.findUnique.mockResolvedValueOnce(null);
    prisma.taskDependency.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    prisma.taskDependency.create.mockRejectedValueOnce({
      code: 'P2002',
      meta: { target: ['task_id', 'blocked_by_id'] },
    });

    await expect(service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' })).resolves.toEqual({
      blockedBy: [],
      blocking: [],
    });
    expect(activities.record).not.toHaveBeenCalled();

    // 其它唯一键冲突（非依赖本身）必须原样抛出
    prisma.task.findFirst.mockResolvedValueOnce(task).mockResolvedValueOnce(blocker);
    prisma.taskDependency.findUnique.mockResolvedValueOnce(null);
    prisma.taskDependency.findMany.mockResolvedValueOnce([]);
    prisma.taskDependency.create.mockRejectedValueOnce({
      code: 'P2002',
      meta: { target: ['other_unique_key'] },
    });
    await expect(
      service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' }),
    ).rejects.toMatchObject({ code: 'P2002' });

    // 非唯一键错误原样抛出
    prisma.task.findFirst.mockResolvedValueOnce(task).mockResolvedValueOnce(blocker);
    prisma.taskDependency.findUnique.mockResolvedValueOnce(null);
    prisma.taskDependency.findMany.mockResolvedValueOnce([]);
    prisma.taskDependency.create.mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.add('user-1', 'task-a', { blockedByTaskId: 'task-b' })).rejects.toThrow(
      'connection lost',
    );
  });

  it('removes an existing dependency, records activity, publishes event and returns fresh summary', async () => {
    const { service, prisma, activities, events } = createHarness();
    prisma.task.findFirst.mockResolvedValue({ id: 'task-a', projectId: 'project-1', title: 'A' });
    prisma.taskDependency.findUnique.mockResolvedValue({
      id: 'dep-1',
      blockedBy: { title: '任务 B' },
    });
    prisma.taskDependency.delete.mockResolvedValue({ id: 'dep-1' });
    prisma.taskDependency.findMany
      .mockResolvedValueOnce([
        {
          blockedBy: relatedTask({
            id: 'task-c',
            title: '任务 C',
            columnId: 'col-1',
            completedAt: CREATED_AT,
            column: { id: 'col-1', name: '待办', isDone: false },
          }),
        },
      ])
      .mockResolvedValueOnce([]);

    const result = await service.remove('user-1', 'task-a', 'task-b');

    expect(prisma.task.findFirst).toHaveBeenCalledWith({
      where: { id: 'task-a', deletedAt: null },
      select: { id: true, projectId: true, title: true },
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.taskDependency.findUnique).toHaveBeenCalledWith({
      where: { taskId_blockedById: { taskId: 'task-a', blockedById: 'task-b' } },
      select: { id: true, blockedBy: { select: { title: true } } },
    });
    expect(prisma.taskDependency.delete).toHaveBeenCalledWith({ where: { id: 'dep-1' } });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'user-1',
      taskId: 'task-a',
      type: 'TASK_DEPENDENCY_REMOVED',
      payload: {
        taskId: 'task-a',
        title: 'A',
        blockedByTaskId: 'task-b',
        blockedByTitle: '任务 B',
      },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-a' });
    expect(result).toEqual({
      blockedBy: [
        {
          taskId: 'task-c',
          title: '任务 C',
          columnId: 'col-1',
          columnName: '待办',
          completed: true,
        },
      ],
      blocking: [],
      removed: true,
    });
  });

  it('is idempotent when removing a dependency that does not exist and skips side effects', async () => {
    const { service, prisma, activities, events } = createHarness();
    prisma.task.findFirst.mockResolvedValue({ id: 'task-a', projectId: 'project-1', title: 'A' });
    prisma.taskDependency.findUnique.mockResolvedValue(null);
    prisma.taskDependency.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const result = await service.remove('user-1', 'task-a', 'task-b');

    expect(prisma.taskDependency.delete).not.toHaveBeenCalled();
    expect(activities.record).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
    expect(result).toEqual({ blockedBy: [], blocking: [], removed: false });
  });

  it('returns 404 when removing dependencies from a missing or soft-deleted task', async () => {
    const { service, prisma, events } = createHarness();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.remove('user-1', 'task-a', 'task-b')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(prisma.task.findFirst).toHaveBeenCalledWith({
      where: { id: 'task-a', deletedAt: null },
      select: { id: true, projectId: true, title: true },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });
});
