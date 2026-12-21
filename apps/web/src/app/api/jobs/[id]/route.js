import { NextResponse } from 'next/server';
import { requireMutationProtection, requireSession } from '../../../../lib/auth/request.js';
import { errorResponse } from '../../../../lib/http.js';
import { createStorageDriver } from '../../../../lib/files/service.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { deleteOwnerJob, getOwnerJob } from '../../../../lib/jobs/service.js';
export const runtime = 'nodejs';
export async function DELETE(request, context) {
    try {
        const session = await requireSession(request);
        requireMutationProtection(request, session.token);
        const { config, database } = getServerRuntime();
        await deleteOwnerJob(database, createStorageDriver(config), session.user.id, (await context.params).id);
        return new NextResponse(null, { status: 204 });
    }
    catch (error) {
        return errorResponse(error);
    }
}
export async function GET(request, context) {
    try {
        const session = await requireSession(request);
        const { database } = getServerRuntime();
        const job = await getOwnerJob(database, session.user.id, (await context.params).id);
        return NextResponse.json(job);
    }
    catch (error) {
        return errorResponse(error);
    }
}
