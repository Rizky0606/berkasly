import { AppError, ErrorCode } from '../errors.js';

export const JOB_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type JobLifecycleStatus = (typeof JOB_STATUSES)[number];

const TRANSITIONS: Readonly<Record<JobLifecycleStatus, readonly JobLifecycleStatus[]>> = {
  QUEUED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
};

export function canTransitionJob(from: JobLifecycleStatus, to: JobLifecycleStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertJobTransition(from: JobLifecycleStatus, to: JobLifecycleStatus): void {
  if (!canTransitionJob(from, to)) {
    throw new AppError(ErrorCode.CONFLICT, 'Status job tidak memungkinkan perubahan ini.', {
      details: { from, to }
    });
  }
}

export function isTerminalJobStatus(status: JobLifecycleStatus): boolean {
  return status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
}
