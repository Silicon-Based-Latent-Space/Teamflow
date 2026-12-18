import { DomainError } from '../../common/domain-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActivitiesService } from '../activities/activities.service';
import type { BoardEventsService } from '../events/events.module';
import type { AccessService } from '../permissions/access.service';
import type { StorageService } from '../storage/storage.service';
import { AttachmentsService, detectAttachmentSignature } from './attachments.service';

function zipWith(names: string[]): Buffer {
  return Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from(names.join('\n'), 'utf8'),
  ]);
}

describe('detectAttachmentSignature', () => {
  it('accepts real Office Open XML layouts', () => {
    expect(
      detectAttachmentSignature(zipWith(['[Content_Types].xml', 'word/document.xml']), 'docx'),
    ).toBe(true);
    expect(
      detectAttachmentSignature(zipWith(['[Content_Types].xml', 'xl/workbook.xml']), 'xlsx'),
    ).toBe(true);
    expect(
      detectAttachmentSignature(zipWith(['[Content_Types].xml', 'ppt/presentation.xml']), 'pptx'),
    ).toBe(true);
  });

  it('rejects arbitrary ZIP files renamed to Office extensions', () => {
    const plainZip = zipWith(['photos/image.png']);

    expect(detectAttachmentSignature(plainZip, 'docx')).toBe(false);
    expect(detectAttachmentSignature(plainZip, 'xlsx')).toBe(false);
    expect(detectAttachmentSignature(plainZip, 'pptx')).toBe(false);
  });

  it('rejects mismatched Office internals', () => {
    const docx = zipWith(['[Content_Types].xml', 'word/document.xml']);

    expect(detectAttachmentSignature(docx, 'xlsx')).toBe(false);
    expect(detectAttachmentSignature(docx, 'pptx')).toBe(false);
  });

  it('keeps existing image and PDF detection', () => {
    expect(detectAttachmentSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'png')).toBe(true);
    expect(detectAttachmentSignature(Buffer.from('%PDF-1.7'), 'pdf')).toBe(true);
    expect(detectAttachmentSignature(Buffer.from('hello'), 'pdf')).toBe(false);
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function attachmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'attachment-1',
    taskId: 'task-1',
    fileName: 'photo.png',
    mimeType: 'image/png',
    sizeBytes: PNG.length,
    objectKey: 'projects/project-1/tasks/task-1/random.png',
    createdAt: CREATED_AT,
    uploadedById: 'user-1',
    uploadedBy: { id: 'user-1', name: '上传者' },
    ...overrides,
  };
}

function createService() {
  const tx = {
    attachment: { create: jest.fn(), delete: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn() },
    attachment: {
      count: jest.fn(),
      findUnique: jest.fn(),
      create: tx.attachment.create,
      delete: tx.attachment.delete,
    },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const access = { getContext: jest.fn() };
  const activities = { record: jest.fn() };
  const storage = { upload: jest.fn(), delete: jest.fn() };
  const events = { publish: jest.fn() };

  prisma.task.findFirst.mockResolvedValue({
    id: 'task-1',
    projectId: 'project-1',
    title: '任务一',
  });
  prisma.attachment.findUnique.mockResolvedValue({
    ...attachmentRow(),
    task: { projectId: 'project-1', id: 'task-1', deletedAt: null },
  });
  access.getContext.mockResolvedValue({
    projectId: 'project-1',
    role: 'MEMBER',
    permissions: [],
    overrides: null,
    archived: false,
  });
  activities.record.mockResolvedValue(undefined);
  storage.upload.mockResolvedValue(undefined);
  storage.delete.mockResolvedValue(undefined);
  events.publish.mockResolvedValue(undefined);

  const service = new AttachmentsService(
    prisma as unknown as PrismaService,
    access as unknown as AccessService,
    activities as unknown as ActivitiesService,
    storage as unknown as StorageService,
    events as unknown as BoardEventsService,
  );
  return { service, prisma, tx, access, activities, storage, events };
}

describe('AttachmentsService', () => {
  it('publishes task.updated once after uploading an attachment', async () => {
    const { service, prisma, tx, storage, activities, events } = createService();
    prisma.attachment.count.mockResolvedValue(0);
    tx.attachment.create.mockResolvedValue(attachmentRow());

    const result = await service.upload('user-1', 'task-1', {
      originalname: 'photo.png',
      buffer: PNG,
      size: PNG.length,
      mimetype: 'image/png',
    });

    expect(result).toMatchObject({
      id: 'attachment-1',
      taskId: 'task-1',
      fileName: 'photo.png',
      mimeType: 'image/png',
    });
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(activities.record).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when upload validation or permission checks fail', async () => {
    const { service, prisma, access, storage, events } = createService();

    await expect(service.upload('user-1', 'task-1', undefined)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    expect(events.publish).not.toHaveBeenCalled();

    prisma.attachment.count.mockResolvedValue(20);
    await expect(
      service.upload('user-1', 'task-1', {
        originalname: 'photo.png',
        buffer: PNG,
        size: PNG.length,
        mimetype: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'ATTACHMENT_LIMIT_REACHED', status: 422 });
    expect(events.publish).not.toHaveBeenCalled();

    prisma.attachment.count.mockResolvedValue(0);
    await expect(
      service.upload('user-1', 'task-1', {
        originalname: 'malware.exe',
        buffer: Buffer.from('MZ'),
        size: 2,
        mimetype: 'application/x-msdownload',
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE', status: 415 });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();

    access.getContext.mockRejectedValue(new DomainError('NOT_FOUND', 404, 'Project not found'));
    await expect(
      service.upload('outsider', 'task-1', {
        originalname: 'photo.png',
        buffer: PNG,
        size: PNG.length,
        mimetype: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when storage or the database write fails during upload', async () => {
    const { service, prisma, tx, storage, events } = createService();
    prisma.attachment.count.mockResolvedValue(0);
    storage.upload.mockRejectedValueOnce(new DomainError('STORAGE_UNAVAILABLE', 503, 'down'));

    await expect(
      service.upload('user-1', 'task-1', {
        originalname: 'photo.png',
        buffer: PNG,
        size: PNG.length,
        mimetype: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE', status: 503 });
    expect(events.publish).not.toHaveBeenCalled();

    tx.attachment.create.mockRejectedValue(new Error('db down'));
    await expect(
      service.upload('user-1', 'task-1', {
        originalname: 'photo.png',
        buffer: PNG,
        size: PNG.length,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow('db down');
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('publishes task.updated once after deleting an attachment', async () => {
    const { service, tx, storage, events } = createService();
    tx.attachment.delete.mockResolvedValue(attachmentRow());

    await service.remove('user-1', 'attachment-1');

    expect(tx.attachment.delete).toHaveBeenCalledWith({ where: { id: 'attachment-1' } });
    expect(storage.delete).toHaveBeenCalledWith('projects/project-1/tasks/task-1/random.png');
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('publishes after deletion by a moderator with attachment:delete permission', async () => {
    const { service, prisma, access, tx, events } = createService();
    prisma.attachment.findUnique.mockResolvedValue({
      ...attachmentRow({ uploadedById: 'user-2' }),
      task: { projectId: 'project-1', id: 'task-1', deletedAt: null },
    });
    access.getContext.mockResolvedValue({
      projectId: 'project-1',
      role: 'OWNER',
      permissions: ['attachment:delete'],
      overrides: null,
      archived: false,
    });
    tx.attachment.delete.mockResolvedValue(attachmentRow({ uploadedById: 'user-2' }));

    await service.remove('user-1', 'attachment-1');

    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('project-1', 'task.updated', { taskId: 'task-1' });
  });

  it('does not publish when deleting an attachment is forbidden, archived or missing', async () => {
    const { service, prisma, access, storage, events } = createService();

    prisma.attachment.findUnique.mockResolvedValueOnce(null);
    await expect(service.remove('user-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(events.publish).not.toHaveBeenCalled();

    prisma.attachment.findUnique.mockResolvedValue({
      ...attachmentRow({ uploadedById: 'user-2' }),
      task: { projectId: 'project-1', id: 'task-1', deletedAt: null },
    });
    await expect(service.remove('user-1', 'attachment-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
    expect(events.publish).not.toHaveBeenCalled();

    access.getContext.mockResolvedValue({
      projectId: 'project-1',
      role: 'OWNER',
      permissions: ['attachment:delete'],
      overrides: null,
      archived: true,
    });
    await expect(service.remove('user-1', 'attachment-1')).rejects.toMatchObject({
      code: 'PROJECT_ARCHIVED',
      status: 409,
    });
    expect(storage.delete).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('does not publish when deleting an attachment fails in the database', async () => {
    const { service, tx, storage, events } = createService();
    tx.attachment.delete.mockRejectedValue(new Error('db down'));

    await expect(service.remove('user-1', 'attachment-1')).rejects.toThrow('db down');
    expect(storage.delete).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });
});
