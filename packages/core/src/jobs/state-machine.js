import { AppError, ErrorCode } from '../errors.js';
export const JOB_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'];
const TRANSITIONS = {
    QUEUED: ['RUNNING', 'CANCELLED'],
    RUNNING: ['COMPLETED', 'FAILED', 'CANCELLED'],
    COMPLETED: [],
    FAILED: [],
    CANCELLED: []
};
export function canTransitionJob(from, to) {
    return TRANSITIONS[from].includes(to);
}
export function assertJobTransition(from, to) {
    if (!canTransitionJob(from, to)) {
        throw new AppError(ErrorCode.CONFLICT, 'Status job tidak memungkinkan perubahan ini.', {
            details: { from, to }
        });
    }
}
export function isTerminalJobStatus(status) {
    return status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
}
