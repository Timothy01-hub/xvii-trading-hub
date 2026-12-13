import React, { useState } from 'react';
import { MapPin, ShieldAlert, CheckCircle2, Send } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import type { UserProfile } from '../types/foundation';

interface LocationGuardProps {
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
  onLogout: () => void;
}

export function LocationGuard({ user, onUpdated, onLogout }: LocationGuardProps) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appealMessage, setAppealMessage] = useState('');
  const [appealSubmitted, setAppealSubmitted] = useState(false);

  const requestDeviceLocation = () => {
    setError(null);
    if (!navigator.geolocation) {
      setError('Location services are not supported by this browser. You may submit an appeal below.');
      return;
    }

    setChecking(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const isMockSuspected =
            Boolean((navigator as unknown as { webdriver?: boolean }).webdriver) ||
            pos.coords.accuracy === 0;
          const res = await apiFetch<{ user: UserProfile }>('/api/location/check', {
            method: 'POST',
            body: {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              isMockLocation: isMockSuspected,
            },
          });
          onUpdated(res.user);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to verify location.');
        } finally {
          setChecking(false);
        }
      },
      async () => {
        try {
          const res = await apiFetch<{ user: UserProfile }>('/api/location/check', {
            method: 'POST',
            body: { permissionRefused: true },
          });
          onUpdated(res.user);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Location permission is required.');
        } finally {
          setChecking(false);
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const submitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (appealMessage.trim().length < 10) {
      setError('Please describe why you are connecting from this network or location (at least 10 characters).');
      return;
    }
    setChecking(true);
    try {
      await apiFetch('/api/location/appeal', {
        method: 'POST',
        body: { message: appealMessage.trim() },
      });
      setAppealSubmitted(true);
      setAppealMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit appeal.');
    } finally {
      setChecking(false);
    }
  };

  const isBlocked = user.locationStatus === 'blocked';

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      <header className="h-16 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-6 flex items-center justify-between gap-4">
        <BrandMark compact />
        <ThemeToggle variant="compact" />
      </header>

      <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-lg w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex items-start gap-4">
            <div
              className={`w-11 h-11 rounded-lg flex items-center justify-center shrink-0 ${
                isBlocked
                  ? 'bg-[var(--warning-bg)] text-[var(--warning-text)]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              }`}
            >
              {isBlocked ? <ShieldAlert className="w-5 h-5" /> : <MapPin className="w-5 h-5" />}
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[var(--text-primary)]">
                {isBlocked ? 'Regional & Network Access Notice' : 'Confirm Your Location in Zambia'}
              </h1>
              <p className="text-sm text-[var(--text-secondary)] mt-1 leading-relaxed">
                {user.locationReason ||
                  'Access is currently restricted to Zambia without VPN, proxy, or Tor masking.'}
              </p>
            </div>
          </div>

          {error && (
            <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
              {error}
            </div>
          )}

          {!isBlocked ? (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] leading-relaxed space-y-2">
                <p>
                  <strong>Why we ask for location:</strong> Your network region could not be confirmed automatically. Sharing device location confirms you are physically in an approved country and protects free-trial fairness.
                </p>
                <p>
                  If you decline location access, entry will be paused and you can request a manual review.
                </p>
              </div>

              <button
                type="button"
                disabled={checking}
                onClick={requestDeviceLocation}
                className="w-full h-12 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
              >
                <MapPin className="w-4 h-4" />
                {checking ? 'Verifying Coordinates...' : 'Allow & Verify Device Location'}
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-sm text-[var(--text-secondary)] leading-relaxed">
                If you are genuinely located in Zambia and believe your mobile carrier or ISP triggered this safeguard in error, submit an appeal below for our team to review.
              </div>

              {appealSubmitted ? (
                <div className="p-4 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Your appeal ticket has been logged. An authorized Admin will review your network check and update your access.
                  </span>
                </div>
              ) : (
                <form onSubmit={submitAppeal} className="space-y-3">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">Explain Your Situation</label>
                  <textarea
                    rows={3}
                    required
                    value={appealMessage}
                    onChange={(e) => setAppealMessage(e.target.value)}
                    placeholder="e.g. Connecting via Airtel Zambia in Lusaka, not using a VPN."
                    className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  />
                  <button
                    type="submit"
                    disabled={checking}
                    className="w-full h-11 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] transition-colors flex items-center justify-center gap-2"
                  >
                    <Send className="w-4 h-4" />
                    {checking ? 'Submitting...' : 'Submit Appeal for Review'}
                  </button>
                </form>
              )}

              <button
                type="button"
                disabled={checking}
                onClick={requestDeviceLocation}
                className="w-full h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-medium hover:bg-[var(--bg-surface-muted)] transition-colors"
              >
                Retry Location Check
              </button>
            </div>
          )}

          <div className="pt-4 border-t border-[var(--border-subtle)] flex justify-between items-center text-xs text-[var(--text-muted)]">
            <span>Signed in as {user.phoneNumber}</span>
            <button type="button" onClick={onLogout} className="font-medium text-[var(--text-primary)] underline">
              Sign Out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
