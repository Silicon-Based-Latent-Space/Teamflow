import { DomainError } from '../../common/domain-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { AccessService } from '../permissions/access.service';
import { SubtasksService } from './subtasks.service';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function subtaskRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'subtask-1',
    taskId: 'task-1',
    title: '子任务一',
    isDone: false,
    position: 0,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createService() {
  const tx = {
    taskSubtask: { create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn() },
    taskSubtask: {
      count: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: tx.taskSubtask.create,
      update: tx.taskSubtask.update,
      delete: tx.taskSubtask.delete,
    },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const access = { getContext: jest.fn() };
  const activities = { record: jest.fn() };
  const events = { publish: jest.fn() };

  prisma.task.findFirst.mockResolvedValue({
    id: 'task-1',
    title: '任务一',
    projectId: 'project-1',
  });
  prisma.taskSubtask.findUnique.mockResolvedValue({
    ...subtaskRow(),
    task: { id: 'task-1', title: '任务一', projectId: 'project-1', deletedAt: null },
  });
  access.getContext.mockResolvedValue({
    projectId: 'project-1',
    role: 'MEMBER',
    permissions: [],
    overrides: null,
    archived: false,
  });
  activities.record.mockResolvedValue(undefined);
  events.publish.mockResolvedValue(undefined);

  const service = new SubtasksService(
    prisma as unknown as PrismaService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    events as unknown as BoardEventsService,
  );
  return { service, prisma, tx, access, activities, events };
}

describe('SubtasksService', () => {
  it('publishes task.updated once after creating a subtask', async () => {
    const { service, prisma, tx, activities, events } = createService();
    prisma.taskSubtask.count.mockResolvedValue(0);
    prisma.taskSubtask.findFirst.mockResolvedValue(null);
    tx.taskSubtask.create.mockResolvedValue(subtaskRow());

    const result = await service.create('user-1', 'task-1', { title: '子任务一' });

    expect(result).toMatchObject({ id: 'subtask-1', taskId: 'task-1', title: '子任务一' });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when the subtask limit is reached or the task is missing', async () => {
    const { service, prisma, events } = createService();
    prisma.taskSubtask.count.mockResolvedValue(50);

    await expect(service.create('user-1', 'task-1', { title: '子任务一' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    expect(events.publish).not.toHaveBeenCalled();

    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.create('user-1', 'missing', { title: '子任务一' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when creating a subtask fails in the database', async () => {
    const { service, prisma, tx, events } = createService();
    prisma.taskSubtask.count.mockResolvedValue(0);
    prisma.taskSubtask.findFirst.mockResolvedValue(null);
    tx.taskSubtask.create.mockRejectedValue(new Error('db down'));

    await expect(service.create('user-1', 'task-1', { title: '子任务一' })).rejects.toThrow(
      'db down',
    );
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after updating a subtask or toggling its completion', async () => {
    const { service, tx, events } = createService();
    tx.taskSubtask.update.mockResolvedValueOnce(subtaskRow({ isDone: true }));

    const toggled = await service.update('user-1', 'subtask-1', { isDone: true });

    expect(toggled.isDone).toBe(true);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });

    tx.taskSubtask.update.mockResolvedValueOnce(
      subtaskRow({ isDone: true, title: '改名后的子任务' }),
    );
    const renamed = await service.update('user-1', 'subtask-1', { title: '改名后的子任务' });

    expect(renamed.title).toBe('改名后的子任务');
    expect(events.publish).toHaveBeenCalledTimes(2);
    expect(events.publish).toHaveBeenLastCalledWith('project-1', 'task.updated', {
      taskId: 'task-1',
    });
  });

  it('does not publish when updating a missing or archived subtask', async () => {
    const { service, prisma, access, events } = createService();
    prisma.taskSubtask.findUnique.mockResolvedValue(null);

    await expect(service.update('user-1', 'missing', { isDone: true })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(events.publish).not.toHaveBeenCalled();

    prisma.taskSubtask.findUnique.mockResolvedValue({
      ...subtaskRow(),
      task: { id: 'task-1', title: '任务一', projectId: 'project-1', deletedAt: null },
    });
    access.getContext.mockResolvedValue({
      projectId: 'project-1',
      role: 'OWNER',
      permissions: [],
      overrides: null,
      archived: true,
    });

    await expect(service.update('user-1', 'subtask-1', { isDone: true })).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when the user has no access to the project', async () => {
    const { service, access, events } = createService();
    access.getContext.mockRejectedValue(new DomainError('NOT_FOUND', 404, 'Project not found'));

    await expect(service.create('outsider', 'task-1', { title: '子任务一' })).rejects.toMatchObject(
      { code: 'NOT_FOUND', status: 404 },
    );
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after deleting a subtask', async () => {
    const { service, tx, events } = createService();
    tx.taskSubtask.delete.mockResolvedValue(subtaskRow());

    await service.remove('user-1', 'subtask-1');

    expect(tx.taskSubtask.delete).toHaveBeenCalledWith({ where: { id: 'subtask-1' } });
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when deleting an archived subtask fails permission checks', async () => {
    const { service, access, events } = createService();
    access.getContext.mockResolvedValue({
      projectId: 'project-1',
      role: 'OWNER',
      permissions: [],
      overrides: null,
      archived: true,
    });

    await expect(service.remove('user-1', 'subtask-1')).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });
});
