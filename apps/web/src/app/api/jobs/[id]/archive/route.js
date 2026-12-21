import { Readable } from 'node:stream';
import { FileRole, JobStatus } from '@berkasly/db';
import { AppError, ErrorCode } from '@berkasly/core';
import {} from 'next/server';
import { requireSession } from '../../../../../lib/auth/request.js';
import { errorResponse } from '../../../../../lib/http.js';
import { getServerRuntime } from '../../../../../lib/server.js';
import { createStorageDriver } from '../../../../../lib/files/service.js';
import { createArchiveStream } from '../../../../../lib/jobs/archive.js';
export const runtime = 'nodejs';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export async function GET(request, context) {
    try {
        const session = await requireSession(request);
        const jobId = (await context.params).id;
        if (!UUID_PATTERN.test(jobId))
            throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID job tidak valid.');
        const { config, database } = getServerRuntime();
        const job = await database.job.findFirst({
            where: { id: jobId, userId: session.user.id },
            select: {
                status: true,
                outputs: {
                    where: { role: FileRole.OUTPUT, deletedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
                    orderBy: { createdAt: 'asc' },
                    select: { originalName: true, storageKey: true, sizeBytes: true }
                }
            }
        });
        if (job === null)
            throw new AppError(ErrorCode.NOT_FOUND, 'Job tidak ditemukan.');
        if (job.status !== JobStatus.COMPLETED)
            throw new AppError(ErrorCode.CONFLICT, 'Arsip hanya tersedia untuk job yang selesai.');
        if (job.outputs.length === 0)
            throw new AppError(ErrorCode.NOT_FOUND, 'Output job tidak ditemukan.');
        const stream = createArchiveStream(job.outputs, createStorageDriver(config), config);
        return new Response(Readable.toWeb(stream), {
            status: 200,
            headers: {
                'Content-Type': 'application/zip',
                'Content-Disposition': 'attachment; filename="archive.zip"',
                'X-Content-Type-Options': 'nosniff'
            }
        });
    }
    catch (error) {
        return errorResponse(error);
    }
}
