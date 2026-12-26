import { AppError, ErrorCode } from '../errors.js';
import type { Adapter, AdapterInputFile } from './types.js';

export class AdapterRegistry {
  private readonly adapters: Adapter[] = [];

  public register(adapter: Adapter): void {
    if (this.adapters.some((candidate) => candidate.operation === adapter.operation && candidate.id === adapter.id)) {
      throw new AppError(ErrorCode.CONFLICT, 'Adapter sudah terdaftar.');
    }
    this.adapters.push(adapter);
  }

  public resolve(operation: string, inputs: Pick<AdapterInputFile, 'mime' | 'sizeBytes'>[]): Adapter {
    const candidates = this.adapters.filter((candidate) => candidate.operation === operation && candidate.canHandle(inputs));
    if (candidates.length === 0) {
      const operationExists = this.adapters.some((adapter) => adapter.operation === operation);
      throw operationExists
        ? new AppError(ErrorCode.UNSUPPORTED_FORMAT, 'Format file ini tidak didukung untuk operasi tersebut.')
        : new AppError(ErrorCode.UNSUPPORTED_OPERATION, 'Operasi ini tidak tersedia.');
    }
    if (candidates.length > 1) {
      throw new AppError(ErrorCode.CONFLICT, 'Konfigurasi adapter tidak jelas.');
    }
    const adapter = candidates.at(0);
    if (adapter === undefined) {
      throw new AppError(ErrorCode.UNSUPPORTED_OPERATION, 'Operasi ini tidak tersedia.');
    }
    return adapter;
  }

  public list(): readonly Adapter[] {
    return this.adapters;
  }
}

export function createAdapterRegistry(adapters: readonly Adapter[] = []): AdapterRegistry {
  const registry = new AdapterRegistry();
  for (const adapter of adapters) registry.register(adapter);
  return registry;
}
