import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { ProjectRole } from '@teamflow/shared/enums';
import type { Permission } from '@teamflow/shared/permissions';
import type { ProjectAccessContext } from '../../common/auth.types';
import { runWithRequestCache } from '../../common/request-cache';
import type { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from './access.service';
import { MEMBER_KEY, PERMISSION_KEY } from './permission.decorators';
import { PermissionGuard } from './permission.guard';

interface MembershipFixture {
  role: ProjectRole;
  permissionOverrides: Record<string, boolean> | null;
  project: { archivedAt: Date | null };
}

interface TestRequest {
  method: string;
  params: Record<string, string>;
  user: { id: string };
  projectAccess?: ProjectAccessContext;
}

function createContext(options: { method: string; params: Record<string, string> }): {
  context: ExecutionContext;
  request: TestRequest;
} {
  const request: TestRequest = {
    method: options.method,
    params: options.params,
    user: { id: 'user-a' },
  };
  const context = {
    getHandler: () => () => undefined,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function setup(options: { action?: Permission; member?: boolean } = {}) {
  const prisma = {
    projectMember: {
      findUnique: jest.fn<Promise<MembershipFixture | null>, [unknown]>(),
    },
    task: {
      findUnique: jest.fn<Promise<{ projectId: string } | null>, [unknown]>(),
    },
  };
  const access = new AccessService(prisma as unknown as PrismaService);
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => {
      if (key === PERMISSION_KEY) return options.action;
      if (key === MEMBER_KEY) return options.member;
      return undefined;
    }),
  };
  const guard = new PermissionGuard(reflector as unknown as Reflector, access);
  return { prisma, access, guard };
}

describe('PermissionGuard', () => {
  it('allows the request and shares its ownership and membership lookups with service calls', async () => {
    const { prisma, access, guard } = setup({ action: 'task:update' });
    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-1' });
    prisma.projectMember.findUnique.mockResolvedValue({
      role: 'MEMBER',
      permissionOverrides: null,
      project: { archivedAt: null },
    });
    const { context, request } = createContext({
      method: 'PATCH',
      params: { taskId: 'task-1' },
    });

    await runWithRequestCache(async () => {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      const serviceAccess = await access.getContext('user-a', 'project-1');
      expect(serviceAccess).toBe(request.projectAccess);
    });

    expect(prisma.task.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.projectMember.findUnique).toHaveBeenCalledTimes(1);
    expect(request.projectAccess).toMatchObject({
      projectId: 'project-1',
      role: 'MEMBER',
      archived: false,
    });
    expect(request.projectAccess?.permissions).toContain('task:update');
  });

  it('rejects writes to archived projects with 409 while still allowing reads', async () => {
    const { prisma, guard } = setup({ action: 'task:update' });
    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-1' });
    prisma.projectMember.findUnique.mockResolvedValue({
      role: 'OWNER',
      permissionOverrides: null,
      project: { archivedAt: new Date('2026-01-01T00:00:00.000Z') },
    });

    const write = createContext({ method: 'PATCH', params: { taskId: 'task-1' } });
    await runWithRequestCache(async () => {
      await expect(guard.canActivate(write.context)).rejects.toMatchObject({
        code: 'PROJECT_ARCHIVED',
        status: 409,
      });
    });
    expect(write.request.projectAccess).toBeUndefined();

    const read = createContext({ method: 'GET', params: { taskId: 'task-1' } });
    await runWithRequestCache(async () => {
      await expect(guard.canActivate(read.context)).resolves.toBe(true);
    });
    expect(read.request.projectAccess?.archived).toBe(true);
  });

  it('rejects members without the required permission with 403', async () => {
    const { prisma, guard } = setup({ action: 'task:update' });
    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-1' });
    prisma.projectMember.findUnique.mockResolvedValue({
      role: 'VIEWER',
      permissionOverrides: null,
      project: { archivedAt: null },
    });
    const { context, request } = createContext({
      method: 'PATCH',
      params: { taskId: 'task-1' },
    });

    await runWithRequestCache(async () => {
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        status: 403,
      });
    });
    expect(request.projectAccess).toBeUndefined();
  });

  it('rejects with 404 when the resource project or membership cannot be found', async () => {
    const { prisma, guard } = setup({ member: true });
    prisma.task.findUnique.mockResolvedValue(null);
    const missingProject = createContext({ method: 'GET', params: { taskId: 'missing' } });

    await runWithRequestCache(async () => {
      await expect(guard.canActivate(missingProject.context)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
    });
    expect(prisma.projectMember.findUnique).not.toHaveBeenCalled();

    prisma.task.findUnique.mockResolvedValue({ projectId: 'project-1' });
    prisma.projectMember.findUnique.mockResolvedValue(null);
    const missingMember = createContext({ method: 'GET', params: { taskId: 'task-1' } });
    await runWithRequestCache(async () => {
      await expect(guard.canActivate(missingMember.context)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
    });
  });
});
