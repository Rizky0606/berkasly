import { Queue, Worker } from 'bullmq';
import { AppError, ErrorCode } from '../errors.js';
export const QUEUE_NAMES = ['heavy', 'light'];
export function isQueueName(value) {
    return value === 'heavy' || value === 'light';
}
export function createJobWorkers(redisUrl, processor, concurrency) {
    const connection = { url: redisUrl, maxRetriesPerRequest: null };
    const create = (name) => new Worker(name, async (job, _token, signal) => processor(job.data, signal), { connection, concurrency: concurrency[name] });
    const heavy = create('heavy');
    const light = create('light');
    return {
        heavy,
        light,
        async close() {
            await Promise.all([heavy.close(), light.close()]);
        }
    };
}
export function createJobQueues(redisUrl) {
    const connection = { url: redisUrl, maxRetriesPerRequest: null };
    const heavy = new Queue('heavy', { connection });
    const light = new Queue('light', { connection });
    const queues = { heavy, light };
    return {
        heavy,
        light,
        async enqueue(name, data) {
            try {
                await queues[name].add(data.operation, data, { jobId: data.jobId });
            }
            catch (cause) {
                throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Antrean job tidak tersedia.', { cause });
            }
        },
        async remove(name, jobId) {
            const job = await queues[name].getJob(jobId);
            if (job !== undefined) {
                await job.remove();
            }
        },
        async has(name, jobId) {
            return (await queues[name].getJob(jobId)) !== undefined;
        },
        async ping() {
            await Promise.all([heavy.getJobCounts(), light.getJobCounts()]);
        },
        async close() {
            await Promise.all([heavy.close(), light.close()]);
        }
    };
}
