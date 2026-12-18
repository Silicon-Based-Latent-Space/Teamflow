import { Prisma, type ProjectRole } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { resolvePermissions, type PermissionOverrides } from '@teamflow/shared/permissions';
import type { ProjectAccessContext } from '../../common/auth.types';
import { DomainError } from '../../common/domain-error';
import { sha256Hex } from '../../common/hash';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { NotificationsService } from '../notifications/notifications.service';
import type { AccessService } from '../permissions/access.service';
import type { ProjectsService } from '../projects/projects.service';
import { MembersService } from './members.service';

const FIXED_NOW = new Date('2026-12-20T08:00:00.000Z');
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const APP_URL = 'https://app.example.com/';

type MockFn = jest.Mock;

interface MemberUserRow {
  email: string;
  name: string;
  avatarUrl: string | null;
}

interface MemberRow {
  id: string;
  projectId: string;
  userId: string;
  role: ProjectRole;
  permissionOverrides: Prisma.JsonValue;
  skills: string[];
  joinedAt: Date;
  user: MemberUserRow;
}

interface InviteRow {
  id: string;
  projectId: string;
  email: string;
  role: ProjectRole;
  tokenHash: string;
  invitedById: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

interface PrismaMock {
  projectMember: {
    findMany: MockFn;
    findUnique: MockFn;
    create: MockFn;
    update: MockFn;
    delete: MockFn;
  };
  project: { findUnique: MockFn };
  user: { findUnique: MockFn };
  projectInvite: {
    findMany: MockFn;
    findFirst: MockFn;
    findUnique: MockFn;
    update: MockFn;
    updateMany: MockFn;
    create: MockFn;
  };
  taskWatcher: { deleteMany: MockFn };
  task: { updateMany: MockFn };
  $transaction: MockFn;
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

function memberRow(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    id: 'member-1',
    projectId: 'project-1',
    userId: 'user-1',
    role: 'MEMBER',
    permissionOverrides: null,
    skills: ['前端'],
    joinedAt: new Date('2026-12-01T00:00:00.000Z'),
    user: { email: 'member@example.com', name: '成员', avatarUrl: null },
    ...overrides,
  };
}

function inviteRow(overrides: Partial<InviteRow> = {}): InviteRow {
  return {
    id: 'invite-1',
    projectId: 'project-1',
    email: 'invitee@example.com',
    role: 'MEMBER',
    tokenHash: sha256Hex('raw-token'),
    invitedById: 'owner-1',
    expiresAt: new Date(FIXED_NOW.getTime() + INVITE_TTL_MS),
    acceptedAt: null,
    revokedAt: null,
    createdAt: FIXED_NOW,
    ...overrides,
  };
}

function createHarness() {
  const prisma: PrismaMock = {
    projectMember: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    project: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
    projectInvite: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
    taskWatcher: { deleteMany: jest.fn() },
    task: { updateMany: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (input: unknown): Promise<unknown> => {
    if (typeof input === 'function') {
      return (input as (tx: PrismaMock) => Promise<unknown>)(prisma);
    }
    return Promise.all(input as Array<Promise<unknown>>);
  });

  const config = {
    getOrThrow: jest.fn((key: string) => {
      if (key === 'APP_URL') return APP_URL;
      throw new Error(`Unexpected config key: ${key}`);
    }),
  };
  const access = { getContext: jest.fn() };
  access.getContext.mockResolvedValue(accessContext('OWNER'));
  const activities = { record: jest.fn().mockResolvedValue(undefined) };
  const notifications = {
    create: jest.fn().mockResolvedValue(undefined),
    createMany: jest.fn().mockResolvedValue(undefined),
  };
  const events = { publish: jest.fn().mockResolvedValue(undefined) };
  const projects = { get: jest.fn() };

  const service = new MembersService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    notifications as unknown as NotificationsService,
    events as unknown as BoardEventsService,
    projects as unknown as ProjectsService,
  );
  return { service, prisma, config, access, activities, notifications, events, projects };
}

function activityInput(activities: { record: MockFn }, index = 0): Record<string, unknown> {
  const call = activities.record.mock.calls[index] as unknown as
    [unknown, Record<string, unknown>] | undefined;
  return call?.[1] ?? {};
}

describe('MembersService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('lists members with serialized profile fields and normalized permission overrides', async () => {
    const { service, prisma } = createHarness();
    prisma.projectMember.findMany.mockResolvedValue([
      memberRow({
        id: 'm-owner',
        userId: 'owner-1',
        role: 'OWNER',
        skills: ['产品'],
        joinedAt: new Date('2026-12-01T00:00:00.000Z'),
        user: {
          email: 'owner@example.com',
          name: '负责人',
          avatarUrl: 'https://cdn.example.com/owner.png',
        },
      }),
      memberRow({
        id: 'm-admin',
        userId: 'admin-1',
        role: 'ADMIN',
        permissionOverrides: { 'task:create': true },
        skills: ['前端', '测试'],
        joinedAt: new Date('2026-12-02T00:00:00.000Z'),
        user: { email: 'admin@example.com', name: '管理员', avatarUrl: null },
      }),
      memberRow({
        id: 'm-legacy',
        userId: 'user-3',
        permissionOverrides: 'legacy-value' as unknown as Prisma.JsonValue,
        skills: [],
        joinedAt: new Date('2026-12-03T00:00:00.000Z'),
        user: { email: 'legacy@example.com', name: '旧成员', avatarUrl: null },
      }),
    ]);

    const result = await service.list('project-1');

    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1' },
      include: { user: { select: { email: true, name: true, avatarUrl: true } } },
      orderBy: [{ joinedAt: 'asc' }],
    });
    expect(result.items).toEqual([
      {
        id: 'm-owner',
        userId: 'owner-1',
        name: '负责人',
        email: 'owner@example.com',
        avatarUrl: 'https://cdn.example.com/owner.png',
        role: 'OWNER',
        permissionOverrides: null,
        skills: ['产品'],
        joinedAt: new Date('2026-12-01T00:00:00.000Z'),
      },
      {
        id: 'm-admin',
        userId: 'admin-1',
        name: '管理员',
        email: 'admin@example.com',
        avatarUrl: null,
        role: 'ADMIN',
        permissionOverrides: { 'task:create': true },
        skills: ['前端', '测试'],
        joinedAt: new Date('2026-12-02T00:00:00.000Z'),
      },
      {
        id: 'm-legacy',
        userId: 'user-3',
        name: '旧成员',
        email: 'legacy@example.com',
        avatarUrl: null,
        role: 'MEMBER',
        permissionOverrides: null,
        skills: [],
        joinedAt: new Date('2026-12-03T00:00:00.000Z'),
      },
    ]);
  });

  it('creates an owner-issued admin invite, revokes older pending invites and notifies existing users', async () => {
    const { service, prisma, notifications } = createHarness();
    prisma.project.findUnique.mockResolvedValue({ id: 'project-1', name: '演示项目' });
    prisma.user.findUnique.mockResolvedValue({ id: 'user-2', email: 'newadmin@example.com' });
    prisma.projectMember.findUnique.mockResolvedValue(null);
    prisma.projectInvite.updateMany.mockResolvedValue({ count: 2 });
    prisma.projectInvite.create.mockImplementation(async ({ data }: { data: InviteRow }) => ({
      ...inviteRow(),
      ...data,
    }));

    const result = await service.createInvite('owner-1', 'project-1', {
      email: 'newadmin@example.com',
      role: 'ADMIN',
    });

    expect(prisma.projectInvite.updateMany).toHaveBeenCalledWith({
      where: {
        projectId: 'project-1',
        email: 'newadmin@example.com',
        acceptedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: FIXED_NOW },
    });
    expect(prisma.projectInvite.create).toHaveBeenCalledTimes(1);
    const createCall = prisma.projectInvite.create.mock.calls[0] as unknown as [
      { data: Record<string, unknown> },
    ];
    expect(createCall[0].data).toMatchObject({
      projectId: 'project-1',
      email: 'newadmin@example.com',
      role: 'ADMIN',
      invitedById: 'owner-1',
    });
    expect(createCall[0].data.expiresAt).toEqual(new Date(FIXED_NOW.getTime() + INVITE_TTL_MS));

    expect(result.inviteUrl).toMatch(/^https:\/\/app\.example\.com\/invite#[A-Za-z0-9_-]+$/);
    const rawToken = result.inviteUrl.split('#')[1] ?? '';
    expect(rawToken.length).toBeGreaterThan(0);
    expect(createCall[0].data.tokenHash).toBe(sha256Hex(rawToken));
    expect(createCall[0].data.tokenHash).not.toContain(rawToken);
    expect(result.invite).toMatchObject({
      id: 'invite-1',
      email: 'newadmin@example.com',
      role: 'ADMIN',
      status: 'PENDING',
      expiresAt: new Date(FIXED_NOW.getTime() + INVITE_TTL_MS),
      createdAt: FIXED_NOW,
    });
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'user-2',
      type: 'INVITE',
      payload: {
        projectId: 'project-1',
        projectName: '演示项目',
        role: 'ADMIN',
        inviteUrl: result.inviteUrl,
      },
    });
  });

  it('enforces invite role rules, duplicate membership and missing projects', async () => {
    const { service, prisma, access, notifications } = createHarness();
    prisma.project.findUnique.mockResolvedValue({ id: 'project-1', name: '演示项目' });
    prisma.projectInvite.updateMany.mockResolvedValue({ count: 0 });
    prisma.projectInvite.create.mockImplementation(async ({ data }: { data: InviteRow }) => ({
      ...inviteRow(),
      ...data,
    }));

    // ADMIN 不能邀请 ADMIN
    access.getContext.mockResolvedValueOnce(accessContext('ADMIN'));
    await expect(
      service.createInvite('admin-1', 'project-1', { email: 'boss@example.com', role: 'ADMIN' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    expect(prisma.projectInvite.create).not.toHaveBeenCalled();

    // ADMIN 可以邀请普通成员，但已是成员时拒绝
    access.getContext.mockResolvedValueOnce(accessContext('ADMIN'));
    prisma.user.findUnique.mockResolvedValue({ id: 'user-2', email: 'member@example.com' });
    prisma.projectMember.findUnique.mockResolvedValueOnce(null);
    const invited = await service.createInvite('admin-1', 'project-1', {
      email: 'member@example.com',
      role: 'MEMBER',
    });
    expect(invited.invite.role).toBe('MEMBER');
    expect(notifications.create).toHaveBeenCalledTimes(1);

    access.getContext.mockResolvedValueOnce(accessContext('ADMIN'));
    prisma.projectMember.findUnique.mockResolvedValueOnce({ id: 'm-2' });
    await expect(
      service.createInvite('admin-1', 'project-1', { email: 'member@example.com', role: 'MEMBER' }),
    ).rejects.toMatchObject({ code: 'ALREADY_MEMBER', status: 409 });
    expect(prisma.projectInvite.create).toHaveBeenCalledTimes(1);

    // 未注册邮箱仍可生成邀请，但不发送站内通知
    notifications.create.mockClear();
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.user.findUnique.mockResolvedValueOnce(null);
    const pending = await service.createInvite('owner-1', 'project-1', {
      email: 'stranger@example.com',
      role: 'VIEWER',
    });
    expect(pending.invite.role).toBe('VIEWER');
    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(2);
    expect(notifications.create).not.toHaveBeenCalled();

    // 项目不存在
    access.getContext.mockResolvedValueOnce(accessContext('OWNER'));
    prisma.project.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.createInvite('owner-1', 'missing', { email: 'a@example.com', role: 'MEMBER' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('previews invites by hashed token and rejects revoked, used, expired or archived invites', async () => {
    const { service, prisma } = createHarness();
    const baseProject: { id: string; name: string; color: string; archivedAt: Date | null } = {
      id: 'project-1',
      name: '演示项目',
      color: '#6366F1',
      archivedAt: null,
    };
    const baseInvite = {
      ...inviteRow(),
      project: baseProject,
      invitedBy: { name: '负责人' },
    };
    prisma.projectInvite.findUnique.mockResolvedValueOnce(baseInvite);

    const preview = await service.preview('raw-token');
    expect(prisma.projectInvite.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: sha256Hex('raw-token') },
      include: {
        project: { select: { id: true, name: true, color: true, archivedAt: true } },
        invitedBy: { select: { name: true } },
      },
    });
    expect(preview).toEqual({
      projectId: 'project-1',
      projectName: '演示项目',
      projectColor: '#6366F1',
      role: 'MEMBER',
      inviterName: '负责人',
      email: 'invitee@example.com',
      expiresAt: new Date(FIXED_NOW.getTime() + INVITE_TTL_MS),
    });

    const cases: Array<{ invite: typeof baseInvite | null; code: string; status: number }> = [
      { invite: null, code: 'NOT_FOUND', status: 404 },
      {
        invite: { ...baseInvite, revokedAt: FIXED_NOW },
        code: 'INVITE_REVOKED',
        status: 410,
      },
      {
        invite: { ...baseInvite, acceptedAt: FIXED_NOW },
        code: 'INVITE_USED',
        status: 409,
      },
      {
        invite: { ...baseInvite, expiresAt: FIXED_NOW },
        code: 'INVITE_EXPIRED',
        status: 410,
      },
      {
        invite: {
          ...baseInvite,
          project: { ...baseInvite.project, archivedAt: FIXED_NOW },
        },
        code: 'PROJECT_ARCHIVED',
        status: 409,
      },
    ];
    for (const testCase of cases) {
      prisma.projectInvite.findUnique.mockResolvedValueOnce(testCase.invite);
      await expect(service.preview('raw-token')).rejects.toMatchObject({
        code: testCase.code,
        status: testCase.status,
      });
    }
  });

  it('lists active invites and revokes pending invites only', async () => {
    const { service, prisma } = createHarness();
    prisma.projectInvite.findMany.mockResolvedValue([
      inviteRow({ id: 'invite-1' }),
      inviteRow({ id: 'invite-2', email: 'other@example.com', role: 'VIEWER' }),
    ]);
    const listed = await service.listInvites('project-1');
    expect(prisma.projectInvite.findMany).toHaveBeenCalledWith({
      where: {
        projectId: 'project-1',
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: FIXED_NOW },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(listed.items.map((invite) => invite.id)).toEqual(['invite-1', 'invite-2']);
    expect(listed.items[1]).toMatchObject({ role: 'VIEWER', status: 'PENDING' });

    prisma.projectInvite.findFirst.mockResolvedValueOnce(null);
    await expect(service.revokeInvite('project-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });

    prisma.projectInvite.findFirst.mockResolvedValueOnce(
      inviteRow({ acceptedAt: new Date('2026-12-10T00:00:00.000Z') }),
    );
    await expect(service.revokeInvite('project-1', 'invite-1')).rejects.toMatchObject({
      code: 'INVITE_USED',
      status: 409,
    });
    expect(prisma.projectInvite.update).not.toHaveBeenCalled();

    prisma.projectInvite.findFirst.mockResolvedValueOnce(inviteRow({ id: 'invite-1' }));
    await service.revokeInvite('project-1', 'invite-1');
    expect(prisma.projectInvite.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'invite-1', projectId: 'project-1' },
    });
    expect(prisma.projectInvite.update).toHaveBeenCalledWith({
      where: { id: 'invite-1' },
      data: { revokedAt: FIXED_NOW },
    });
  });

  it('rejects accepting an invite with a mismatched email (case-insensitive)', async () => {
    const { service, prisma } = createHarness();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'Someone@Example.com',
      name: '其他人',
    });
    prisma.projectInvite.findUnique.mockResolvedValue({
      ...inviteRow({ email: 'invitee@example.com' }),
      project: { id: 'project-1', name: '演示项目', archivedAt: null },
    });

    await expect(service.accept('user-2', 'raw-token')).rejects.toMatchObject({
      code: 'INVITE_EMAIL_MISMATCH',
      status: 403,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.projectMember.create).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({
      id: 'user-3',
      email: 'INVITEE@example.com',
      name: '受邀者',
    });
    prisma.projectInvite.findUnique.mockResolvedValue({
      ...inviteRow({ email: 'invitee@example.com' }),
      project: { id: 'project-1', name: '演示项目', archivedAt: null },
    });
    prisma.projectMember.findUnique.mockResolvedValue({ id: 'existing-member' });
    await expect(service.accept('user-3', 'raw-token')).rejects.toMatchObject({
      code: 'ALREADY_MEMBER',
      status: 409,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts an invite atomically, records activity and notifies admins with dedupe keys', async () => {
    const { service, prisma, activities, notifications, projects } = createHarness();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'INVITEE@Example.com',
      name: '受邀者',
    });
    prisma.projectInvite.findUnique.mockResolvedValue({
      ...inviteRow({ email: 'invitee@example.com', role: 'MEMBER' }),
      project: { id: 'project-1', name: '演示项目', archivedAt: null },
    });
    prisma.projectMember.findUnique.mockResolvedValue(null);
    prisma.projectInvite.updateMany.mockResolvedValue({ count: 1 });
    prisma.projectMember.create.mockResolvedValue({ id: 'member-2' });
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 'owner-1' }, { userId: 'admin-1' }]);
    const projectSummary = { id: 'project-1', name: '演示项目', myRole: 'MEMBER' };
    projects.get.mockResolvedValue(projectSummary);

    const result = await service.accept('user-2', 'raw-token');

    expect(prisma.projectInvite.updateMany).toHaveBeenCalledWith({
      where: { id: 'invite-1', acceptedAt: null, revokedAt: null },
      data: { acceptedAt: FIXED_NOW },
    });
    expect(prisma.projectMember.create).toHaveBeenCalledWith({
      data: { projectId: 'project-1', userId: 'user-2', role: 'MEMBER' },
    });
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'user-2',
      type: 'MEMBER_JOINED',
      payload: { userId: 'user-2', name: '受邀者', role: 'MEMBER' },
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: {
        projectId: 'project-1',
        role: { in: ['OWNER', 'ADMIN'] },
        userId: { not: 'user-2' },
      },
      select: { userId: true },
    });
    expect(notifications.createMany).toHaveBeenCalledWith([
      {
        userId: 'owner-1',
        type: 'MEMBER_JOINED',
        payload: {
          projectId: 'project-1',
          projectName: '演示项目',
          userId: 'user-2',
          name: '受邀者',
          role: 'MEMBER',
        },
        dedupeKey: 'member-joined:invite-1:owner-1',
      },
      {
        userId: 'admin-1',
        type: 'MEMBER_JOINED',
        payload: {
          projectId: 'project-1',
          projectName: '演示项目',
          userId: 'user-2',
          name: '受邀者',
          role: 'MEMBER',
        },
        dedupeKey: 'member-joined:invite-1:admin-1',
      },
    ]);
    expect(projects.get).toHaveBeenCalledWith('user-2', 'project-1');
    expect(result).toBe(projectSummary);
  });

  it('maps concurrent invite consumption and unique conflicts to stable domain errors', async () => {
    const { service, prisma, notifications } = createHarness();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-2', email: 'invitee@example.com' });
    prisma.projectInvite.findUnique.mockResolvedValue({
      ...inviteRow(),
      project: { id: 'project-1', name: '演示项目', archivedAt: null },
    });
    prisma.projectMember.findUnique.mockResolvedValue(null);
    prisma.projectInvite.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.accept('user-2', 'raw-token')).rejects.toMatchObject({
      code: 'INVITE_USED',
      status: 409,
    });
    expect(prisma.projectMember.create).not.toHaveBeenCalled();
    expect(notifications.createMany).not.toHaveBeenCalled();

    prisma.projectInvite.updateMany.mockResolvedValue({ count: 1 });
    prisma.projectMember.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['project_id'] },
    });
    await expect(service.accept('user-2', 'raw-token')).rejects.toMatchObject({
      code: 'ALREADY_MEMBER',
      status: 409,
    });
    expect(notifications.createMany).not.toHaveBeenCalled();

    // 过期邀请不会进入事务
    prisma.projectInvite.updateMany.mockClear();
    prisma.projectInvite.findUnique.mockResolvedValue({
      ...inviteRow({ expiresAt: FIXED_NOW }),
      project: { id: 'project-1', name: '演示项目', archivedAt: null },
    });
    await expect(service.accept('user-2', 'raw-token')).rejects.toMatchObject({
      code: 'INVITE_EXPIRED',
      status: 410,
    });
    expect(prisma.projectInvite.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the OWNER immutable and returns 404 for non-members or missing targets', async () => {
    const { service, prisma, access, activities } = createHarness();
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'owner-member', userId: 'owner-1', role: 'OWNER' }),
    );

    await expect(
      service.updateMember('owner-1', 'project-1', 'owner-1', { role: 'ADMIN' }),
    ).rejects.toMatchObject({ code: 'OWNER_IMMUTABLE', status: 409 });
    await expect(service.removeMember('owner-1', 'project-1', 'owner-1')).rejects.toMatchObject({
      code: 'OWNER_IMMUTABLE',
      status: 409,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(activities.record).not.toHaveBeenCalled();

    access.getContext.mockRejectedValueOnce(new DomainError('NOT_FOUND', 404, 'Project not found'));
    await expect(
      service.updateMember('stranger', 'project-1', 'user-2', { role: 'VIEWER' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(2);

    access.getContext.mockRejectedValueOnce(new DomainError('NOT_FOUND', 404, 'Project not found'));
    await expect(service.removeMember('stranger', 'project-1', 'user-2')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });

    prisma.projectMember.findUnique.mockResolvedValue(null);
    await expect(
      service.updateMember('owner-1', 'project-1', 'ghost', { role: 'VIEWER' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(service.removeMember('owner-1', 'project-1', 'ghost')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('prevents ADMIN from managing other ADMINs, escalating roles or granting owner-only permissions', async () => {
    const { service, prisma, access } = createHarness();
    access.getContext.mockResolvedValue(accessContext('ADMIN'));
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'admin-2', userId: 'admin-2', role: 'ADMIN' }),
    );

    await expect(
      service.updateMember('admin-1', 'project-1', 'admin-2', { role: 'MEMBER' }),
    ).rejects.toMatchObject({ code: 'ADMIN_CANNOT_MANAGE_ADMIN', status: 409 });
    await expect(service.removeMember('admin-1', 'project-1', 'admin-2')).rejects.toMatchObject({
      code: 'ADMIN_CANNOT_MANAGE_ADMIN',
      status: 409,
    });

    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'MEMBER' }),
    );
    await expect(
      service.updateMember('admin-1', 'project-1', 'user-2', { role: 'ADMIN' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(
      service.updateMember('admin-1', 'project-1', 'user-2', {
        permissionOverrides: { 'project:delete': true },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(
      service.updateMember('admin-1', 'project-1', 'user-2', {
        permissionOverrides: { 'unknown:permission': true } as unknown as PermissionOverrides,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('updates roles with activity, notification and realtime event, and lets OWNER manage ADMINs', async () => {
    const { service, prisma, access, activities, notifications, events } = createHarness();
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'MEMBER' }),
    );
    prisma.projectMember.update.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'VIEWER' }),
    );

    const result = await service.updateMember('owner-1', 'project-1', 'user-2', { role: 'VIEWER' });

    expect(prisma.projectMember.update).toHaveBeenCalledWith({
      where: { id: 'member-2' },
      data: { role: 'VIEWER' },
      include: { user: { select: { email: true, name: true, avatarUrl: true } } },
    });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'owner-1',
      type: 'MEMBER_ROLE_CHANGED',
      payload: { userId: 'user-2', from: 'MEMBER', to: 'VIEWER' },
    });
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'user-2',
      type: 'ROLE_CHANGED',
      payload: { projectId: 'project-1', role: 'VIEWER', kind: 'role' },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'project.member.changed', {
      userId: 'user-2',
    });
    expect(result).toMatchObject({ id: 'member-2', userId: 'user-2', role: 'VIEWER' });

    // OWNER 可以管理 ADMIN
    access.getContext.mockResolvedValue(accessContext('OWNER'));
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'admin-2', userId: 'admin-2', role: 'ADMIN' }),
    );
    prisma.projectMember.update.mockResolvedValue(
      memberRow({ id: 'admin-2', userId: 'admin-2', role: 'MEMBER' }),
    );
    const demoted = await service.updateMember('owner-1', 'project-1', 'admin-2', {
      role: 'MEMBER',
    });
    expect(demoted.role).toBe('MEMBER');
    expect(activityInput(activities, 1)).toMatchObject({
      type: 'MEMBER_ROLE_CHANGED',
      payload: { userId: 'admin-2', from: 'ADMIN', to: 'MEMBER' },
    });
  });

  it('validates permission overrides against grantable permissions and records the change', async () => {
    const { service, prisma, activities, notifications, events } = createHarness();
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'VIEWER' }),
    );
    prisma.projectMember.update.mockResolvedValue(
      memberRow({
        id: 'member-2',
        userId: 'user-2',
        role: 'VIEWER',
        permissionOverrides: { 'task:delete': true },
      }),
    );

    const granted = await service.updateMember('owner-1', 'project-1', 'user-2', {
      permissionOverrides: { 'task:delete': true },
    });
    expect(granted.permissionOverrides).toEqual({ 'task:delete': true });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      type: 'MEMBER_PERMISSIONS_CHANGED',
      payload: { userId: 'user-2', overrides: { 'task:delete': true } },
    });
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'user-2',
      type: 'ROLE_CHANGED',
      payload: { projectId: 'project-1', role: 'VIEWER', kind: 'permissions' },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'project.member.changed', {
      userId: 'user-2',
    });

    // 即使 OWNER 也不能通过权限覆盖授予 project:delete
    await expect(
      service.updateMember('owner-1', 'project-1', 'user-2', {
        permissionOverrides: { 'project:delete': true },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

    // 清空覆盖写入 Prisma.DbNull
    prisma.projectMember.update.mockClear();
    activities.record.mockClear();
    notifications.create.mockClear();
    prisma.projectMember.update.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'VIEWER', permissionOverrides: null }),
    );
    const cleared = await service.updateMember('owner-1', 'project-1', 'user-2', {
      permissionOverrides: null,
    });
    const updateCall = prisma.projectMember.update.mock.calls[0] as unknown as [
      { data: Record<string, unknown> },
    ];
    expect(updateCall[0].data.permissionOverrides).toBe(Prisma.DbNull);
    expect(activityInput(activities)).toMatchObject({
      type: 'MEMBER_PERMISSIONS_CHANGED',
      payload: { userId: 'user-2', overrides: null },
    });
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'user-2',
      type: 'ROLE_CHANGED',
      payload: { projectId: 'project-1', role: 'VIEWER', kind: 'permissions' },
    });
    expect(cleared.permissionOverrides).toBeNull();
  });

  it('records skills changes without sending ROLE_CHANGED notifications', async () => {
    const { service, prisma, activities, notifications, events } = createHarness();
    prisma.projectMember.findUnique.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'MEMBER', skills: ['前端'] }),
    );
    prisma.projectMember.update.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'MEMBER', skills: ['前端', '测试'] }),
    );

    const result = await service.updateMember('owner-1', 'project-1', 'user-2', {
      skills: ['前端', '测试'],
    });

    expect(prisma.projectMember.update).toHaveBeenCalledWith({
      where: { id: 'member-2' },
      data: { skills: ['前端', '测试'] },
      include: { user: { select: { email: true, name: true, avatarUrl: true } } },
    });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      type: 'MEMBER_SKILLS_CHANGED',
      payload: { userId: 'user-2', skills: ['前端', '测试'] },
    });
    expect(notifications.create).not.toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith('project-1', 'project.member.changed', {
      userId: 'user-2',
    });
    expect(result.skills).toEqual(['前端', '测试']);
  });

  it('lets members edit their own skills and rejects archived projects', async () => {
    const { service, prisma, access, activities, events } = createHarness();
    access.getContext.mockResolvedValueOnce(accessContext('VIEWER', { archived: true }));

    await expect(service.updateMySkills('user-2', 'project-1', ['前端'])).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();

    access.getContext.mockResolvedValueOnce(accessContext('VIEWER'));
    prisma.projectMember.update.mockResolvedValue(
      memberRow({ id: 'member-2', userId: 'user-2', role: 'VIEWER', skills: ['前端', '设计'] }),
    );

    const result = await service.updateMySkills('user-2', 'project-1', ['前端', '设计']);

    expect(prisma.projectMember.update).toHaveBeenCalledWith({
      where: { projectId_userId: { projectId: 'project-1', userId: 'user-2' } },
      data: { skills: ['前端', '设计'] },
      include: { user: { select: { email: true, name: true, avatarUrl: true } } },
    });
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'user-2',
      type: 'MEMBER_SKILLS_CHANGED',
      payload: { userId: 'user-2', skills: ['前端', '设计'] },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'project.member.changed', {
      userId: 'user-2',
    });
    expect(result.skills).toEqual(['前端', '设计']);
  });

  it('cleans up watchers, assignments and membership in one transaction when removing a member', async () => {
    const { service, prisma, activities, notifications, events } = createHarness();
    prisma.projectMember.findUnique.mockResolvedValue({
      ...memberRow({ id: 'member-2', userId: 'user-2', role: 'MEMBER' }),
      project: { name: '演示项目' },
    });
    prisma.taskWatcher.deleteMany.mockResolvedValue({ count: 1 });
    prisma.task.updateMany.mockResolvedValue({ count: 3 });
    prisma.projectMember.delete.mockResolvedValue({ id: 'member-2' });

    await service.removeMember('owner-1', 'project-1', 'user-2');

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
      maxWait: 5_000,
    });
    expect(prisma.taskWatcher.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-2', task: { projectId: 'project-1' } },
    });
    expect(prisma.task.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1', assigneeId: 'user-2' },
      data: { assigneeId: null },
    });
    expect(prisma.projectMember.delete).toHaveBeenCalledWith({ where: { id: 'member-2' } });
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(activityInput(activities)).toMatchObject({
      projectId: 'project-1',
      actorId: 'owner-1',
      type: 'MEMBER_REMOVED',
      payload: { userId: 'user-2' },
    });
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'user-2',
      type: 'MEMBER_REMOVED',
      payload: { projectId: 'project-1', projectName: '演示项目' },
    });
    expect(events.publish).toHaveBeenCalledWith('project-1', 'project.member.changed', {
      userId: 'user-2',
    });
  });
});
