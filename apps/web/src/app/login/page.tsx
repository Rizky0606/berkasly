'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { messages } from '../../messages/id';
import {
  AlertCircleIcon,
  ArrowRightIcon,
  BrandFolderIcon,
  EyeIcon,
  EyeOffIcon,
  FilePdfIcon,
  ShieldIcon
} from '../../components/ui/Icons';

const authMessages = messages.auth;

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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
    <div className="login-shell">
      <section className="login-hero" aria-label="Berkasly">
        <div className="login-hero-bg" aria-hidden="true" />
        <div className="brand" style={{ position: 'relative', zIndex: 1 }}>
          <span className="brand-mark" aria-hidden="true">
            <BrandFolderIcon size={20} />
          </span>
          <span className="brand-name">Berkasly</span>
        </div>

        <div className="login-hero-content">
          <h1>{authMessages.heroTitle}</h1>
          <p>{authMessages.heroSubtitle}</p>

          <div className="login-showcase" aria-hidden="true">
            <div className="login-glass-card login-sample-card">
              <div className="login-sample-left">
                <span className="icon-box icon-box-peach">
                  <FilePdfIcon size={20} />
                </span>
                <div>
                  <p className="login-card-title">{authMessages.sampleFileName}</p>
                  <p className="login-card-sub">{authMessages.sampleFileMeta}</p>
                </div>
              </div>
              <span className="status-pill status-pill-teal">{authMessages.sampleReduction}</span>
            </div>

            <div className="login-feature-row">
              <div className="login-glass-card">
                <span className="icon-box icon-box-sm icon-box-teal">
                  <ShieldIcon size={18} />
                </span>
                <div>
                  <p className="login-card-title">{authMessages.privacyTitle}</p>
                  <p className="login-card-sub">{authMessages.privacyDesc}</p>
                </div>
              </div>
              <div className="login-glass-card">
                <span className="icon-box icon-box-sm icon-box-terra">
                  <EyeOffIcon size={18} />
                </span>
                <div>
                  <p className="login-card-title">{authMessages.noTrackingTitle}</p>
                  <p className="login-card-sub">{authMessages.noTrackingDesc}</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="login-hero-footer">
          <span>© {new Date().getFullYear()} {authMessages.footerBrand}</span>
          <span className="login-operational">
            <span className="login-operational-dot" aria-hidden="true" />
            {authMessages.systemOperational}
          </span>
        </div>
      </section>

      <main className="login-panel">
        <div className="login-form-wrap">
          <h2>{authMessages.title}</h2>
          <p className="login-subtitle">{authMessages.subtitle}</p>

          {error !== null && (
            <div className="login-error-banner" role="alert">
              <AlertCircleIcon size={18} />
              <span>{error}</span>
            </div>
          )}

          <form className="login-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="form-field">
              <label htmlFor="email">{authMessages.email}</label>
              <input
                id="email"
                name="email"
                type="email"
                className="form-input"
                autoComplete="username"
                placeholder={authMessages.emailPlaceholder}
                required
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="password">{authMessages.password}</label>
              <div className="password-input-wrap">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  autoComplete="current-password"
                  placeholder={authMessages.passwordPlaceholder}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.currentTarget.value)}
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  aria-label={showPassword ? authMessages.hidePassword : authMessages.showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                </button>
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="totp">{authMessages.totp}</label>
              <input
                id="totp"
                name="totp"
                type="text"
                className="form-input"
                inputMode="text"
                autoComplete="one-time-code"
                placeholder={authMessages.totpPlaceholder}
                value={totpCode}
                onChange={(event) => setTotpCode(event.currentTarget.value)}
              />
            </div>

            <button type="submit" className="button-primary login-submit" disabled={submitting}>
              <span>{submitting ? authMessages.loading : authMessages.submit}</span>
              {!submitting && <ArrowRightIcon size={18} />}
            </button>
          </form>

          <div className="login-security-note">
            <ShieldIcon size={18} />
            <p style={{ margin: 0 }}>{authMessages.securityNote}</p>
          </div>
        </div>
      </main>
    </div>
  );
}
