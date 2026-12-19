import React, { useEffect, useState } from 'react';
import { ShieldCheck, Phone, Mail, Lock, ArrowRight, KeyRound, AlertCircle, Calculator, BookMarked, Globe2 } from 'lucide-react';
import { apiFetch, clientValidators, setAuthToken } from '../lib/api';
import { useBranding } from '../lib/branding';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import { PWAInstallButton } from './PWAInstallButton';
import { MarketSessionClock } from './MarketSessionClock';
import type { UserProfile } from '../types/foundation';

interface AuthPortalProps {
  needsDeveloperSetup: boolean;
  requiresBootstrapSecret: boolean;
  onAuthenticated: (user: UserProfile) => void;
  onOpenLegal: (type: 'terms' | 'privacy') => void;
  /** True only on the private /xvii-desk-5b4n8k/ entry: shows the Admin & Developer portal. */
  staffPortal?: boolean;
}

type AuthMode = 'login' | 'signup' | 'recover' | 'bootstrap';

export function AuthPortal({
  needsDeveloperSetup,
  requiresBootstrapSecret,
  onAuthenticated,
  onOpenLegal,
  staffPortal = false,
}: AuthPortalProps) {
  const { branding } = useBranding();
  const showDeveloperSetup = staffPortal && needsDeveloperSetup;
  const [mode, setMode] = useState<AuthMode>(staffPortal && needsDeveloperSetup ? 'bootstrap' : 'login');

  useEffect(() => {
    if (!staffPortal) return;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, [staffPortal]);
  const [loginMethod, setLoginMethod] = useState<'password' | 'otp'>('password');

  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [googleEmail, setGoogleEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [bootstrapSecret, setBootstrapSecret] = useState('');

  const [otpSent, setOtpSent] = useState(false);
  const [previewOtp, setPreviewOtp] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
    setInfo(null);
  };

  const handleRequestOtp = async (purpose: 'signup' | 'login' | 'recovery', preferChannel?: 'email') => {
    resetMessages();
    if (!clientValidators.isPhoneValid(phoneNumber)) {
      setError('Enter a valid Zambian phone number (e.g. +260 97 123 4567 or 0971234567).');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ sent: boolean; message: string; channel?: 'sms' | 'email' | 'preview'; maskedEmail?: string; previewOtp?: string }>('/api/auth/request-otp', {
        method: 'POST',
        body: {
          phoneNumber,
          purpose,
          googleEmail: googleEmail.trim() || undefined,
          ...(preferChannel ? { preferChannel } : {}),
        },
      });
      setOtpSent(true);
      setPreviewOtp(res.previewOtp || null);
      setInfo(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send OTP.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    if (mode === 'bootstrap') {
      if (!fullName.trim() || !clientValidators.isPhoneValid(phoneNumber) || !clientValidators.isEmailValid(googleEmail) || !clientValidators.isPasswordValid(password)) {
        setError('Provide your full name, valid phone number, Google email, and an 8+ character password.');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/bootstrap-developer', {
          method: 'POST',
          body: { fullName, phoneNumber, googleEmail, password, bootstrapSecret },
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to complete Developer setup.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'signup') {
      if (
        !fullName.trim() ||
        !clientValidators.isPhoneValid(phoneNumber) ||
        !clientValidators.isEmailValid(googleEmail) ||
        !clientValidators.isPasswordValid(password) ||
        !/^\d{6}$/.test(otpCode.trim())
      ) {
        setError('Complete all fields, verify your phone with the 6-digit SMS code, and use an 8+ character password.');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
          method: 'POST',
          body: { fullName, phoneNumber, googleEmail, password, otpCode: otpCode.trim() },
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Registration failed.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'recover') {
      if (!clientValidators.isPhoneValid(phoneNumber) || !/^\d{6}$/.test(otpCode.trim()) || !clientValidators.isPasswordValid(password)) {
        setError('Enter your phone number, 6-digit recovery code, and a new 8+ character password.');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch<{ recovered: boolean; message: string }>('/api/auth/recover', {
          method: 'POST',
          body: { phoneNumber, otpCode: otpCode.trim(), newPassword: password },
        });
        setInfo(res.message);
        setMode('login');
        setLoginMethod('password');
        setOtpCode('');
        setPassword('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Recovery failed.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!phoneNumber.trim() || (loginMethod === 'password' && !password) || (loginMethod === 'otp' && !/^\d{6}$/.test(otpCode.trim()))) {
      setError('Enter your phone number (or email) and your password or 6-digit SMS code.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
        method: 'POST',
        body: {
          identifier: phoneNumber.trim(),
          password: loginMethod === 'password' ? password : '',
          otpCode: loginMethod === 'otp' ? otpCode.trim() : '',
        },
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen xvii-bg-passthrough text-[var(--text-primary)] flex flex-col">
      {/* Header */}
      <header className="h-16 bg-[var(--bg-surface)]/95 backdrop-blur-md border-b border-[var(--border-subtle)] px-4 sm:px-6 lg:px-10 flex items-center justify-between gap-3 sticky top-0 z-20">
        <BrandMark />

        <div className="hidden lg:flex items-center gap-4">
          <MarketSessionClock />
          <nav className="flex items-center gap-5 text-xs font-medium text-[var(--text-secondary)]">
            <button type="button" onClick={() => onOpenLegal('terms')} className="hover:text-[var(--text-primary)] whitespace-nowrap">
              Terms &amp; Risk
            </button>
            <button type="button" onClick={() => onOpenLegal('privacy')} className="hover:text-[var(--text-primary)] whitespace-nowrap">
              Privacy
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <div className="lg:hidden">
            <MarketSessionClock compact />
          </div>
          <PWAInstallButton />
          <ThemeToggle variant="compact" />
          {!staffPortal && (
          <button
            type="button"
            onClick={() => {
              resetMessages();
              setMode(mode === 'signup' ? 'login' : 'signup');
            }}
            className="xvii-tactile hidden sm:inline-flex px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            {mode === 'signup' ? 'Member Sign In' : 'Start 30-Day Trial'}
          </button>
          )}
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
          {/* Left Institutional Editorial Desk */}
          <section className="xvii-card xvii-animate-card xvii-stagger-1 lg:col-span-5 flex flex-col justify-between rounded-2xl p-6 sm:p-8 space-y-7">
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--gold-text)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--gold-primary)]" />
                <span>Private Trading Desk</span>
              </div>
              <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)] tracking-tight leading-[1.12] text-balance">
                Institutional discipline for structured forex execution.
              </h1>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                Built for serious traders—not noisy group chats. Every {branding.appShortName} member is identity-verified and equipped with live liquidity tracking, position sizing, and structured curriculum.
              </p>
            </div>

            <div className="xvii-gold-rule" />

            <div className="space-y-3.5">
              <div className="flex items-start gap-3">
                <Globe2 className="w-4 h-4 text-[var(--gold-text)] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-xs font-semibold text-[var(--text-primary)]">Live Global Liquidity Clock (CAT)</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
                    Track Tokyo, London, and New York desks plus peak London–NY overlap in real time.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Calculator className="w-4 h-4 text-[var(--gold-text)] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-xs font-semibold text-[var(--text-primary)]">Built-In Risk &amp; Lot Calculator</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
                    Size positions with exact R:R ratios and one-click setup tickets for XVII rooms.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <BookMarked className="w-4 h-4 text-[var(--accent-text)] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-xs font-semibold text-[var(--text-primary)]">Personal Edge &amp; Trade Journal</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
                    Log every execution privately with automatic Win Rate, Net R, and streak tracking.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <ShieldCheck className="w-4 h-4 text-[var(--accent-text)] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-xs font-semibold text-[var(--text-primary)]">Verified One-Person Access</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
                    Bound to your Zambian phone, Google email, and NRC to keep rooms high-signal.
                  </p>
                </div>
              </div>
            </div>

            <div className="text-[11px] text-[var(--text-muted)] leading-relaxed bg-[var(--bg-surface-muted)]/70 border border-[var(--border-subtle)] rounded-xl p-3.5">
              Risk Warning: Foreign exchange trading carries substantial risk of loss. All curriculum, signals, and calculators are strictly educational and do not constitute financial advice.
            </div>
          </section>

          {/* Right Auth Form */}
          <section className="xvii-card xvii-animate-card xvii-stagger-2 lg:col-span-7 rounded-2xl p-6 sm:p-8 flex flex-col justify-center">
            <div className="mb-5">
              <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--gold-text)] font-semibold">
                {mode === 'bootstrap'
                  ? 'Initial Setup'
                  : mode === 'signup'
                  ? 'New Member Enrollment'
                  : mode === 'recover'
                  ? 'Credential Recovery'
                  : staffPortal
                  ? 'Admin & Developer Portal'
                  : 'Member Portal'}
              </p>
              <h2 className="font-editorial text-2xl sm:text-3xl font-semibold text-[var(--text-primary)] mt-0.5">
                {mode === 'bootstrap'
                  ? 'Claim Developer Desk'
                  : mode === 'signup'
                  ? 'Create Your Verified Account'
                  : mode === 'recover'
                  ? 'Restore Workspace Access'
                  : staffPortal
                  ? 'Admin & Developer Sign In'
                  : 'Enter the Trading Desk'}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] rounded-xl mb-6">
              {showDeveloperSetup && (
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    setMode('bootstrap');
                  }}
                  className={`xvii-tactile flex-1 px-3 py-2 text-xs font-medium rounded-lg whitespace-nowrap min-h-[38px] ${
                    mode === 'bootstrap'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--gold-border)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  First-Run Developer Setup
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setMode('login');
                }}
                className={`xvii-tactile flex-1 px-3 py-2 text-xs font-medium rounded-lg whitespace-nowrap min-h-[38px] ${
                  mode === 'login'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--gold-border)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Sign In
              </button>
              {!staffPortal && (
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setMode('signup');
                }}
                className={`xvii-tactile flex-1 px-3 py-2 text-xs font-medium rounded-lg whitespace-nowrap min-h-[38px] ${
                  mode === 'signup'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--gold-border)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Member Sign Up
              </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setMode('recover');
                }}
                className={`xvii-tactile flex-1 px-3 py-2 text-xs font-medium rounded-lg whitespace-nowrap min-h-[38px] ${
                  mode === 'recover'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--gold-border)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Recover Access
              </button>
            </div>

            {error && (
              <div className="mb-5 p-3.5 rounded-xl bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {info && (
              <div className="mb-5 p-3.5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm space-y-1">
                <p>{info}</p>
                {previewOtp && (
                  <p className="font-mono text-xs">
                    Preview SMS Code ({branding.appShortName}): <strong>{previewOtp}</strong>
                  </p>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'bootstrap' && (
                <div className="p-3.5 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] leading-relaxed">
                  No Developer super-admin account exists yet. Claim the primary Developer account below to manage permissions, branding, security logs, and Admin accounts.
                </div>
              )}

              {(mode === 'signup' || mode === 'bootstrap') && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Full Legal Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Chanda Mulenga"
                    className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {mode === 'login' ? 'Zambian Phone Number or Google Email' : 'Zambian Phone Number (+260)'}
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Phone className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                    <input
                      type="text"
                      required
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="+260 97 123 4567"
                      className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                    />
                  </div>
                  {(mode === 'signup' || mode === 'recover' || (mode === 'login' && loginMethod === 'otp')) && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleRequestOtp(mode === 'signup' ? 'signup' : mode === 'recover' ? 'recovery' : 'login')}
                      className="xvii-tactile px-4 h-11 rounded-lg border border-[var(--gold-border)] bg-[var(--gold-soft)] text-xs font-semibold text-[var(--gold-text)] hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      {otpSent ? 'Resend code' : 'Send code'}
                    </button>
                  )}
                </div>
                {(mode === 'recover' || (mode === 'login' && loginMethod === 'otp')) && (
                  <div className="mt-1.5 flex justify-end">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleRequestOtp(mode === 'recover' ? 'recovery' : 'login', 'email')}
                      className="text-xs font-medium text-[var(--accent-text)] hover:underline disabled:opacity-50"
                    >
                      Email me the code instead
                    </button>
                  </div>
                )}
              </div>

              {(mode === 'signup' || mode === 'bootstrap') && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Bound Google Email</label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                    <input
                      type="email"
                      required
                      value={googleEmail}
                      onChange={(e) => setGoogleEmail(e.target.value)}
                      placeholder="name@gmail.com"
                      className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                    />
                  </div>
                </div>
              )}

              {mode === 'login' && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[var(--text-muted)]">Sign-in method</span>
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setLoginMethod(loginMethod === 'password' ? 'otp' : 'password');
                    }}
                    className="font-medium text-[var(--accent-text)] hover:underline"
                  >
                    {loginMethod === 'password' ? 'Use one-time SMS OTP instead' : 'Use password instead'}
                  </button>
                </div>
              )}

              {(mode === 'signup' || mode === 'recover' || (mode === 'login' && loginMethod === 'otp')) && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    {mode === 'signup' ? '6-Digit SMS Verification Code' : '6-Digit Verification Code'}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="000000"
                      className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                    />
                  </div>
                </div>
              )}

              {(mode === 'bootstrap' || mode === 'signup' || mode === 'recover' || (mode === 'login' && loginMethod === 'password')) && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    {mode === 'recover' ? 'New Password (8+ characters)' : 'Password'}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                    />
                  </div>
                </div>
              )}

              {mode === 'bootstrap' && requiresBootstrapSecret && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Developer Bootstrap Secret</label>
                  <input
                    type="password"
                    required
                    value={bootstrapSecret}
                    onChange={(e) => setBootstrapSecret(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="xvii-tactile w-full h-12 rounded-xl bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-60 flex items-center justify-center gap-2 mt-2 shadow-xs"
              >
                <span>
                  {loading
                    ? 'Verifying...'
                    : mode === 'bootstrap'
                    ? 'Create Developer Account'
                    : mode === 'signup'
                    ? 'Create Verified Member Account'
                    : mode === 'recover'
                    ? 'Reset Password'
                    : 'Sign In Securely'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          </section>
        </div>
      </main>

      {/* Footer */}
      <footer className="px-6 py-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-muted)]">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span className="font-editorial text-sm font-semibold text-[var(--text-secondary)]">{branding.appName}</span>
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => onOpenLegal('terms')} className="hover:text-[var(--text-primary)] underline">
              Terms &amp; Risk Notice
            </button>
            <button type="button" onClick={() => onOpenLegal('privacy')} className="hover:text-[var(--text-primary)] underline">
              Privacy Policy
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
