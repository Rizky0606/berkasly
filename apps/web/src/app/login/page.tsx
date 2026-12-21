'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { messages } from '../../messages/id';

const authMessages = messages.auth;

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, ...(totpCode.trim() === '' ? {} : { totpCode: totpCode.trim() }) })
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const message =
          typeof payload === 'object' && payload !== null && 'error' in payload &&
          typeof payload.error === 'object' && payload.error !== null &&
          'message' in payload.error && typeof payload.error.message === 'string'
            ? payload.error.message
            : response.status === 401
              ? authMessages.invalidCredentials
              : authMessages.genericFailure;
        setError(message);
        return;
      }
      router.replace('/');
    } catch {
      setError(authMessages.genericFailure);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <h1>{authMessages.title}</h1>
      <form onSubmit={handleSubmit} noValidate>
        <label htmlFor="email">{authMessages.email}</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.currentTarget.value)}
        />
        <label htmlFor="password">{authMessages.password}</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <label htmlFor="totp">{authMessages.totp}</label>
        <input
          id="totp"
          name="totp"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={totpCode}
          onChange={(event) => setTotpCode(event.currentTarget.value)}
        />
        {error !== null && <p role="alert">{error}</p>}
        <button type="submit" disabled={submitting}>
          {submitting ? authMessages.loading : authMessages.submit}
        </button>
      </form>
    </main>
  );
}
