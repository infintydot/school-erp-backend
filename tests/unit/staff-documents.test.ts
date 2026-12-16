import { describe, expect, it, vi } from 'vitest';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { ObjectStorageService } from '../../src/lib/storage.js';
import { PgStaffDocumentsService } from '../../src/modules/staff-documents/staff-documents.service.js';
import { uploadStaffDocumentMetaSchema } from '../../src/modules/staff-documents/staff-documents.schemas.js';

vi.mock('../../src/db/tenant/tenant-db.js', () => ({
  withTenantDb: (_schema: string, callback: (db: unknown) => unknown) => callback({
    select: () => ({ from: () => ({ where: () => ({
      limit: async () => [{ id: 'employee', authUserId: 'owner' }],
    }) }) }),
    insert: () => ({ values: (data: object) => ({ returning: async () => [data] }) }),
  }),
}));

const tenant = { schemaName: 'tenant_test', slug: 'test' } as TenantContext;
const sample = {
  fileName: 'personal-id-number.pdf', contentType: 'application/pdf',
  documentType: 'aadhaar' as const, bytes: Buffer.from('%PDF-1.4\nsynthetic\n%%EOF'),
};
function setup() {
  const uploadObject = vi.fn(async ({key}: {key: string}) => ({
    key, sizeBytes: sample.bytes.length, bucket: 'erp-documents',
  }));
  const service = new PgStaffDocumentsService({uploadObject} as unknown as ObjectStorageService);
  return {service, uploadObject};
}

describe('Staff document protection', () => {
  it('blocks a transport-only sub-admin before contacting storage', async () => {
    const {service, uploadObject} = setup();
    await expect(service.uploadDocument(tenant, 'employee', sample, {
      userId: 'other', effectiveRoles: ['SUB_ADMIN'], departmentPermissions: ['transport'],
    })).rejects.toThrow(/permission/);
    expect(uploadObject).not.toHaveBeenCalled();
  });

  it('keeps the original scan name out of keys and saved metadata', async () => {
    const {service, uploadObject} = setup();
    const result = await service.uploadDocument(tenant, 'employee', sample, {
      userId: 'manager', effectiveRoles: ['HR'],
    });
    expect(uploadObject.mock.calls[0]?.[0].key).toMatch(/^tenants\/test\/staff\/employee\/aadhaar\/[a-f0-9-]+$/);
    expect(result.fileName).toBe('aadhaar.pdf');
  });

  it('refuses mismatched file contents', async () => {
    const {service, uploadObject} = setup();
    await expect(service.uploadDocument(tenant, 'employee', {...sample, bytes: Buffer.from('invalid')}, {
      userId: 'owner', effectiveRoles: ['CLASS_TEACHER'],
    })).rejects.toThrow(/PDF/);
    expect(uploadObject).not.toHaveBeenCalled();
  });

  it('accepts only masked numbers in document metadata', () => {
    for (const documentNumberMasked of ['XXXX-XXXX-0000', 'AAAAA****A']) {
      expect(uploadStaffDocumentMetaSchema.safeParse({documentNumberMasked}).success).toBe(true);
    }
    expect(uploadStaffDocumentMetaSchema.safeParse({documentNumberMasked:'000000000000'}).success).toBe(false);
  });
});
