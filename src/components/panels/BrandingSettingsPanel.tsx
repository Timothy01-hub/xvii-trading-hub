import React, { useState } from 'react';
import { Palette, Upload, RotateCcw, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { DEFAULT_BRANDING, useBranding } from '../../lib/branding';
import { ThemeToggle } from '../ThemeToggle';
import type { BrandingSettings, UserProfile } from '../../types/foundation';

interface BrandingSettingsPanelProps {
  currentUser: UserProfile;
}

export function BrandingSettingsPanel({ currentUser }: BrandingSettingsPanelProps) {
  const isDeveloper = currentUser.roleSlug === 'developer';
  const { branding, setBranding } = useBranding();

  const [appName, setAppName] = useState(branding.appName);
  const [appShortName, setAppShortName] = useState(branding.appShortName);
  const [logoUrl, setLogoUrl] = useState(branding.logoUrl);
  const [faviconUrl, setFaviconUrl] = useState(branding.faviconUrl);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleImageUpload = (setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      setError('Upload PNG, JPEG, WebP, or SVG image assets.');
      return;
    }
    if (file.size > 1024 * 1024) {
      setError('Logo and favicon files should be under 1 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setter(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ branding: BrandingSettings }>('/api/settings/branding', {
        method: 'PUT',
        body: {
          appName: appName.trim(),
          appShortName: appShortName.trim(),
          logoUrl: logoUrl.trim(),
          faviconUrl: faviconUrl.trim(),
        },
      });
      setBranding(res.branding);
      setSuccess('Platform branding updated and saved to the database.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save branding settings.');
    } finally {
      setSaving(false);
    }
  };

  const resetDefaults = () => {
    setAppName(DEFAULT_BRANDING.appName);
    setAppShortName(DEFAULT_BRANDING.appShortName);
    setLogoUrl(DEFAULT_BRANDING.logoUrl);
    setFaviconUrl(DEFAULT_BRANDING.faviconUrl);
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
          Appearance & Branding Settings
        </h2>
        <p className="text-sm text-[var(--text-secondary)] mt-1">
          Configure your display theme across devices{isDeveloper ? ' and manage global platform name, logo, and favicon settings.' : '.'}
        </p>
      </div>

      {/* Personal Theme Preference */}
      <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4 max-w-2xl">
        <div>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">Display Theme</h3>
          <p className="text-xs text-[var(--text-muted)] mt-1">
            Your selection is saved to your profile so it follows you across desktop and mobile, with local fallback.
          </p>
        </div>
        <ThemeToggle variant="full" />
      </section>

      {/* Developer-Only Editable Branding */}
      {isDeveloper && (
        <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-6 max-w-2xl">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Palette className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Global Platform Branding</h3>
            </div>
            <button
              type="button"
              onClick={resetDefaults}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Defaults
            </button>
          </div>

          {error && (
            <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
              {error}
            </div>
          )}
          {success && (
            <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{success}</span>
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Full App Name (Login, Headers, Footer, Browser Title)
              </label>
              <input
                type="text"
                required
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Plain Short Name (PWA Short Name, SMS, Emails, Push Titles)
              </label>
              <input
                type="text"
                required
                value={appShortName}
                onChange={(e) => setAppShortName(e.target.value)}
                className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">Logo URL or Upload</label>
                <div className="flex items-center gap-3">
                  <img
                    src={logoUrl || '/logo-placeholder.svg'}
                    alt="Logo preview"
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-lg border border-[var(--border-subtle)] object-cover bg-[var(--bg-surface-muted)] shrink-0"
                  />
                  <input
                    type="text"
                    required
                    value={logoUrl}
                    onChange={(e) => setLogoUrl(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline">
                  <Upload className="w-3.5 h-3.5" />
                  Replace Logo File
                  <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload(setLogoUrl)} />
                </label>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">Favicon URL or Upload</label>
                <div className="flex items-center gap-3">
                  <img
                    src={faviconUrl || '/favicon.svg'}
                    alt="Favicon preview"
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-lg border border-[var(--border-subtle)] object-cover bg-[var(--bg-surface-muted)] shrink-0"
                  />
                  <input
                    type="text"
                    required
                    value={faviconUrl}
                    onChange={(e) => setFaviconUrl(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline">
                  <Upload className="w-3.5 h-3.5" />
                  Replace Favicon File
                  <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload(setFaviconUrl)} />
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="px-5 h-11 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors"
            >
              {saving ? 'Saving Branding...' : 'Save Branding Settings'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
