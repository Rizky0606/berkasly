import { streamOwnedFile } from '../../../../../lib/files/stream-route.js';
export const runtime = 'nodejs';
export async function GET(request, context) {
    const { id } = await context.params;
    return streamOwnedFile(request, id, 'attachment');
}
