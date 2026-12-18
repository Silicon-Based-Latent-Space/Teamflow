import type { ProjectRole } from '@teamflow/shared/enums';
import { runWithRequestCache } from '../../common/request-cache';
import type { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from './access.service';

interface MembershipFixture {
  role: ProjectRole;
  permissionOverrides: Record<string, boolean> | null;
  project: { archivedAt: Date | null };
}

interface MembershipQuery {
  where: { projectId_userId: { projectId: string; userId: string } };
}

interface IdQuery {
  where: { id: string };
}

function membership(
  role: ProjectRole,
  options: { archived?: boolean; overrides?: Record<string, boolean> | null } = {},
): MembershipFixture {
  return {
    role,
    permissionOverrides: options.overrides ?? null,
    project: {
      archivedAt: options.archived ? new Date('2026-01-01T00:00:00.000Z') : null,
    },
  };
}

function createPrismaMock() {
  return {
    projectMember: {
      findUnique: jest.fn<Promise<MembershipFixture | null>, [MembershipQuery]>(),
    },
    boardColumn: {
      findUnique: jest.fn<Promise<{ projectId: string } | null>, [IdQuery]>(),
    },
    task: {
      findUnique: jest.fn<Promise<{ projectId: string } | null>, [IdQuery]>(),
    },
    taskComment: {
      findUnique: jest.fn<Promise<{ task: { projectId: string } } | null>, [IdQuery]>(),
    },
    taskSubtask: {
      findUnique: jest.fn<Promise<{ task: { projectId: string } } | null>, [IdQuery]>(),
    },
    attachment: {
      findUnique: jest.fn<Promise<{ task: { projectId: string } } | null>, [IdQuery]>(),
    },
    weeklyReport: {
      findUnique: jest.fn<Promise<{ projectId: string } | null>, [IdQuery]>(),
    },
  };
}

function setup() {
  const prisma = createPrismaMock();
  const service = new AccessService(prisma as unknown as PrismaService);
  return { prisma, service };
}

describe('AccessService', () => {
  it('queries membership once for repeated getContext calls inside one request', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique.mockResolvedValue(
      membership('ADMIN', { overrides: { 'member:invite': false } }),
    );

    const result = await runWithRequestCache(async () => {
      const first = await service.getContext('user-a', 'project-1');
      const second = await service.getContext('user-a', 'project-1');
      return { first, second };
    });

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(1);
    expect(result.first).toBe(result.second);
    expect(result.first).toMatchObject({
      projectId: 'project-1',
      role: 'ADMIN',
      archived: false,
      overrides: { 'member:invite': false },
    });
    expect(result.first.permissions).toContain('task:update');
    expect(result.first.permissions).not.toContain('member:invite');
  });

  it('coalesces concurrent getContext calls within the same request', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique.mockResolvedValue(membership('MEMBER'));

    const [first, second] = await runWithRequestCache(() =>
      Promise.all([
        service.getContext('user-a', 'project-1'),
        service.getContext('user-a', 'project-1'),
      ]),
    );

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
  });

  it('queries ownership once for repeated resolveProjectId calls on the same resource in one request', async () => {
    const { prisma, service } = setup();
    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-task' });
    prisma.boardColumn.findUnique.mockResolvedValue({ projectId: 'project-column' });
    prisma.taskComment.findUnique.mockResolvedValue({ task: { projectId: 'project-comment' } });
    prisma.taskSubtask.findUnique.mockResolvedValue({ task: { projectId: 'project-subtask' } });
    prisma.attachment.findUnique.mockResolvedValue({ task: { projectId: 'project-attachment' } });
    prisma.weeklyReport.findUnique.mockResolvedValue({ projectId: 'project-report' });

    const resolved = await runWithRequestCache(async () => {
      const taskFirst = await service.resolveProjectId({ taskId: 'task-1' });
      const taskSecond = await service.resolveProjectId({ taskId: 'task-1' });
      return {
        taskFirst,
        taskSecond,
        column: await service.resolveProjectId({ columnId: 'column-1' }),
        comment: await service.resolveProjectId({ commentId: 'comment-1' }),
        subtask: await service.resolveProjectId({ subtaskId: 'subtask-1' }),
        attachment: await service.resolveProjectId({ attachmentId: 'attachment-1' }),
        report: await service.resolveProjectId({ reportId: 'report-1' }),
        direct: await service.resolveProjectId({ projectId: 'project-direct' }),
        empty: await service.resolveProjectId({}),
      };
    });

    expect(prisma.task.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.boardColumn.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.taskComment.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.taskSubtask.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.attachment.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.weeklyReport.findUnique).toHaveBeenCalledTimes(1);
    expect(resolved.taskFirst).toBe('project-task');
    expect(resolved.taskSecond).toBe('project-task');
    expect(resolved.column).toBe('project-column');
    expect(resolved.comment).toBe('project-comment');
    expect(resolved.subtask).toBe('project-subtask');
    expect(resolved.attachment).toBe('project-attachment');
    expect(resolved.report).toBe('project-report');
    expect(resolved.direct).toBe('project-direct');
    expect(resolved.empty).toBeNull();
  });

  it('does not share cached data between independent requests for different users or projects', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique.mockImplementation(async ({ where }) => {
      const { userId, projectId } = where.projectId_userId;
      if (userId === 'user-a' && projectId === 'project-1') return membership('OWNER');
      if (userId === 'user-b' && projectId === 'project-2') {
        return membership('VIEWER', { archived: true });
      }
      return null;
    });

    const [forA, forB] = await Promise.all([
      runWithRequestCache(() => service.getContext('user-a', 'project-1')),
      runWithRequestCache(() => service.getContext('user-b', 'project-2')),
    ]);

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(2);
    expect(forA).toMatchObject({ projectId: 'project-1', role: 'OWNER', archived: false });
    expect(forA.permissions).toContain('project:delete');
    expect(forB).toMatchObject({ projectId: 'project-2', role: 'VIEWER', archived: true });
    expect(forB.permissions).not.toContain('task:update');
  });

  it('re-queries in the next request so membership or role changes take effect immediately', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique
      .mockResolvedValueOnce(membership('ADMIN'))
      .mockResolvedValueOnce(membership('MEMBER'))
      .mockResolvedValueOnce(null);

    const first = await runWithRequestCache(() => service.getContext('user-a', 'project-1'));
    const second = await runWithRequestCache(() => service.getContext('user-a', 'project-1'));
    await expect(
      runWithRequestCache(() => service.getContext('user-a', 'project-1')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(3);
    expect(first.role).toBe('ADMIN');
    expect(second.role).toBe('MEMBER');
  });

  it('caches different keys independently within the same request', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique.mockImplementation(async ({ where }) => {
      const { userId, projectId } = where.projectId_userId;
      if (userId === 'user-a' && projectId === 'project-1') return membership('OWNER');
      if (userId === 'user-a' && projectId === 'project-2') return membership('MEMBER');
      if (userId === 'user-b' && projectId === 'project-1') return membership('VIEWER');
      return null;
    });
    prisma.task.findUnique.mockImplementation(async ({ where }) => ({
      projectId: where.id === 'task-1' ? 'project-1' : 'project-2',
    }));
    prisma.boardColumn.findUnique.mockResolvedValue({ projectId: 'project-column' });

    const result = await runWithRequestCache(async () => {
      const ctxA1 = await service.getContext('user-a', 'project-1');
      const ctxA2 = await service.getContext('user-a', 'project-2');
      const ctxB1 = await service.getContext('user-b', 'project-1');
      const ctxA1Again = await service.getContext('user-a', 'project-1');
      const task1 = await service.resolveProjectId({ taskId: 'task-1' });
      const task2 = await service.resolveProjectId({ taskId: 'task-2' });
      const columnWithSameId = await service.resolveProjectId({ columnId: 'task-1' });
      return { ctxA1, ctxA2, ctxB1, ctxA1Again, task1, task2, columnWithSameId };
    });

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(3);
    expect(prisma.task.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.boardColumn.findUnique).toHaveBeenCalledTimes(1);
    expect(result.ctxA1.role).toBe('OWNER');
    expect(result.ctxA2.role).toBe('MEMBER');
    expect(result.ctxB1.role).toBe('VIEWER');
    expect(result.ctxA1Again).toBe(result.ctxA1);
    expect(result.task1).toBe('project-1');
    expect(result.task2).toBe('project-2');
    expect(result.columnWithSameId).toBe('project-column');
  });

  it('does not cache failed lookups and lets later calls in the same request retry', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(membership('MEMBER'));
    prisma.task.findUnique
      .mockRejectedValueOnce(new Error('db unavailable'))
      .mockResolvedValueOnce({ projectId: 'project-1' });

    await runWithRequestCache(async () => {
      await expect(service.getContext('user-a', 'project-1')).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
      const context = await service.getContext('user-a', 'project-1');
      expect(context).toMatchObject({ projectId: 'project-1', role: 'MEMBER' });

      await expect(service.resolveProjectId({ taskId: 'task-1' })).rejects.toThrow(
        'db unavailable',
      );
      await expect(service.resolveProjectId({ taskId: 'task-1' })).resolves.toBe('project-1');
    });

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.task.findUnique).toHaveBeenCalledTimes(2);
  });

  it('caches negative resource lookups inside the same request', async () => {
    const { prisma, service } = setup();
    prisma.task.findUnique.mockResolvedValue(null);

    const [first, second] = await runWithRequestCache(() =>
      Promise.all([
        service.resolveProjectId({ taskId: 'missing-task' }),
        service.resolveProjectId({ taskId: 'missing-task' }),
      ]),
    );

    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(prisma.task.findUnique).toHaveBeenCalledTimes(1);
  });

  it('falls back to direct queries without caching outside a request context', async () => {
    const { prisma, service } = setup();
    prisma.projectMember.findUnique.mockResolvedValue(membership('MEMBER'));
    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-1' });

    await service.getContext('user-a', 'project-1');
    await service.getContext('user-a', 'project-1');
    await service.resolveProjectId({ taskId: 'task-1' });
    await service.resolveProjectId({ taskId: 'task-1' });

    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.task.findUnique).toHaveBeenCalledTimes(2);
  });
});
