import type { RealtimeConfig } from '../config.js';
import { createLocalStorageAdapter } from './local-storage.js';
import { createS3StorageAdapter } from './s3-storage.js';
import type { RealtimeStorageAdapter } from './storage-types.js';

export type { RealtimeStorageAdapter } from './storage-types.js';
export {
  createLocalStorageAdapter,
  type LocalStorageOptions,
} from './local-storage.js';
export {
  createS3StorageAdapter,
  buildS3ObjectUrl,
  signAwsSigV4Headers,
  type S3RealtimeStorageOptions,
} from './s3-storage.js';

export type RealtimeStorageConfigInput = Pick<
  RealtimeConfig,
  'storageDriver' | 'storageDir' | 's3'
>;

export function createRealtimeStorageAdapter(
  config: RealtimeStorageConfigInput,
): RealtimeStorageAdapter {
  if (config.storageDriver === 's3') {
    if (config.s3 === undefined) {
      throw new Error('S3 storage configuration is required when storageDriver is "s3"');
    }
    return createS3StorageAdapter({
      ...(config.s3.endpoint !== undefined ? { endpoint: config.s3.endpoint } : {}),
      region: config.s3.region,
      bucket: config.s3.bucket,
      accessKeyId: config.s3.accessKeyId,
      secretAccessKey: config.s3.secretAccessKey,
      prefix: config.s3.prefix,
    });
  }

  return createLocalStorageAdapter({ storageDir: config.storageDir });
}
