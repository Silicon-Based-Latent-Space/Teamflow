import { DomainError } from '../../common/domain-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { NotificationsService } from '../notifications/notifications.service';
import type { AccessService } from '../permissions/access.service';
import { CommentsService } from './comments.service';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

const COMMENT_BODY: Record<string, unknown> = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '一条评论' }] }],
};

const MENTION_BODY: Record<string, unknown> = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '回复 ' },
        { type: 'mention', attrs: { id: 'user-5', label: '被提及者' } },
      ],
    },
  ],
};

function commentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'comment-1',
    taskId: 'task-1',
    authorId: 'user-1',
    parentId: null,
    body: COMMENT_BODY,
    bodyText: '一条评论',
    mentions: [],
    deletedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    author: { id: 'user-1', name: '作者', avatarUrl: null },
    parent: null,
    reactions: [],
    _count: { replies: 0 },
    task: { id: 'task-1', projectId: 'project-1', title: '任务一', deletedAt: null },
    ...overrides,
  };
}

function createService() {
  const tx = {
    taskComment: { create: jest.fn(), update: jest.fn() },
    taskWatcher: { upsert: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn() },
    taskComment: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: tx.taskComment.create,
      update: tx.taskComment.update,
    },
    taskWatcher: tx.taskWatcher,
    projectMember: { findMany: jest.fn() },
    commentReaction: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() },
    user: { findUnique: jest.fn() },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const access = { getContext: jest.fn() };
  const activities = { record: jest.fn() };
  const notifications = { create: jest.fn(), createMany: jest.fn() };
  const events = { publish: jest.fn() };

  access.getContext.mockResolvedValue({
    projectId: 'project-1',
    role: 'MEMBER',
    permissions: [],
    overrides: null,
    archived: false,
  });
  activities.record.mockResolvedValue(undefined);
  prisma.projectMember.findMany.mockResolvedValue([]);
  notifications.create.mockResolvedValue(undefined);
  notifications.createMany.mockResolvedValue(undefined);
  events.publish.mockResolvedValue(undefined);

  const service = new CommentsService(
    prisma as unknown as PrismaService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    notifications as unknown as NotificationsService,
    events as unknown as BoardEventsService,
  );
  return { service, prisma, tx, access, activities, notifications, events };
}

describe('CommentsService', () => {
  it('publishes task.updated once after creating a comment and its notifications', async () => {
    const { service, prisma, tx, notifications, events, activities } = createService();
    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: '任务一',
      assigneeId: null,
      projectId: 'project-1',
      watchers: [],
    });
    tx.taskComment.create.mockResolvedValue(commentRow());
    tx.taskWatcher.upsert.mockResolvedValue({});

    const result = await service.create('user-1', 'task-1', { body: COMMENT_BODY });

    expect(result.id).toBe('comment-1');
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(notifications.createMany).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
    expect(notifications.createMany.mock.invocationCallOrder[0]).toBeLessThan(
      events.publish.mock.invocationCallOrder[0]!,
    );
  });

  it('publishes task.updated once after creating a reply and mention notifications', async () => {
    const { service, prisma, tx, notifications, events } = createService();
    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: '任务一',
      assigneeId: 'user-3',
      projectId: 'project-1',
      watchers: [{ userId: 'user-4' }],
    });
    prisma.taskComment.findFirst.mockResolvedValue({
      id: 'comment-root',
      parentId: null,
      authorId: 'user-2',
    });
    prisma.projectMember.findMany
      .mockResolvedValueOnce([{ userId: 'user-5' }])
      .mockResolvedValueOnce([
        { userId: 'user-5' },
        { userId: 'user-2' },
        { userId: 'user-3' },
        { userId: 'user-4' },
      ]);
    tx.taskComment.create.mockResolvedValue(
      commentRow({
        id: 'comment-reply',
        parentId: 'comment-root',
        body: MENTION_BODY,
        bodyText: '回复 被提及者',
        parent: { id: 'comment-root', authorId: 'user-2', author: { name: '被回复者' } },
      }),
    );
    tx.taskWatcher.upsert.mockResolvedValue({});

    await service.create('user-1', 'task-1', { body: MENTION_BODY, parentId: 'comment-root' });

    expect(notifications.createMany).toHaveBeenCalledTimes(1);
    const entries = notifications.createMany.mock.calls[0]![0] as Array<{ type: string }>;
    expect(entries.map((entry) => entry.type).sort()).toEqual([
      'COMMENT_REPLY',
      'MENTION',
      'TASK_COMMENTED',
      'TASK_COMMENTED',
    ]);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
    expect(notifications.createMany.mock.invocationCallOrder[0]).toBeLessThan(
      events.publish.mock.invocationCallOrder[0]!,
    );
  });

  it('does not publish when creating a comment fails', async () => {
    const { service, prisma, tx, events } = createService();
    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: '任务一',
      assigneeId: null,
      projectId: 'project-1',
      watchers: [],
    });
    tx.taskComment.create.mockRejectedValue(new Error('db down'));

    await expect(service.create('user-1', 'task-1', { body: COMMENT_BODY })).rejects.toThrow(
      'db down',
    );
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when the commenter is not a project member', async () => {
    const { service, prisma, access, events } = createService();
    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: '任务一',
      assigneeId: null,
      projectId: 'project-1',
      watchers: [],
    });
    access.getContext.mockRejectedValue(new DomainError('NOT_FOUND', 404, 'Project not found'));

    await expect(
      service.create('outsider', 'task-1', { body: COMMENT_BODY }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after updating a comment', async () => {
    const { service, prisma, tx, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow());
    tx.taskComment.update.mockResolvedValue(
      commentRow({
        body: MENTION_BODY,
        bodyText: '更新后的评论',
        updatedAt: new Date(CREATED_AT.getTime() + 5000),
      }),
    );

    const result = await service.update('user-1', 'comment-1', { body: MENTION_BODY });

    expect(result.id).toBe('comment-1');
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when a non-author tries to edit or delete a comment', async () => {
    const { service, prisma, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow({ authorId: 'user-2' }));

    await expect(
      service.update('user-1', 'comment-1', { body: COMMENT_BODY }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(service.remove('user-1', 'comment-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when updating or deleting in an archived project', async () => {
    const { service, prisma, access, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow());
    access.getContext.mockResolvedValue({
      projectId: 'project-1',
      role: 'OWNER',
      permissions: ['comment:moderate'],
      overrides: null,
      archived: true,
    });

    await expect(
      service.update('user-1', 'comment-1', { body: COMMENT_BODY }),
    ).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED', status: 409 });
    await expect(service.remove('user-1', 'comment-1')).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after deleting a comment', async () => {
    const { service, prisma, tx, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow());
    tx.taskComment.update.mockResolvedValue(commentRow({ deletedAt: new Date() }));

    await service.remove('user-1', 'comment-1');

    expect(tx.taskComment.update).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('publishes task.updated once after adding a reaction, following its notification', async () => {
    const { service, prisma, notifications, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow({ authorId: 'user-2' }));
    prisma.commentReaction.upsert.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue({ name: '回应者' });
    prisma.commentReaction.findMany.mockResolvedValue([
      { emoji: '👍', userId: 'user-1', user: { name: '回应者' } },
    ]);

    const result = await service.addReaction('user-1', 'comment-1', '👍');

    expect(result.reactions).toEqual([
      { emoji: '👍', count: 1, reactedByMe: true, userNames: ['回应者'] },
    ]);
    expect(notifications.create).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
    expect(notifications.create.mock.invocationCallOrder[0]).toBeLessThan(
      events.publish.mock.invocationCallOrder[0]!,
    );
  });

  it('does not publish when the reaction target comment is missing', async () => {
    const { service, prisma, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(null);

    await expect(service.addReaction('user-1', 'missing', '👍')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after removing a reaction', async () => {
    const { service, prisma, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow());
    prisma.commentReaction.deleteMany.mockResolvedValue({ count: 1 });
    prisma.commentReaction.findMany.mockResolvedValue([]);

    const result = await service.removeReaction('user-1', 'comment-1', '👍');

    expect(result.reactions).toEqual([]);
    expect(prisma.commentReaction.deleteMany).toHaveBeenCalledWith({
      where: { commentId: 'comment-1', userId: 'user-1', emoji: '👍' },
    });
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when removing a reaction fails in the database', async () => {
    const { service, prisma, events } = createService();
    prisma.taskComment.findUnique.mockResolvedValue(commentRow());
    prisma.commentReaction.deleteMany.mockRejectedValue(new Error('db down'));

    await expect(service.removeReaction('user-1', 'comment-1', '👍')).rejects.toThrow('db down');
    expect(events.publish).not.toHaveBeenCalled();
  });
});
