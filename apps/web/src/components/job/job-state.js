import { messages } from '../../messages/id';
const jobMessages = messages.job;
const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);
export const INITIAL_POLL_DELAY_MS = 1500;
export const BACKOFF_POLL_DELAY_MS = 5000;
export function isTerminal(status) {
    return TERMINAL_STATUSES.has(status);
}
export function pollDelay(pollCount) {
    return Math.min(INITIAL_POLL_DELAY_MS * (2 ** pollCount), BACKOFF_POLL_DELAY_MS);
}
export const STAGE_LABELS = {
    validating: jobMessages.stages.validating,
    processing: jobMessages.stages.processing,
    verifying: jobMessages.stages.verifying,
    previewing: jobMessages.stages.previewing
};
export const STATUS_LABELS = {
    QUEUED: jobMessages.status.queued,
    RUNNING: jobMessages.status.running,
    COMPLETED: jobMessages.status.completed,
    FAILED: jobMessages.status.failed,
    CANCELLED: jobMessages.status.cancelled
};
