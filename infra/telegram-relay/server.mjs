import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const MAX_BODY_BYTES = 8 * 1024;
const MAX_MESSAGE_LENGTH = 3500;

function respond(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function isAuthorized(header, expectedToken) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7));
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    if (tooLarge) continue;
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) throw new RangeError('request too large');
  return Buffer.concat(chunks).toString('utf8');
}

export function createRelayServer({ relayToken, telegramBotToken, telegramChatId, fetchImpl = fetch }) {
  if (typeof relayToken !== 'string' || !/^[A-Za-z0-9_-]{32,}$/.test(relayToken) || !telegramBotToken || !telegramChatId) {
    throw new TypeError('Relay configuration is invalid');
  }

  return createServer(async (request, response) => {
    try {
      await handleRequest(request, response, { relayToken, telegramBotToken, telegramChatId, fetchImpl });
    } catch {
      if (!response.headersSent) respond(response, 500, { error: 'internal_error' });
      else response.destroy();
    }
  });
}

async function handleRequest(request, response, { relayToken, telegramBotToken, telegramChatId, fetchImpl }) {
  if (request.method === 'GET' && request.url === '/health') {
    respond(response, 200, { ok: true });
    return;
  }
  if (request.method !== 'POST' || request.url !== '/alert') {
    respond(response, 404, { error: 'not_found' });
    return;
  }
  if (!isAuthorized(request.headers.authorization, relayToken)) {
    respond(response, 401, { error: 'unauthorized' });
    return;
  }
  const contentType = request.headers['content-type']?.toLowerCase() ?? '';
  if (!contentType.startsWith('application/json') && !contentType.startsWith('application/x-www-form-urlencoded')) {
    respond(response, 415, { error: 'unsupported_media_type' });
    return;
  }

  let payload;
  try {
    const body = await readBody(request);
    payload = contentType.startsWith('application/json') ? JSON.parse(body) : { text: new URLSearchParams(body).get('text') };
  } catch (error) {
    respond(response, error instanceof RangeError ? 413 : 400, { error: 'invalid_request' });
    return;
  }

  const message = typeof payload?.content === 'string' ? payload.content : payload?.text;
  if (typeof message !== 'string' || message.trim().length === 0 || message.length > MAX_MESSAGE_LENGTH) {
    respond(response, 400, { error: 'invalid_message' });
    return;
  }

  try {
    const telegramResponse = await fetchImpl(`https://api.telegram.org/bot${telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: telegramChatId, text: message, disable_web_page_preview: true }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
    if (!telegramResponse.ok) throw new Error('Telegram request failed');
    const result = await telegramResponse.json();
    if (result?.ok !== true) throw new Error('Telegram rejected the message');
    respond(response, 200, { ok: true });
  } catch {
    respond(response, 502, { error: 'delivery_failed' });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createRelayServer({
    relayToken: process.env.ALERT_RELAY_TOKEN,
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
    telegramChatId: process.env.TELEGRAM_CHAT_ID
  });
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
