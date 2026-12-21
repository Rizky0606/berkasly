import { AppError, ErrorCode } from '../errors.js';
export class AdapterRegistry {
    adapters = [];
    register(adapter) {
        if (this.adapters.some((candidate) => candidate.operation === adapter.operation && candidate.id === adapter.id)) {
            throw new AppError(ErrorCode.CONFLICT, 'Adapter sudah terdaftar.');
        }
        this.adapters.push(adapter);
    }
    resolve(operation, inputs) {
        const candidates = this.adapters.filter((candidate) => candidate.operation === operation && candidate.canHandle(inputs));
        if (candidates.length === 0) {
            throw new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Operasi atau format file tidak didukung.');
        }
        if (candidates.length > 1) {
            throw new AppError(ErrorCode.CONFLICT, 'Konfigurasi adapter tidak jelas.');
        }
        const adapter = candidates.at(0);
        if (adapter === undefined) {
            throw new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Operasi atau format file tidak didukung.');
        }
        return adapter;
    }
    list() {
        return this.adapters;
    }
}
export function createAdapterRegistry(adapters = []) {
    const registry = new AdapterRegistry();
    for (const adapter of adapters)
        registry.register(adapter);
    return registry;
}
