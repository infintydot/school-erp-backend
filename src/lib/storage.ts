import { Files } from 'files-sdk';
import { neon } from 'files-sdk/neon';
import { getEnv, type Env } from '../config/env.js';
import { ServiceUnavailableError } from './errors.js';
import { logger } from './logger.js';

export interface UploadObjectInput {
  key: string;
  body: Uint8Array;
  contentType: string;
  metadata?: Record<string, string>;
}

export interface UploadObjectResult {
  bucket: string;
  key: string;
  sizeBytes: number;
}

export interface PresignedUrlInput {
  key: string;
  expiresInSeconds?: number;
  fileName?: string;
  contentType?: string;
  disposition?: 'inline' | 'attachment';
}

export interface DownloadedObject {
  bytes: Uint8Array;
  contentType: string;
}

export interface ObjectStorageService {
  readonly bucketName: string;
  isConfigured(): boolean;
  uploadObject(input: UploadObjectInput): Promise<UploadObjectResult>;
  getPresignedUrl(input: PresignedUrlInput): Promise<string>;
  downloadObject(key: string): Promise<DownloadedObject>;
  deleteObject(key: string): Promise<void>;
  deleteObjects(keys: readonly string[]): Promise<void>;
}

/**
 * Sanitizes a user-supplied filename for safe inclusion in S3 object keys and Content-Disposition headers.
 */
export function sanitizeFileName(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? 'document';
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '');
  return (cleaned || 'document').slice(0, 120);
}

/**
 * S3-compatible Neon Object Storage client backed by `files-sdk/neon`.
 */
export class NeonObjectStorageService implements ObjectStorageService {
  public readonly bucketName: string;
  private readonly accessKeyId?: string;
  private readonly secretAccessKey?: string;
  private readonly endpoint?: string;
  private readonly region: string;
  private client: Files | null = null;

  constructor(env?: Pick<Env, 'AWS_ACCESS_KEY_ID' | 'AWS_SECRET_ACCESS_KEY' | 'AWS_ENDPOINT_URL_S3' | 'AWS_REGION' | 'NEON_STORAGE_BUCKET'>) {
    const resolved = env ?? getEnv();
    this.bucketName = resolved.NEON_STORAGE_BUCKET;
    this.accessKeyId = resolved.AWS_ACCESS_KEY_ID;
    this.secretAccessKey = resolved.AWS_SECRET_ACCESS_KEY;
    this.endpoint = resolved.AWS_ENDPOINT_URL_S3;
    this.region = resolved.AWS_REGION;
  }

  isConfigured(): boolean {
    return Boolean(this.accessKeyId && this.secretAccessKey && this.endpoint);
  }

  private getClient(): Files {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableError(
        'Neon Object Storage is not configured yet. Link your Neon project (`neon link`), deploy `neon.ts` (`neon deploy`), and pull S3 credentials (`neon env pull`) so AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_ENDPOINT_URL_S3 are set.',
      );
    }
    if (!this.client) {
      this.client = new Files({
        adapter: neon({
          bucket: this.bucketName,
          endpoint: this.endpoint,
          region: this.region,
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
        }),
      });
    }
    return this.client;
  }

  async uploadObject(input: UploadObjectInput): Promise<UploadObjectResult> {
    const client = this.getClient();
    await client.upload(input.key, input.body, {
      contentType: input.contentType,
      metadata: input.metadata,
    });
    return {
      bucket: this.bucketName,
      key: input.key,
      sizeBytes: input.body.byteLength,
    };
  }

  async getPresignedUrl(input: PresignedUrlInput): Promise<string> {
    const client = this.getClient();
    const safeName = sanitizeFileName(input.fileName ?? 'document');
    const disposition = input.disposition ?? 'inline';
    return client.url(input.key, {
      expiresIn: input.expiresInSeconds ?? 300,
      responseContentDisposition: `${disposition}; filename="${safeName}"`,
      ...(input.contentType ? { responseContentType: input.contentType } : {}),
    });
  }

  async downloadObject(key: string): Promise<DownloadedObject> {
    const client = this.getClient();
    const stored = await client.download(key);
    const bytes = new Uint8Array(await stored.arrayBuffer());
    return {
      bytes,
      contentType: stored.type || 'application/octet-stream',
    };
  }

  async deleteObject(key: string): Promise<void> {
    if (!this.isConfigured()) return;
    const client = this.getClient();
    try {
      await client.delete(key);
    } catch (err) {
      logger.warn({ err, key, bucket: this.bucketName }, 'Failed to delete object from Neon Object Storage');
    }
  }

  async deleteObjects(keys: readonly string[]): Promise<void> {
    if (!this.isConfigured() || keys.length === 0) return;
    const client = this.getClient();
    try {
      await client.delete([...keys]);
    } catch (err) {
      logger.warn({ err, count: keys.length, bucket: this.bucketName }, 'Failed to batch-delete objects from Neon Object Storage');
    }
  }
}
