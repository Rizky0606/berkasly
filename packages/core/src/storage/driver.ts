import type { Readable } from 'node:stream';

export interface StoragePutOptions {
  maxBytes?: number;
}

export interface StoragePutResult {
  sizeBytes: number;
  sha256: string;
}

export interface StorageRange {
  start: number;
  end: number;
}

export interface StorageDriver {
  put(sourceKey: string, source: Readable, opts?: StoragePutOptions): Promise<StoragePutResult>;
  getStream(sourceKey: string, range?: StorageRange): Promise<Readable>;
  copyToLocal(sourceKey: string, destinationPath: string): Promise<void>;
  putFromLocal(sourceKey: string, sourcePath: string, opts?: StoragePutOptions): Promise<StoragePutResult>;
  delete(sourceKey: string): Promise<void>;
  exists(sourceKey: string): Promise<boolean>;
}
