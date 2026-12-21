export {
  parseRoomName,
  formatRoomName,
  toTargetKey,
  isSafeRoomSegment,
  type ParsedRoom,
  type TableRoom,
  type FileRoom,
  type RoomInput,
} from './room-name.js';

export {
  loadRealtimeConfig,
  parseAllowedTargets,
  matchAllowedTarget,
  isDocumentFormat,
  isValidTargetPattern,
  inferTargetKind,
  normalizeOrigin,
  type DocumentFormat,
  type StorageDriver,
  type TargetKind,
  type AllowedTargetRule,
  type S3StorageConfig,
  type RealtimeConfig,
  type RealtimeConfigOverrides,
} from './config.js';

export {
  createDefaultCodecRegistry,
  registerCodec,
  getCodec,
  textCodec,
  jsonCodec,
  richtextCodec,
  exportRichTextToHtml,
  type DocumentCodec,
  type CodecRegistry,
  type ProseMirrorDoc,
  type ProseMirrorNode,
  type ProseMirrorMark,
} from './codecs/index.js';

export {
  createRealtimeStorageAdapter,
  createLocalStorageAdapter,
  createS3StorageAdapter,
  buildS3ObjectUrl,
  signAwsSigV4Headers,
  type RealtimeStorageAdapter,
  type RealtimeStorageConfigInput,
  type LocalStorageOptions,
  type S3RealtimeStorageOptions,
} from './storage/index.js';

export {
  FreebaseHttpClient,
  type FreebaseClient,
  type FreebaseHttpClientOptions,
  type VerifyAccessOptions,
  type VerifyAccessResult,
  type LoadInitialTargetResult,
  type SaveTargetPayload,
  type SaveTargetResult,
} from './freebase-client.js';

export {
  DynamicTargetManager,
  type DynamicTargetManagerOptions,
} from './dynamic-config.js';

export {
  createRealtimeServer,
  logEvent,
  type LogLevel,
  type RealtimeLogger,
  type CreateRealtimeServerOptions,
  type RealtimeServerStats,
  type RealtimeServerInstance,
} from './server.js';
