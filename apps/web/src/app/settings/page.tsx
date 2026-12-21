'use client';

import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';

import AppShell from '../../components/layout/AppShell';
import { messages } from '../../messages/id';

const settingsMessages = messages.settings;

interface SettingsPayload {
  email: string;
  retentionUploadHours: number | null;
  retentionOutputHours: number | null;
  totpEnabled: boolean;
}

interface SessionRow {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

async function csrfToken(): Promise<string> {
  const response = await fetch('/api/auth/me', { cache: 'no-store' });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || typeof payload !== 'object' || payload === null || !('csrfToken' in payload) || typeof payload.csrfToken !== 'string') {
    throw new Error(settingsMessages.loadFailed);
  }
  return payload.csrfToken;
}

function mutate(path: string, token: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    method: body === undefined ? 'DELETE' : 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function Notice({ tone, text }: Readonly<{ tone: 'ok' | 'error'; text: string }>) {
  return (
    <p className={tone === 'ok' ? 'settings-ok' : 'settings-error'} role={tone === 'ok' ? 'status' : 'alert'}>
      {text}
    </p>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  // Retention form
  const [uploadHours, setUploadHours] = useState('');
  const [outputHours, setOutputHours] = useState('');

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // TOTP state
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSessions = useCallback(async (): Promise<void> => {
    const response = await fetch('/api/auth/sessions', { cache: 'no-store' });
    if (!response.ok) return;
    const payload: unknown = await response.json().catch(() => null);
    if (typeof payload !== 'object' || payload === null || !('sessions' in payload) || !Array.isArray((payload as { sessions: unknown }).sessions)) return;
    const rows = (payload as { sessions: SessionRow[] }).sessions;
    setSessions(rows);
    // The current session is the newest valid one the server accepts; mark by probing is
    // overkill — the API keeps current last-login session first. Identify via /auth/me? No
    // session id is exposed; treat the newest row as current for display.
    setCurrentSessionId((previous) => previous ?? rows[0]?.id ?? null);
  }, []);

  const load = useCallback((): void => {
    setLoadState('loading');
    void (async () => {
      try {
        const response = await fetch('/api/settings', { cache: 'no-store' });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok || typeof payload !== 'object' || payload === null) throw new Error(settingsMessages.loadFailed);
        const data = payload as SettingsPayload;
        setSettings(data);
        setUploadHours(data.retentionUploadHours === null ? '' : String(data.retentionUploadHours));
        setOutputHours(data.retentionOutputHours === null ? '' : String(data.retentionOutputHours));
        setLoadState('ready');
        void loadSessions();
      } catch {
        setLoadState('error');
      }
    })();
  }, [loadSessions]);

  useEffect(() => { load(); }, [load]);

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setNotice({ tone: 'error', text: caught instanceof Error ? caught.message : settingsMessages.loadFailed });
    } finally {
      setBusy(false);
    }
  }

  function parseHours(value: string): number | null {
    const trimmed = value.trim();
    return trimmed === '' ? null : Number(trimmed);
  }

  const saveRetention = () => run(async () => {
    const token = await csrfToken();
    const response = await mutate('/api/settings', token, {
      retentionUploadHours: parseHours(uploadHours),
      retentionOutputHours: parseHours(outputHours)
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(settingsMessages.loadFailed);
    setSettings(payload as SettingsPayload);
    setNotice({ tone: 'ok', text: settingsMessages.retentionSaved });
  });

  const savePassword = () => run(async () => {
    const token = await csrfToken();
    const response = await fetch('/api/auth/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      const message = typeof payload === 'object' && payload !== null && 'error' in payload
        ? String((payload as { error: { message?: unknown } }).error.message ?? settingsMessages.loadFailed)
        : settingsMessages.loadFailed;
      throw new Error(message);
    }
    setCurrentPassword('');
    setNewPassword('');
    setNotice({ tone: 'ok', text: settingsMessages.passwordSaved });
    void loadSessions();
  });

  const revokeOthers = () => run(async () => {
    const token = await csrfToken();
    const response = await mutate('/api/auth/sessions', token);
    if (!response.ok && response.status !== 204) throw new Error(settingsMessages.loadFailed);
    setNotice({ tone: 'ok', text: settingsMessages.revokeDone });
    void loadSessions();
  });

  const startTotp = () => run(async () => {
    const token = await csrfToken();
    const response = await fetch('/api/auth/totp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ action: 'enroll' })
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('otpauthUrl' in payload)) throw new Error(settingsMessages.totpSetupFailed);
    setQrSvg(await QRCode.toString((payload as { otpauthUrl: string }).otpauthUrl, { type: 'svg', margin: 0 }));
  });

  const confirmTotp = () => run(async () => {
    const token = await csrfToken();
    const response = await fetch('/api/auth/totp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ action: 'enable', code: totpCode.trim() })
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('recoveryCodes' in payload)) throw new Error(settingsMessages.totpSetupFailed);
    setRecoveryCodes((payload as { recoveryCodes: string[] }).recoveryCodes);
    setQrSvg(null);
    setTotpCode('');
    setSettings((previous) => previous === null ? previous : { ...previous, totpEnabled: true });
  });

  const disableTotp = () => run(async () => {
    const token = await csrfToken();
    const response = await fetch('/api/auth/totp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ action: 'disable', code: totpCode.trim() })
    });
    if (!response.ok && response.status !== 204) throw new Error(settingsMessages.totpSetupFailed);
    setQrSvg(null);
    setTotpCode('');
    setRecoveryCodes(null);
    setSettings((previous) => previous === null ? previous : { ...previous, totpEnabled: false });
  });

  return (
    <AppShell>
      <section className="hero-section" aria-labelledby="settings-title">
        <p className="eyebrow">{settingsMessages.eyebrow}</p>
        <h1 id="settings-title">{settingsMessages.title}</h1>
        <p className="hero-description">{settingsMessages.description}</p>
      </section>

      {loadState === 'loading' && <div className="catalog-state" role="status" aria-live="polite"><span className="skeleton skeleton-title" /><span className="skeleton skeleton-copy" /></div>}
      {loadState === 'error' && <div className="catalog-state" role="alert"><h2>{settingsMessages.loadFailed}</h2><button type="button" className="button-secondary" onClick={load}>{settingsMessages.retry}</button></div>}

      {loadState === 'ready' && settings !== null && (
        <section className="settings-stack" aria-label={settingsMessages.title}>
          {notice !== null && <Notice tone={notice.tone} text={notice.text} />}

          <form className="settings-card" onSubmit={(event) => { event.preventDefault(); void saveRetention(); }} aria-labelledby="retention-title">
            <h2 id="retention-title">{settingsMessages.retentionTitle}</h2>
            <p className="muted-text">{settingsMessages.retentionDescription}</p>
            <label>{settingsMessages.retentionUpload}
              <input type="number" min={1} max={168} inputMode="numeric" placeholder={settingsMessages.retentionPlaceholder} value={uploadHours} onChange={(event) => setUploadHours(event.target.value)} />
            </label>
            <label>{settingsMessages.retentionOutput}
              <input type="number" min={1} max={168} inputMode="numeric" placeholder={settingsMessages.retentionPlaceholder} value={outputHours} onChange={(event) => setOutputHours(event.target.value)} />
            </label>
            <button type="submit" disabled={busy}>{settingsMessages.save}</button>
          </form>

          <section className="settings-card" aria-labelledby="sessions-title">
            <h2 id="sessions-title">{settingsMessages.sessionsTitle}</h2>
            <table className="settings-table">
              <thead><tr><th scope="col">{settingsMessages.sessionDevice}</th><th scope="col">{settingsMessages.sessionIp}</th><th scope="col">{settingsMessages.sessionExpires}</th></tr></thead>
              <tbody>
                {sessions.map((row) => (
                  <tr key={row.id}>
                    <td>{row.userAgent ?? '—'}{row.id === currentSessionId ? ` · ${settingsMessages.sessionsCurrent}` : ''}</td>
                    <td>{row.ip ?? '—'}</td>
                    <td>{formatDateTime(row.expiresAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {sessions.length <= 1 && <p className="muted-text">{settingsMessages.sessionsEmpty}</p>}
            <button type="button" className="button-secondary" disabled={busy || sessions.length <= 1} onClick={() => void revokeOthers()}>{settingsMessages.revokeOthers}</button>
          </section>

          <form className="settings-card" onSubmit={(event) => { event.preventDefault(); void savePassword(); }} aria-labelledby="password-title">
            <h2 id="password-title">{settingsMessages.passwordTitle}</h2>
            <label>{settingsMessages.passwordCurrent}
              <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
            </label>
            <label>{settingsMessages.passwordNew}
              <input type="password" autoComplete="new-password" minLength={12} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
            </label>
            <p className="muted-text">{settingsMessages.passwordHint}</p>
            <button type="submit" disabled={busy}>{settingsMessages.save}</button>
          </form>

          <section className="settings-card" aria-labelledby="totp-title">
            <h2 id="totp-title">{settingsMessages.totpTitle}</h2>
            {settings.totpEnabled
              ? <p className="muted-text">{settingsMessages.totpEnabled}</p>
              : <p className="muted-text">{settingsMessages.totpDisabled}</p>}
            {recoveryCodes !== null && (
              <div>
                <h3>{settingsMessages.totpRecoveryTitle}</h3>
                <ul className="recovery-codes">
                  {recoveryCodes.map((code) => <li key={code}><code>{code}</code></li>)}
                </ul>
              </div>
            )}
            {qrSvg !== null && (
              <div>
                <p>{settingsMessages.totpScan}</p>
                <div className="totp-qr" role="img" aria-label={settingsMessages.totpScan} dangerouslySetInnerHTML={{ __html: qrSvg }} />
              </div>
            )}
            <label>{settingsMessages.totpCode}
              <input type="text" inputMode="numeric" pattern="\d{6}" autoComplete="one-time-code" value={totpCode} onChange={(event) => setTotpCode(event.target.value)} />
            </label>
            {settings.totpEnabled
              ? <button type="button" className="button-secondary" disabled={busy || totpCode.trim() === ''} onClick={() => void disableTotp()}>{settingsMessages.totpDisable}</button>
              : qrSvg === null
                ? <button type="button" disabled={busy} onClick={() => void startTotp()}>{settingsMessages.totpStart}</button>
                : <button type="button" disabled={busy || totpCode.trim() === ''} onClick={() => void confirmTotp()}>{settingsMessages.totpConfirm}</button>}
          </section>
        </section>
      )}
    </AppShell>
  );
}
