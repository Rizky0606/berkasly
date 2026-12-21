import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export function GET(): NextResponse {
  return NextResponse.json({ status: 'ok' }, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' }
  });
}
