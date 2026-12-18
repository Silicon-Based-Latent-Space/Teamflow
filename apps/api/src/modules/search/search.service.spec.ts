import type { PrismaService } from '../../prisma/prisma.service';
import { SearchService } from './search.service';

type MockFn = jest.Mock;

interface PrismaMock {
  projectMember: { findMany: MockFn };
  project: { findMany: MockFn };
  task: { findMany: MockFn };
}

function createHarness() {
  const prisma: PrismaMock = {
    projectMember: { findMany: jest.fn() },
    project: { findMany: jest.fn() },
    task: { findMany: jest.fn() },
  };
  const service = new SearchService(prisma as unknown as PrismaService);
  return { service, prisma };
}

describe('SearchService', () => {
  it('returns empty results immediately when the user belongs to no projects', async () => {
    const { service, prisma } = createHarness();
    prisma.projectMember.findMany.mockResolvedValueOnce([]);

    const result = await service.search('user-1', '登录', 6);

    expect(prisma.projectMember.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { projectId: true },
    });
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(prisma.task.findMany).not.toHaveBeenCalled();
    expect(result).toEqual({ projects: [], tasks: [], members: [] });
  });

  it('scopes projects, tasks and member queries to the memberships and passes limit through', async () => {
    const { service, prisma } = createHarness();
    prisma.projectMember.findMany
      .mockResolvedValueOnce([{ projectId: 'p1' }, { projectId: 'p2' }])
      .mockResolvedValueOnce([]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.task.findMany.mockResolvedValue([]);

    const result = await service.search('user-1', '登录', 4);

    const projectIds = ['p1', 'p2'];
    expect(prisma.projectMember.findMany).toHaveBeenNthCalledWith(1, {
      where: { userId: 'user-1' },
      select: { projectId: true },
    });
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: projectIds },
        OR: [
          { name: { contains: '登录', mode: 'insensitive' } },
          { description: { contains: '登录', mode: 'insensitive' } },
        ],
      },
      select: { id: true, name: true, description: true, color: true, archivedAt: true },
      take: 4,
      orderBy: { updatedAt: 'desc' },
    });
    expect(prisma.task.findMany).toHaveBeenCalledWith({
      where: {
        projectId: { in: projectIds },
        deletedAt: null,
        title: { contains: '登录', mode: 'insensitive' },
      },
      select: {
        id: true,
        title: true,
        projectId: true,
        columnId: true,
        priority: true,
        dueDate: true,
        completedAt: true,
        project: { select: { name: true, color: true } },
        column: { select: { name: true } },
      },
      take: 4,
      orderBy: { updatedAt: 'desc' },
    });
    expect(prisma.projectMember.findMany).toHaveBeenNthCalledWith(2, {
      where: {
        projectId: { in: projectIds },
        OR: [
          { user: { name: { contains: '登录', mode: 'insensitive' } } },
          { user: { email: { contains: '登录', mode: 'insensitive' } } },
        ],
      },
      select: {
        userId: true,
        user: { select: { name: true, email: true, avatarUrl: true } },
        project: { select: { id: true, name: true } },
      },
      take: 8,
    });
    expect(result).toEqual({ projects: [], tasks: [], members: [] });
  });

  it('maps project and task rows to search result shapes', async () => {
    const { service, prisma } = createHarness();
    const dueDate = new Date('2026-12-25T00:00:00.000Z');
    const completedAt = new Date('2026-12-10T00:00:00.000Z');
    const archivedAt = new Date('2026-12-05T00:00:00.000Z');
    prisma.projectMember.findMany
      .mockResolvedValueOnce([{ projectId: 'p1' }, { projectId: 'p2' }])
      .mockResolvedValueOnce([]);
    prisma.project.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: '登录重构',
        description: '登录相关问题',
        color: '#6366F1',
        archivedAt: null,
      },
      {
        id: 'p2',
        name: '旧登录项目',
        description: null,
        color: '#10B981',
        archivedAt,
      },
    ]);
    prisma.task.findMany.mockResolvedValue([
      {
        id: 't1',
        title: '实现登录页',
        projectId: 'p1',
        columnId: 'c1',
        priority: 'HIGH',
        dueDate,
        completedAt: null,
        project: { name: '登录重构', color: '#6366F1' },
        column: { name: '待办' },
      },
      {
        id: 't2',
        title: '登录回归测试',
        projectId: 'p2',
        columnId: 'c2',
        priority: 'LOW',
        dueDate: null,
        completedAt,
        project: { name: '旧登录项目', color: '#10B981' },
        column: { name: '已完成' },
      },
    ]);

    const result = await service.search('user-1', '登录', 6);

    expect(result.projects).toEqual([
      {
        id: 'p1',
        name: '登录重构',
        description: '登录相关问题',
        color: '#6366F1',
        archived: false,
      },
      {
        id: 'p2',
        name: '旧登录项目',
        description: null,
        color: '#10B981',
        archived: true,
      },
    ]);
    expect(result.tasks).toEqual([
      {
        id: 't1',
        title: '实现登录页',
        projectId: 'p1',
        projectName: '登录重构',
        projectColor: '#6366F1',
        columnId: 'c1',
        columnName: '待办',
        priority: 'HIGH',
        dueDate,
        completedAt: null,
      },
      {
        id: 't2',
        title: '登录回归测试',
        projectId: 'p2',
        projectName: '旧登录项目',
        projectColor: '#10B981',
        columnId: 'c2',
        columnName: '已完成',
        priority: 'LOW',
        dueDate: null,
        completedAt,
      },
    ]);
    expect(result.members).toEqual([]);
  });

  it('aggregates members by userId, merges unique projects and slices to the limit', async () => {
    const { service, prisma } = createHarness();
    const zhang = {
      name: '张三',
      email: 'zhangsan@example.com',
      avatarUrl: 'https://cdn.example.com/zhang.png',
    };
    const li = { name: '李四', email: 'lisi@example.com', avatarUrl: null };
    const wang = { name: '王五', email: 'wangwu@example.com', avatarUrl: null };
    prisma.projectMember.findMany
      .mockResolvedValueOnce([{ projectId: 'p1' }, { projectId: 'p2' }])
      .mockResolvedValueOnce([
        {
          userId: 'u1',
          user: zhang,
          project: { id: 'p1', name: '项目一' },
        },
        {
          userId: 'u1',
          user: zhang,
          project: { id: 'p2', name: '项目二' },
        },
        {
          userId: 'u1',
          user: zhang,
          project: { id: 'p1', name: '项目一' },
        },
        {
          userId: 'u2',
          user: li,
          project: { id: 'p1', name: '项目一' },
        },
        {
          userId: 'u3',
          user: wang,
          project: { id: 'p2', name: '项目二' },
        },
      ]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.task.findMany.mockResolvedValue([]);

    const result = await service.search('user-1', '张', 2);

    expect(prisma.projectMember.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ take: 4 }),
    );
    expect(result.members).toEqual([
      {
        userId: 'u1',
        name: '张三',
        email: 'zhangsan@example.com',
        avatarUrl: 'https://cdn.example.com/zhang.png',
        projects: [
          { id: 'p1', name: '项目一' },
          { id: 'p2', name: '项目二' },
        ],
      },
      {
        userId: 'u2',
        name: '李四',
        email: 'lisi@example.com',
        avatarUrl: null,
        projects: [{ id: 'p1', name: '项目一' }],
      },
    ]);
  });
});
