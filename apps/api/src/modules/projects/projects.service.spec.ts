import { PROJECT_TEMPLATES, type ProjectRole } from '@teamflow/shared/enums';
import { initialPositions } from '@teamflow/shared/fractional';
import { resolvePermissions, type PermissionOverrides } from '@teamflow/shared/permissions';
import type { ProjectAccessContext } from '../../common/auth.types';
import { DomainError } from '../../common/domain-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { AccessService } from '../permissions/access.service';
import type { StorageService } from '../storage/storage.service';
import { ProjectsService } from './projects.service';

const FIXED_NOW = new Date('2026-12-20T08:00:00.000Z');
const CREATED_AT = new Date('2026-12-01T00:00:00.000Z');

type MockFn = jest.Mock;

interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  color: string;
  ownerId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaMock {
  project: { create: MockFn; findUnique: MockFn; update: MockFn; delete: MockFn };
  projectMember: { findMany: MockFn; create: MockFn; count: MockFn };
  boardColumn: { create: MockFn; findMany: MockFn };
  task: { createMany: MockFn; groupBy: MockFn; count: MockFn; findMany: MockFn };
  attachment: { findMany: MockFn };
  $transaction: MockFn;
}

function projectRow(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: 'project-1',
    name: '演示项目',
    description: null,
    color: '#6366F1',
    ownerId: 'owner-1',
    archivedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function accessContext(
  role: ProjectRole,
  options: { overrides?: PermissionOverrides | null; archived?: boolean } = {},
): ProjectAccessContext {
  return {
    projectId: 'project-1',
    role,
    permissions: resolvePermissions(role, options.overrides),
    overrides: options.overrides ?? null,
    archived: options.archived ?? false,
  };
}

function createHarness() {
  const prisma: PrismaMock = {
    project: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    projectMember: { findMany: jest.fn(), create: jest.fn(), count: jest.fn() },
    boardColumn: { create: jest.fn(), findMany: jest.fn() },
    task: {
      createMany: jest.fn(),
      groupBy: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
    },
    attachment: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (input: unknown): Promise<unknown> => {
    if (typeof input === 'function') {
      return (input as (tx: PrismaMock) => Promise<unknown>)(prisma);
    }
    return Promise.all(input as Array<Promise<unknown>>);
  });

  const access = { getContext: jest.fn() };
  access.getContext.mockResolvedValue(accessContext('OWNER'));
  const activities = { record: jest.fn().mockResolvedValue(undefined) };
  const events = { publish: jest.fn().mockResolvedValue(undefined) };
  const storage = { deleteMany: jest.fn().mockResolvedValue(undefined) };

  const service = new ProjectsService(
    prisma as unknown as PrismaService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    events as unknown as BoardEventsService,
    storage as unknown as StorageService,
  );
  return { service, prisma, access, activities, events, storage };
}

function activityInput(activities: { record: MockFn }, index = 0): Record<string, unknown> {
  const call = activities.record.mock.calls[index] as unknown as
    [unknown, Record<string, unknown>] | undefined;
  return call?.[1] ?? {};
}

function primeCounts(
  prisma: PrismaMock,
  counts: { members: number; tasks: number; completed: number; myOpen: number },
): void {
  prisma.projectMember.count.mockResolvedValue(counts.members);
  prisma.task.count
    .mockResolvedValueOnce(counts.tasks)
    .mockResolvedValueOnce(counts.completed)
    .mockResolvedValueOnce(counts.myOpen);
}

interface BoardTaskRow {
  id: string;
  projectId: string;
  columnId: string;
  title: string;
  priority: string;
  assigneeId: string | null;
  assignee: { id: string; name: string; avatarUrl: string | null } | null;
  dueDate: Date | null;
  estimateMinutes: number | null;
  actualMinutes: number | null;
  recurrence: string;
  labels: string[];
  position: string;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  subtasks: Array<{ isDone: boolean }>;
  blockedByDependencies: Array<{
    blockedBy: { completedAt: Date | null; deletedAt: Date | null };
  }>;
  blockingDependencies: Array<{ task: { completedAt: Date | null; deletedAt: Date | null } }>;
  _count: { comments: number; attachments: number };
}

function boardTask(overrides: Partial<BoardTaskRow> = {}): BoardTaskRow {
  return {
    id: 'task-1',
    projectId: 'project-1',
    columnId: 'col-1',
    title: '任务',
    priority: 'MEDIUM',
    assigneeId: null,
    assignee: null,
    dueDate: null,
    estimateMinutes: null,
    actualMinutes: null,
    recurrence: 'NONE',
    labels: [],
    position: '000000000001',
    completedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    subtasks: [],
    blockedByDependencies: [],
    blockingDependencies: [],
    _count: { comments: 0, attachments: 0 },
    ...overrides,
  };
}

describe('ProjectsService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('creates a blank project with OWNER membership, initial columns, defaults and activity in one transaction', async () => {
    const { service, prisma, activities } = createHarness();
    const created = projectRow({ id: 'project-1', name: '新项目' });
    prisma.project.create.mockResolvedValue(created);
    let columnSeq = 0;
    prisma.boardColumn.create.mockImplementation(
      async ({ data }: { data: { name: string; isDone: boolean; position: string } }) => {
        columnSeq += 1;
        return {
          id: `col-${columnSeq}`,
          projectId: 'project-1',
          ...data,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
        };
      },
    );

    const result = await service.create('owner-1', { name: '新项目' });

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function));
    expect(prisma.project.create).toHaveBeenCalledWith({
      data: {
        name: '新项目',
        description: null,
        color: '#6366F1',
        ownerId: 'owner-1',
      },
    });
    expect(prisma.projectMember.create).toHaveBeenCalledWith({
      data: { projectId: 'project-1', userId: 'owner-1', role: 'OWNER' },
    });

    const positions = initialPositions(3);
    const columnCalls = prisma.boardColumn.create.mock.calls as unknown as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(columnCalls.map((call) => call[0].data)).toEqual([
      { projectId: 'project-1', name: '待办', isDone: false, position: positions[0] },
      { projectId: 'project-1', name: '进行中', isDone: false, position: positions[1] },
      { projectId: 'project-1', name: '已完成', isDone: true, position: positions[2] },
    ]);
    expect(prisma.task.createMany).not.toHaveBeenCalled();
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'owner-1',
      type: 'PROJECT_CREATED',
      payload: { name: '新项目', template: 'BLANK' },
    });
    expect(result).toMatchObject({
      id: 'project-1',
      name: '新项目',
      description: null,
      color: '#6366F1',
      ownerId: 'owner-1',
      myRole: 'OWNER',
      archived: false,
      memberCount: 1,
      taskCount: 0,
      completedTaskCount: 0,
      myOpenTaskCount: 0,
    });
  });

  it('seeds template columns and tasks into the first column', async () => {
    const { service, prisma, activities } = createHarness();
    prisma.project.create.mockResolvedValue(
      projectRow({
        id: 'project-2',
        name: '课程设计',
        description: '毕业设计项目',
        color: '#10B981',
        ownerId: 'owner-1',
      }),
    );
    let columnSeq = 0;
    prisma.boardColumn.create.mockImplementation(
      async ({ data }: { data: { name: string; isDone: boolean; position: string } }) => {
        columnSeq += 1;
        return {
          id: `col-${columnSeq}`,
          projectId: 'project-2',
          ...data,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
        };
      },
    );

    const result = await service.create('owner-1', {
      name: '课程设计',
      description: '毕业设计项目',
      color: '#10B981',
      template: 'COURSE',
    });

    const template = PROJECT_TEMPLATES.find((item) => item.id === 'COURSE');
    if (!template) throw new Error('COURSE template missing');
    const columnPositions = initialPositions(template.columns.length);
    const columnCalls = prisma.boardColumn.create.mock.calls as unknown as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(columnCalls).toHaveLength(3);
    expect(columnCalls.map((call) => call[0].data.position)).toEqual(columnPositions);
    expect(columnCalls.map((call) => call[0].data.name)).toEqual(
      template.columns.map((column) => column.name),
    );

    const taskPositions = initialPositions(template.tasks.length);
    expect(prisma.task.createMany).toHaveBeenCalledTimes(1);
    const taskCalls = prisma.task.createMany.mock.calls as unknown as Array<
      [{ data: Array<Record<string, unknown>> }]
    >;
    expect(taskCalls[0]?.[0].data).toEqual(
      template.tasks.map((task, index) => ({
        projectId: 'project-2',
        columnId: 'col-1',
        title: task.title,
        priority: task.priority,
        labels: [...task.labels],
        createdById: 'owner-1',
        position: taskPositions[index],
      })),
    );
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-2',
      type: 'PROJECT_CREATED',
      payload: { name: '课程设计', template: 'COURSE' },
    });
    expect(result).toMatchObject({
      id: 'project-2',
      description: '毕业设计项目',
      color: '#10B981',
      myRole: 'OWNER',
      taskCount: template.tasks.length,
      completedTaskCount: 0,
      myOpenTaskCount: 0,
      memberCount: 1,
    });
  });

  it('lists projects with merged groupBy statistics and scopes to archived flag', async () => {
    const { service, prisma } = createHarness();
    const updatedA = new Date('2026-12-10T00:00:00.000Z');
    const updatedB = new Date('2026-12-09T00:00:00.000Z');
    prisma.projectMember.findMany.mockResolvedValue([
      {
        projectId: 'p1',
        role: 'OWNER',
        project: {
          ...projectRow({ id: 'p1', name: '项目一', updatedAt: updatedA }),
          _count: { members: 3, tasks: 5 },
        },
      },
      {
        projectId: 'p2',
        role: 'ADMIN',
        project: {
          ...projectRow({
            id: 'p2',
            name: '项目二',
            ownerId: 'other-owner',
            archivedAt: FIXED_NOW,
            updatedAt: updatedB,
          }),
          _count: { members: 2, tasks: 4 },
        },
      },
    ]);
    prisma.task.groupBy
      .mockResolvedValueOnce([
        { projectId: 'p1', _count: { _all: 2 } },
        { projectId: 'p2', _count: { _all: 4 } },
      ])
      .mockResolvedValueOnce([{ projectId: 'p1', _count: { _all: 1 } }]);

    const result = await service.list('owner-1', false);

    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner-1', project: { archivedAt: null } },
      include: {
        project: {
          include: {
            _count: {
              select: {
                members: true,
                tasks: { where: { deletedAt: null } },
              },
            },
          },
        },
      },
      orderBy: { project: { updatedAt: 'desc' } },
    });
    const projectIds = ['p1', 'p2'];
    expect(prisma.task.groupBy).toHaveBeenNthCalledWith(1, {
      by: ['projectId'],
      where: { projectId: { in: projectIds }, deletedAt: null, completedAt: { not: null } },
      _count: { _all: true },
    });
    expect(prisma.task.groupBy).toHaveBeenNthCalledWith(2, {
      by: ['projectId'],
      where: {
        projectId: { in: projectIds },
        deletedAt: null,
        completedAt: null,
        assigneeId: 'owner-1',
      },
      _count: { _all: true },
    });

    expect(result.items).toEqual([
      {
        id: 'p1',
        name: '项目一',
        description: null,
        color: '#6366F1',
        ownerId: 'owner-1',
        myRole: 'OWNER',
        archived: false,
        memberCount: 3,
        taskCount: 5,
        completedTaskCount: 2,
        myOpenTaskCount: 1,
        createdAt: CREATED_AT,
        updatedAt: updatedA,
      },
      {
        id: 'p2',
        name: '项目二',
        description: null,
        color: '#6366F1',
        ownerId: 'other-owner',
        myRole: 'ADMIN',
        archived: true,
        memberCount: 2,
        taskCount: 4,
        completedTaskCount: 4,
        myOpenTaskCount: 0,
        createdAt: CREATED_AT,
        updatedAt: updatedB,
      },
    ]);

    // archived=true 时只查询已归档项目
    prisma.projectMember.findMany.mockClear();
    prisma.task.groupBy.mockReset();
    prisma.task.groupBy.mockResolvedValue([]);
    await service.list('owner-1', true);
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'owner-1', project: { archivedAt: { not: null } } },
      }),
    );
  });

  it('returns an empty list without aggregate queries when the user has no projects', async () => {
    const { service, prisma } = createHarness();
    prisma.projectMember.findMany.mockResolvedValue([]);

    await expect(service.list('owner-1', false)).resolves.toEqual({ items: [] });
    expect(prisma.task.groupBy).not.toHaveBeenCalled();
  });

  it('returns project detail with role and counts, or 404 for missing projects and non-members', async () => {
    const { service, prisma, access } = createHarness();
    access.getContext.mockResolvedValueOnce(accessContext('VIEWER'));
    prisma.project.findUnique.mockResolvedValue(
      projectRow({ id: 'project-1', name: '详情项目', description: '描述' }),
    );
    primeCounts(prisma, { members: 5, tasks: 8, completed: 3, myOpen: 2 });

    const result = await service.get('viewer-1', 'project-1');
    expect(access.getContext).toHaveBeenCalledWith('viewer-1', 'project-1');
    expect(prisma.projectMember.count).toHaveBeenCalledWith({ where: { projectId: 'project-1' } });
    expect(prisma.task.count).toHaveBeenNthCalledWith(1, {
      where: { projectId: 'project-1', deletedAt: null },
    });
    expect(prisma.task.count).toHaveBeenNthCalledWith(2, {
      where: { projectId: 'project-1', deletedAt: null, completedAt: { not: null } },
    });
    expect(prisma.task.count).toHaveBeenNthCalledWith(3, {
      where: {
        projectId: 'project-1',
        deletedAt: null,
        completedAt: null,
        assigneeId: 'viewer-1',
      },
    });
    expect(result).toMatchObject({
      id: 'project-1',
      name: '详情项目',
      myRole: 'VIEWER',
      memberCount: 5,
      taskCount: 8,
      completedTaskCount: 3,
      myOpenTaskCount: 2,
    });

    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.project.findUnique.mockResolvedValueOnce(null);
    await expect(service.get('owner-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });

    access.getContext.mockRejectedValueOnce(new DomainError('NOT_FOUND', 404, 'Project not found'));
    prisma.project.findUnique.mockClear();
    await expect(service.get('stranger', 'project-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(prisma.project.findUnique).not.toHaveBeenCalled();
  });

  it('enforces field/archive permissions and blocks writes on archived projects', async () => {
    const { service, prisma, access } = createHarness();

    access.getContext.mockResolvedValueOnce(accessContext('MEMBER'));
    await expect(service.update('member-1', 'project-1', { name: '改名' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    access.getContext.mockResolvedValueOnce(accessContext('MEMBER'));
    await expect(service.update('member-1', 'project-1', { archived: true })).rejects.toMatchObject(
      { code: 'FORBIDDEN', status: 403 },
    );

    access.getContext.mockResolvedValueOnce(accessContext('OWNER', { archived: true }));
    await expect(service.update('owner-1', 'project-1', { name: '改名' })).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });

    access.getContext.mockResolvedValueOnce(accessContext('OWNER', { archived: true }));
    await expect(service.update('owner-1', 'project-1', { archived: true })).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('updates project fields and activity, and toggles archive state with distinct activity types', async () => {
    const { service, prisma, access, activities } = createHarness();

    access.getContext.mockResolvedValueOnce(accessContext('ADMIN'));
    prisma.project.update.mockResolvedValueOnce(
      projectRow({
        id: 'project-1',
        name: '新名称',
        description: '新描述',
        color: '#123456',
        updatedAt: FIXED_NOW,
      }),
    );
    primeCounts(prisma, { members: 4, tasks: 6, completed: 2, myOpen: 1 });

    const updated = await service.update('admin-1', 'project-1', {
      name: '新名称',
      description: '新描述',
      color: '#123456',
    });
    expect(prisma.project.update).toHaveBeenCalledWith({
      where: { id: 'project-1' },
      data: { name: '新名称', description: '新描述', color: '#123456' },
    });
    expect(activityInput(activities, 0)).toMatchObject({
      projectId: 'project-1',
      actorId: 'admin-1',
      type: 'PROJECT_UPDATED',
      payload: { name: '新名称' },
    });
    expect(updated).toMatchObject({
      name: '新名称',
      description: '新描述',
      color: '#123456',
      myRole: 'ADMIN',
      archived: false,
      memberCount: 4,
      taskCount: 6,
      completedTaskCount: 2,
      myOpenTaskCount: 1,
    });

    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.project.update.mockResolvedValueOnce(
      projectRow({ id: 'project-1', name: '新名称', archivedAt: FIXED_NOW }),
    );
    primeCounts(prisma, { members: 4, tasks: 6, completed: 2, myOpen: 1 });
    const archived = await service.update('owner-1', 'project-1', { archived: true });
    expect(prisma.project.update).toHaveBeenLastCalledWith({
      where: { id: 'project-1' },
      data: { archivedAt: FIXED_NOW },
    });
    expect(activityInput(activities, 1)).toMatchObject({
      type: 'PROJECT_ARCHIVED',
      payload: { name: '新名称' },
    });
    expect(archived.archived).toBe(true);

    access.getContext.mockResolvedValueOnce(accessContext('OWNER', { archived: true }));
    prisma.project.update.mockResolvedValueOnce(
      projectRow({ id: 'project-1', name: '新名称', archivedAt: null }),
    );
    primeCounts(prisma, { members: 4, tasks: 6, completed: 2, myOpen: 1 });
    const restored = await service.update('owner-1', 'project-1', { archived: false });
    expect(prisma.project.update).toHaveBeenLastCalledWith({
      where: { id: 'project-1' },
      data: { archivedAt: null },
    });
    expect(activityInput(activities, 2)).toMatchObject({ type: 'PROJECT_UNARCHIVED' });
    expect(restored.archived).toBe(false);
  });

  it('deletes the project only for the owner and clears stored attachments after the database delete', async () => {
    const { service, prisma, access, storage } = createHarness();

    access.getContext.mockResolvedValueOnce(accessContext('ADMIN'));
    await expect(service.remove('admin-1', 'project-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    access.getContext.mockResolvedValueOnce(accessContext('MEMBER'));
    await expect(service.remove('member-1', 'project-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    access.getContext.mockResolvedValueOnce({
      ...accessContext('OWNER'),
      permissions: ['project:update'],
    });
    await expect(service.remove('owner-1', 'project-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    expect(prisma.attachment.findMany).not.toHaveBeenCalled();
    expect(prisma.project.delete).not.toHaveBeenCalled();
    expect(storage.deleteMany).not.toHaveBeenCalled();

    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.attachment.findMany.mockResolvedValueOnce([
      { objectKey: 'projects/project-1/a.png' },
      { objectKey: 'projects/project-1/b.pdf' },
    ]);
    prisma.project.delete.mockResolvedValueOnce(projectRow());

    await service.remove('owner-1', 'project-1');

    expect(prisma.attachment.findMany).toHaveBeenCalledWith({
      where: { task: { projectId: 'project-1' } },
      select: { objectKey: true },
    });
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'project-1' } });
    expect(storage.deleteMany).toHaveBeenCalledWith([
      'projects/project-1/a.png',
      'projects/project-1/b.pdf',
    ]);
    expect(prisma.project.delete.mock.invocationCallOrder[0]).toBeLessThan(
      storage.deleteMany.mock.invocationCallOrder[0] ?? 0,
    );

    // 数据库删除失败时不清理对象存储
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    storage.deleteMany.mockClear();
    prisma.attachment.findMany.mockResolvedValueOnce([{ objectKey: 'projects/project-1/c.png' }]);
    prisma.project.delete.mockRejectedValueOnce(new Error('foreign key violation'));
    await expect(service.remove('owner-1', 'project-1')).rejects.toThrow('foreign key violation');
    expect(storage.deleteMany).not.toHaveBeenCalled();

    // 无附件时仍调用 deleteMany([])
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.attachment.findMany.mockResolvedValueOnce([]);
    prisma.project.delete.mockResolvedValueOnce(projectRow());
    await service.remove('owner-1', 'project-1');
    expect(storage.deleteMany).toHaveBeenLastCalledWith([]);
  });

  it('builds the board with sorted columns/tasks, dependency counters, roles and permissions', async () => {
    const { service, prisma, access } = createHarness();
    const context = accessContext('ADMIN');
    access.getContext.mockResolvedValueOnce(context);
    const [pos1 = '', pos2 = '', pos3 = ''] = initialPositions(3);
    const columns = [
      {
        id: 'col-3',
        projectId: 'project-1',
        name: '已完成',
        position: pos3,
        isDone: true,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      },
      {
        id: 'col-1',
        projectId: 'project-1',
        name: '待办',
        position: pos1,
        isDone: false,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      },
      {
        id: 'col-2',
        projectId: 'project-1',
        name: '进行中',
        position: pos2,
        isDone: false,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      },
    ];
    const members = [
      {
        id: 'm-1',
        projectId: 'project-1',
        userId: 'owner-1',
        role: 'OWNER',
        permissionOverrides: null,
        skills: [],
        joinedAt: CREATED_AT,
        user: { id: 'owner-1', name: '负责人', avatarUrl: null },
      },
      {
        id: 'm-2',
        projectId: 'project-1',
        userId: 'admin-1',
        role: 'ADMIN',
        permissionOverrides: null,
        skills: [],
        joinedAt: CREATED_AT,
        user: { id: 'admin-1', name: '管理员', avatarUrl: 'https://cdn.example.com/a.png' },
      },
    ];
    const tasks = [
      boardTask({
        id: 'task-b',
        columnId: 'col-1',
        position: '000000000002',
        assigneeId: 'admin-1',
        assignee: { id: 'admin-1', name: '管理员', avatarUrl: null },
        subtasks: [{ isDone: true }, { isDone: false }],
        blockedByDependencies: [
          { blockedBy: { completedAt: null, deletedAt: null } },
          { blockedBy: { completedAt: CREATED_AT, deletedAt: null } },
          { blockedBy: { completedAt: null, deletedAt: CREATED_AT } },
        ],
        blockingDependencies: [
          { task: { completedAt: null, deletedAt: null } },
          { task: { completedAt: null, deletedAt: CREATED_AT } },
        ],
        _count: { comments: 3, attachments: 2 },
      }),
      boardTask({
        id: 'task-a',
        columnId: 'col-1',
        position: '000000000002',
      }),
      boardTask({
        id: 'task-z',
        columnId: 'col-1',
        position: '000000000001',
      }),
      boardTask({
        id: 'task-c',
        columnId: 'col-2',
        position: '000000000001',
        assigneeId: 'ghost-user',
        assignee: { id: 'ghost-user', name: '外部成员', avatarUrl: null },
      }),
      boardTask({
        id: 'task-d',
        columnId: 'col-3',
        position: '000000000001',
        completedAt: CREATED_AT,
        assigneeId: 'owner-1',
        assignee: { id: 'owner-1', name: '负责人', avatarUrl: null },
      }),
    ];
    prisma.project.findUnique.mockResolvedValue(projectRow({ id: 'project-1' }));
    prisma.boardColumn.findMany.mockResolvedValue(columns);
    prisma.task.findMany.mockResolvedValue(tasks);
    prisma.projectMember.findMany.mockResolvedValue(members);
    primeCounts(prisma, { members: 2, tasks: 5, completed: 1, myOpen: 2 });

    const result = await service.board('admin-1', 'project-1');

    expect(prisma.boardColumn.findMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1' },
    });
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 'project-1', deletedAt: null },
        omit: { description: true },
      }),
    );
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1' },
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { joinedAt: 'asc' },
    });

    expect(result.truncated).toBe(false);
    expect(result.board.project).toMatchObject({
      id: 'project-1',
      myRole: 'ADMIN',
      memberCount: 2,
      taskCount: 5,
      completedTaskCount: 1,
      myOpenTaskCount: 2,
    });
    expect(result.board.columns.map((column) => column.id)).toEqual(['col-1', 'col-2', 'col-3']);
    expect(result.board.columns.map((column) => column.taskCount)).toEqual([3, 1, 1]);
    expect(result.board.columns.map((column) => column.isDone)).toEqual([false, false, true]);
    expect(result.board.members).toEqual([
      { userId: 'owner-1', name: '负责人', avatarUrl: null, role: 'OWNER' },
      {
        userId: 'admin-1',
        name: '管理员',
        avatarUrl: 'https://cdn.example.com/a.png',
        role: 'ADMIN',
      },
    ]);
    expect(result.board.myPermissions).toEqual(context.permissions);
    expect(result.board.myPermissions).not.toContain('project:delete');

    expect(result.board.tasks.map((task) => task.id)).toEqual([
      'task-z',
      'task-a',
      'task-b',
      'task-c',
      'task-d',
    ]);
    const taskB = result.board.tasks.find((task) => task.id === 'task-b');
    expect(taskB).toMatchObject({
      columnId: 'col-1',
      assignee: {
        userId: 'admin-1',
        name: '管理员',
        avatarUrl: null,
        role: 'ADMIN',
      },
      commentCount: 3,
      attachmentCount: 2,
      subtaskTotal: 2,
      subtaskDone: 1,
      blockedByCount: 1,
      blockingCount: 1,
    });
    const taskA = result.board.tasks.find((task) => task.id === 'task-a');
    expect(taskA?.assignee).toBeNull();
    const taskC = result.board.tasks.find((task) => task.id === 'task-c');
    expect(taskC?.assignee).toMatchObject({ userId: 'ghost-user', role: 'MEMBER' });
    const taskD = result.board.tasks.find((task) => task.id === 'task-d');
    expect(taskD).toMatchObject({
      columnId: 'col-3',
      completedAt: CREATED_AT,
      assignee: { userId: 'owner-1', role: 'OWNER' },
    });
  });

  it('truncates boards above 1000 tasks while keeping full column counts', async () => {
    const { service, prisma, access } = createHarness();
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    const columns = [
      {
        id: 'col-1',
        projectId: 'project-1',
        name: '待办',
        position: '000000000001',
        isDone: false,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      },
    ];
    const members = [
      {
        id: 'm-1',
        projectId: 'project-1',
        userId: 'owner-1',
        role: 'OWNER',
        permissionOverrides: null,
        skills: [],
        joinedAt: CREATED_AT,
        user: { id: 'owner-1', name: '负责人', avatarUrl: null },
      },
    ];
    const taskPositions = initialPositions(1001);
    const tasks = Array.from({ length: 1001 }, (_, index) =>
      boardTask({
        id: `task-${String(index).padStart(4, '0')}`,
        columnId: 'col-1',
        position: taskPositions[index] ?? '',
      }),
    );
    prisma.project.findUnique.mockResolvedValue(projectRow({ id: 'project-1' }));
    prisma.boardColumn.findMany.mockResolvedValue(columns);
    prisma.task.findMany.mockResolvedValue(tasks);
    prisma.projectMember.findMany.mockResolvedValue(members);
    primeCounts(prisma, { members: 1, tasks: 1001, completed: 0, myOpen: 0 });

    const result = await service.board('owner-1', 'project-1');

    expect(result.truncated).toBe(true);
    expect(result.board.tasks).toHaveLength(1000);
    expect(result.board.tasks[0]?.id).toBe('task-0000');
    expect(result.board.tasks[999]?.id).toBe('task-0999');
    expect(result.board.columns[0]?.taskCount).toBe(1001);
  });

  it('returns 404 from the board when the project no longer exists', async () => {
    const { service, prisma, access } = createHarness();
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.project.findUnique.mockResolvedValue(null);
    prisma.boardColumn.findMany.mockResolvedValue([]);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.projectMember.findMany.mockResolvedValue([]);
    primeCounts(prisma, { members: 0, tasks: 0, completed: 0, myOpen: 0 });

    await expect(service.board('owner-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
  });
});
