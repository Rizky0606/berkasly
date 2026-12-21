import { AppError, ErrorCode } from '@berkasly/core';

interface Waiter {
  resolve(): void;
  reject(error: AppError): void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class Semaphore {
  private available: number;
  private readonly waiters: Waiter[] = [];

  public constructor(slots: number) {
    if (!Number.isSafeInteger(slots) || slots < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'Jumlah slot semaphore tidak valid.');
    }
    this.available = slots;
  }

  public async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    if (this.available > 0) {
      this.available -= 1;
      return this.release.bind(this);
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      if (signal !== undefined) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.'));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
    return this.release.bind(this);
  }

  public availableSlots(): number {
    return this.available;
  }

  private release(): void {
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      if (waiter.signal !== undefined && waiter.onAbort !== undefined) waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.resolve();
      return;
    }
    this.available += 1;
  }
}
