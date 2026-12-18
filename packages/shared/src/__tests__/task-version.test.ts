import { describe, expect, it } from 'vitest';
import { updateTaskSchema } from '../schemas';

describe('updateTaskSchema expectedVersion', () => {
  it('passes when expectedVersion is omitted for backward compatibility', () => {
    expect(updateTaskSchema.parse({ title: '任务' })).toEqual({ title: '任务' });
    expect(updateTaskSchema.parse({ title: '任务', expectedVersion: 0 }).expectedVersion).toBe(0);
    expect(updateTaskSchema.parse({ title: '任务', expectedVersion: 3 }).expectedVersion).toBe(3);
  });

  it('rejects negative, fractional or non-numeric expectedVersion', () => {
    expect(updateTaskSchema.safeParse({ title: '任务', expectedVersion: -1 }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ title: '任务', expectedVersion: 1.5 }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ title: '任务', expectedVersion: '1' }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ title: '任务', expectedVersion: null }).success).toBe(
      false,
    );
    expect(updateTaskSchema.safeParse({ title: '任务', expectedVersion: Number.NaN }).success).toBe(
      false,
    );
  });
});
