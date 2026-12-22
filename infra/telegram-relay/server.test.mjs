import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRelayServer } from './server.mjs';

const RELAY_TOKEN = 'relay-secret-token-that-is-at-least-32-bytes';
const TELEGRAM_TOKEN = 'telegram-secret-token';
const CHAT_ID = '943234355';
const servers = new Set();

async function startServer(fetchImpl) {
  const server = createRelayServer({
    relayToken: RELAY_TOKEN,
    telegramBotToken: TELEGRAM_TOKEN,
    telegramChatId: CHAT_ID,
    fetchImpl
  });
  servers.add(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}` };
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise((resolve) => server.close(resolve))));
  servers.clear();
});

describe('Telegram alert relay', () => {
  it('exposes only a minimal health response', async () => {
    const fetchMock = vi.fn();
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a strong relay token at startup', () => {
    expect(() => createRelayServer({ relayToken: 'weak', telegramBotToken: TELEGRAM_TOKEN, telegramChatId: CHAT_ID }))
      .toThrow('Relay configuration is invalid');
  });

  it('forwards an authorized alert to the configured chat without revealing Telegram credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ content: '[berkasly] DISK_FULL: 80% used' })
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [telegramUrl, options] = fetchMock.mock.calls[0];
    expect(telegramUrl).toBe(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`);
    expect(JSON.parse(options.body)).toEqual({
      chat_id: CHAT_ID,
      text: '[berkasly] DISK_FULL: 80% used',
      disable_web_page_preview: true
    });
  });

  it('accepts URL-encoded host alerts and forwards only their text', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ text: '[berkasly] DISK_FULL: host alert' })
    });

    expect(response.status).toBe(200);
    const [, options] = fetchMock.mock.calls[0];
    expect(JSON.parse(options.body).text).toBe('[berkasly] DISK_FULL: host alert');
  });

  it('rejects unauthorized requests without contacting Telegram', async () => {
    const fetchMock = vi.fn();
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'test' })
    });

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects oversized messages before forwarding', async () => {
    const fetchMock = vi.fn();
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(3501) })
    });

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects request bodies above the relay limit before forwarding', async () => {
    const fetchMock = vi.fn();
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(9000) })
    });

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a generic failure when Telegram responds with a non-2xx status', async () => {
    const fetchMock = vi.fn(async () => new Response('private provider response', { status: 429 }));
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'test' })
    });

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('private provider response');
  });

  it('reports Telegram delivery rejection without echoing its response', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: false, description: 'bot token rejected' }), { status: 200 }));
    const { url } = await startServer(fetchMock);
    const response = await fetch(`${url}/alert`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RELAY_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'test' })
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'delivery_failed' });
  });
});
