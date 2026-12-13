import React, { useRef, useState } from 'react';
import { Camera, CheckCircle2, Clock, FileCheck, ShieldAlert, Upload } from 'lucide-react';
import { apiFetch, clientValidators } from '../lib/api';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import type { UserProfile } from '../types/foundation';

interface KycConsentFlowProps {
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
  onOpenLegal: (type: 'terms' | 'privacy') => void;
  onLogout: () => void;
}

export function KycConsentFlow({ user, onUpdated, onOpenLegal, onLogout }: KycConsentFlowProps) {
  const [acceptedKyc, setAcceptedKyc] = useState(false);
  const [acceptedLocation, setAcceptedLocation] = useState(false);

  const [fullName, setFullName] = useState(user.fullName);
  const [nrcNumber, setNrcNumber] = useState(user.nrcNumber || '');
  const [nrcFrontDataUrl, setNrcFrontDataUrl] = useState('');
  const [nrcBackDataUrl, setNrcBackDataUrl] = useState('');
  const [selfieDataUrl, setSelfieDataUrl] = useState('');

  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = (setter: (val: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Upload JPEG, PNG, or WebP images only.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Each image must be under 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setter(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const startCamera = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      }, 60);
    } catch {
      setError('Camera unavailable or permission denied. You may upload a clear selfie photo instead.');
    }
  };

  const captureSelfie = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      setSelfieDataUrl(canvas.toDataURL('image/jpeg', 0.85));
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOpen(false);
  };

  const submitConsent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!acceptedKyc || !acceptedLocation) {
      setError('Please tick both consent checkboxes before proceeding.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/kyc/consent', {
        method: 'POST',
        body: { acceptedKyc: true, acceptedLocation: true, consentTextVersion: '1.0-draft' },
      });
      onUpdated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save consent.');
    } finally {
      setSubmitting(false);
    }
  };

  const submitKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!fullName.trim() || !clientValidators.isNrcValid(nrcNumber)) {
      setError('Enter your full name and valid Zambian NRC number (format: 123456/10/1).');
      return;
    }
    if (!nrcFrontDataUrl || !nrcBackDataUrl || !selfieDataUrl) {
      setError('Please provide your NRC front photo, NRC back photo, and a live selfie.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/kyc/submit', {
        method: 'POST',
        body: {
          fullName: fullName.trim(),
          nrcNumber: nrcNumber.trim(),
          nrcFrontDataUrl,
          nrcBackDataUrl,
          selfieDataUrl,
        },
      });
      onUpdated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'KYC submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (user.kycStatus === 'pending') {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
        <header className="h-16 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-6 flex items-center justify-between gap-4">
          <BrandMark compact />
          <ThemeToggle variant="compact" />
        </header>
        <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="max-w-lg w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-5">
            <div className="w-11 h-11 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[var(--text-primary)]">Identity Verification in Review</h1>
              <p className="text-sm text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                Your NRC documents and selfie have been encrypted in our private vault. An authorized reviewer will verify your submission shortly before unlocking your 30-day free trial.
              </p>
            </div>
            <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] space-y-1 font-mono">
              <p>Account: {user.fullName}</p>
              <p>NRC: {user.nrcNumber}</p>
              <p>Status: Pending Review</p>
            </div>
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={async () => {
                  const res = await apiFetch<{ user: UserProfile }>('/api/auth/me');
                  onUpdated(res.user);
                }}
                className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] transition-colors min-h-[44px]"
              >
                Check Review Status
              </button>
              <button type="button" onClick={onLogout} className="text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline">
                Sign Out
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      <header className="h-16 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-6 flex items-center justify-between gap-4">
        <BrandMark compact />
        <ThemeToggle variant="compact" />
      </header>

      <div className="flex-1 py-8 px-4 sm:px-8">
        <div className="max-w-2xl mx-auto bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
            <div>
              <p className="text-xs font-medium text-[var(--accent-text)]">
                {!user.hasConsent ? 'Step 1 of 2 · Data & Location Consent' : 'Step 2 of 2 · Identity Verification (KYC)'}
              </p>
              <h1 className="font-display text-xl font-bold text-[var(--text-primary)] mt-0.5">
                {!user.hasConsent ? 'Consent Before Verification' : 'Verify Your Zambian Identity'}
              </h1>
            </div>
            <button type="button" onClick={onLogout} className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline">
              Sign Out
            </button>
          </div>

          {user.kycStatus === 'rejected' && (
            <div className="p-4 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Previous submission requires resubmission</p>
                <p className="mt-1">{user.kycRejectionReason || 'Please upload clearer NRC photos and selfie.'}</p>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
              {error}
            </div>
          )}

          {!user.hasConsent ? (
            <form onSubmit={submitConsent} className="space-y-5">
              <div className="p-5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-sm text-[var(--text-secondary)] space-y-3 leading-relaxed">
                <h2 className="font-semibold text-[var(--text-primary)]">What we collect and why</h2>
                <p>
                  Before accessing the platform, we collect your <strong>National Registration Card (NRC) number</strong>, <strong>front and back photos of your NRC</strong>, a <strong>live selfie</strong>, and your <strong>device IP & geolocation coordinates</strong>.
                </p>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Purpose:</strong> Verify your identity, enforce Zambia regional compliance, and prevent fraud or duplicate 30-day free trials.
                  </li>
                  <li>
                    <strong>Private Storage & Access:</strong> KYC images are stored in an encrypted private bucket—never publicly exposed. Only the platform Developer and explicitly authorized KYC Review Admins can access them using short-lived signed links.
                  </li>
                  <li>
                    <strong>Retention:</strong> Retained while your account is active plus 5 years for anti-fraud compliance, unless deleted earlier via an approved deletion request.
                  </li>
                  <li>
                    <strong>Your Rights:</strong> You can submit a data deletion request anytime from your Member Dashboard.
                  </li>
                </ul>
                <div className="pt-2 flex gap-4 text-xs">
                  <button type="button" onClick={() => onOpenLegal('privacy')} className="text-[var(--accent-text)] font-medium underline">
                    Read Privacy Policy (Draft)
                  </button>
                  <button type="button" onClick={() => onOpenLegal('terms')} className="text-[var(--accent-text)] font-medium underline">
                    Read Terms & Risk Notice
                  </button>
                </div>
              </div>

              <label className="flex items-start gap-3 p-3.5 rounded-lg border border-[var(--border-subtle)] cursor-pointer hover:bg-[var(--bg-surface-muted)] min-h-[48px]">
                <input
                  type="checkbox"
                  checked={acceptedKyc}
                  onChange={(e) => setAcceptedKyc(e.target.checked)}
                  className="mt-1 w-4 h-4 accent-emerald-600"
                />
                <span className="text-sm text-[var(--text-primary)]">
                  I consent to the collection and private storage of my NRC number, NRC front/back photos, and live selfie for identity verification and fraud prevention.
                </span>
              </label>

              <label className="flex items-start gap-3 p-3.5 rounded-lg border border-[var(--border-subtle)] cursor-pointer hover:bg-[var(--bg-surface-muted)] min-h-[48px]">
                <input
                  type="checkbox"
                  checked={acceptedLocation}
                  onChange={(e) => setAcceptedLocation(e.target.checked)}
                  className="mt-1 w-4 h-4 accent-emerald-600"
                />
                <span className="text-sm text-[var(--text-primary)]">
                  I consent to periodic IP and device location checks during sessions to verify physical presence in approved countries (currently Zambia).
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors"
              >
                {submitting ? 'Recording Consent...' : 'Accept & Continue to KYC'}
              </button>
            </form>
          ) : (
            <form onSubmit={submitKyc} className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Full Legal Name (as on NRC)</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">NRC Number (e.g. 123456/10/1)</label>
                  <input
                    type="text"
                    required
                    value={nrcNumber}
                    onChange={(e) => setNrcNumber(e.target.value)}
                    placeholder="123456/10/1"
                    className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="border border-[var(--border-subtle)] rounded-lg p-4 space-y-2.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">NRC Front Photo</span>
                  {nrcFrontDataUrl ? (
                    <div className="flex items-center gap-2 text-xs text-[var(--accent-text)] font-medium">
                      <CheckCircle2 className="w-4 h-4" /> Front photo ready
                    </div>
                  ) : null}
                  <label className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90 cursor-pointer w-full min-h-[44px]">
                    <Upload className="w-4 h-4" />
                    {nrcFrontDataUrl ? 'Replace NRC Front' : 'Upload NRC Front'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleFileChange(setNrcFrontDataUrl)} />
                  </label>
                </div>

                <div className="border border-[var(--border-subtle)] rounded-lg p-4 space-y-2.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">NRC Back Photo</span>
                  {nrcBackDataUrl ? (
                    <div className="flex items-center gap-2 text-xs text-[var(--accent-text)] font-medium">
                      <CheckCircle2 className="w-4 h-4" /> Back photo ready
                    </div>
                  ) : null}
                  <label className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90 cursor-pointer w-full min-h-[44px]">
                    <Upload className="w-4 h-4" />
                    {nrcBackDataUrl ? 'Replace NRC Back' : 'Upload NRC Back'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleFileChange(setNrcBackDataUrl)} />
                  </label>
                </div>
              </div>

              <div className="border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Live Selfie Verification</span>
                  {selfieDataUrl && (
                    <span className="text-xs text-[var(--accent-text)] font-medium inline-flex items-center gap-1">
                      <FileCheck className="w-3.5 h-3.5" /> Selfie captured
                    </span>
                  )}
                </div>

                {cameraOpen && (
                  <div className="space-y-3">
                    <video ref={videoRef} autoPlay playsInline muted className="w-full max-h-64 rounded-lg bg-slate-900 object-cover" />
                    <button
                      type="button"
                      onClick={captureSelfie}
                      className="w-full h-11 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)]"
                    >
                      Capture Live Selfie
                    </button>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-3">
                  <button
                    type="button"
                    onClick={startCamera}
                    className="flex-1 h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] inline-flex items-center justify-center gap-2"
                  >
                    <Camera className="w-4 h-4" />
                    Use Device Camera
                  </button>
                  <label className="flex-1 h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90 inline-flex items-center justify-center gap-2 cursor-pointer">
                    <Upload className="w-4 h-4" />
                    Upload Selfie Photo
                    <input type="file" accept="image/jpeg,image/png,image/webp" capture="user" className="hidden" onChange={handleFileChange(setSelfieDataUrl)} />
                  </label>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors"
              >
                {submitting ? 'Encrypting & Submitting...' : 'Submit KYC for Verification'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
