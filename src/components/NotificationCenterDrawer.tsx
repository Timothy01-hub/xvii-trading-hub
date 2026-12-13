import { useState } from 'react';
import {
  Bell,
  CheckCheck,
  Laptop,
  Moon,
  Send,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch, subscribeCurrentDeviceToWebPush } from '../lib/api';
import { usePWAInstall } from './PWAInstallButton';
import type {
  NotificationCategory,
  NotificationPreferencesRecord,
  NotificationRecord,
  PushDeviceRecord,
} from '../types/foundation';

interface NotificationCenterDrawerProps {
  open: boolean;
  onClose: () => void;
  notifications: NotificationRecord[];
  unreadCount: number;
  preferences: NotificationPreferencesRecord;
  devices: PushDeviceRecord[];
  vapidConfigured: boolean;
  vapidPublicKey: string | null;
  testModeDeveloperOnly: boolean;
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: string) => void;
}

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  signals: 'Trade Signals',
  signal_updates: 'Signal Updates (SL / TP / Close)',
  chart_alerts: 'Get on the Charts Alerts',
  lessons: 'New Lessons & Courses',
  announcements: 'Admin Announcements',
  billing: 'Subscription & Renewals',
};

export function NotificationCenterDrawer({
  open,
  onClose,
  notifications,
  unreadCount,
  preferences,
  devices,
  vapidConfigured,
  vapidPublicKey,
  testModeDeveloperOnly,
  onRefresh,
  onNavigateTab,
}: NotificationCenterDrawerProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [subTab, setSubTab] = useState<'inbox' | 'settings'>('inbox');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const permissionState =
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';

  const handleMarkAllRead = async () => {
    setErrorMsg(null);
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      await onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to mark notifications as read.');
    }
  };

  const handleOpenNotification = async (n: NotificationRecord) => {
    try {
      await apiFetch(`/api/notifications/${n.id}/open`, { method: 'POST' });
      onNavigateTab(n.deepLinkTab || 'signals');
      onClose();
      await onRefresh();
    } catch {
      onNavigateTab(n.deepLinkTab || 'signals');
      onClose();
    }
  };

  const handleUpdatePrefs = async (next: NotificationPreferencesRecord) => {
    setSavingPrefs(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/notifications/preferences', {
        method: 'PUT',
        body: next,
      });
      await onRefresh();
      setStatusMsg('Notification preferences saved.');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to save preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleEnablePush = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!vapidConfigured || !vapidPublicKey) {
      setErrorMsg('Web Push VAPID public key is not configured on the server yet. In-app live notifications remain active.');
      return;
    }
    setPushBusy(true);
    try {
      const res = await subscribeCurrentDeviceToWebPush(vapidPublicKey);
      if (res.ok) {
        setStatusMsg('Push notifications enabled for this device.');
        await onRefresh();
      } else {
        setErrorMsg(res.error || 'Could not enable push notifications.');
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Failed registering push device.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    try {
      await apiFetch(`/api/notifications/devices/${id}`, { method: 'DELETE' });
      await onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to remove device.');
    }
  };

  const handleSendTestSelf = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/notifications/test-self', { method: 'POST' });
      setStatusMsg('Test notification dispatched to your inbox & active push devices.');
      await onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to send test notification.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex justify-end">
      <div className="w-full max-w-md bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] h-full flex flex-col">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Bell className="w-5 h-5 text-[var(--accent-text)] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                Notifications {unreadCount > 0 ? `(${unreadCount})` : ''}
              </h2>
              <p className="text-xs text-[var(--text-muted)] truncate">
                {testModeDeveloperOnly ? 'Developer Test Mode ON' : 'Instant in-app & PWA push alerts'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notifications"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 pt-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="flex gap-4">
            <button
              type="button"
              onClick={() => setSubTab('inbox')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
                subTab === 'inbox'
                  ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              Inbox ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('settings')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
                subTab === 'settings'
                  ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              Preferences & Devices ({devices.filter((d) => d.isActive).length})
            </button>
          </div>

          {subTab === 'inbox' && unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              className="pb-2.5 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark all read
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="p-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-xs">
              {statusMsg}
            </div>
          )}

          {/* Contextual Push Opt-in & iPhone Add-to-Home-Screen Guidance */}
          {permissionState !== 'granted' && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-4 space-y-2.5">
              <p className="text-xs font-semibold text-[var(--text-primary)]">
                Never miss a live trade signal or SL update
              </p>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Turn on push notifications so new trade setups and &ldquo;Get on the charts&rdquo; alerts reach this phone or desktop even when the app is minimized.
              </p>

              {isIOS && !isInstalled && (
                <div className="p-2.5 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs">
                  <strong>iPhone / iPad Notice:</strong> Apple iOS requires adding {`XVII Trading Hub`} to your Home Screen first (tap <strong>Share</strong> → <strong>Add to Home Screen</strong>), then opening it from your Home Screen icon to enable notifications.
                </div>
              )}

              {permissionState === 'denied' ? (
                <div className="p-2.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs leading-relaxed">
                  Notifications are blocked in your browser. Click the lock/settings icon next to the address bar → set <strong>Notifications</strong> to <strong>Allow</strong>, then reload this page.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={handleEnablePush}
                    className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                  >
                    {pushBusy ? 'Enabling...' : 'Enable Push Notifications'}
                  </button>
                  {isInstallable && !isInstalled && (
                    <button
                      type="button"
                      onClick={() => install()}
                      className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px]"
                    >
                      Install App First
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {subTab === 'inbox' && (
            <div className="space-y-2.5">
              {notifications.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <Bell className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">No notifications yet</p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Trade signals, SL/TP updates, chart alerts, and renewal reminders appear here.
                  </p>
                </div>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleOpenNotification(n)}
                    className={`w-full text-left p-3.5 rounded-xl border transition-colors ${
                      n.isRead
                        ? 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-muted)]'
                        : 'bg-[var(--accent-soft)] border-[var(--accent-border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--text-muted)]">
                      <span className="uppercase">{n.category.replace('_', ' ')}</span>
                      <span>{new Date(n.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-sm font-semibold text-[var(--text-primary)] mt-1">{n.title}</p>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">{n.body}</p>
                  </button>
                ))
              )}
            </div>
          )}

          {subTab === 'settings' && (
            <div className="space-y-5">
              <div className="space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Notification Categories
                </p>
                {(
                  [
                    ['signalsEnabled', 'signals'],
                    ['signalUpdatesEnabled', 'signal_updates'],
                    ['chartAlertsEnabled', 'chart_alerts'],
                    ['lessonsEnabled', 'lessons'],
                    ['announcementsEnabled', 'announcements'],
                    ['billingEnabled', 'billing'],
                  ] as Array<[keyof NotificationPreferencesRecord, NotificationCategory]>
                ).map(([field, cat]) => (
                  <label
                    key={field}
                    className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-subtle)] cursor-pointer"
                  >
                    <span className="text-xs font-medium text-[var(--text-primary)]">{CATEGORY_LABELS[cat]}</span>
                    <input
                      type="checkbox"
                      disabled={savingPrefs}
                      checked={Boolean(preferences[field])}
                      onChange={(e) => handleUpdatePrefs({ ...preferences, [field]: e.target.checked })}
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Sound & Quiet Hours (Africa/Lusaka)
                </p>

                <label className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-subtle)] cursor-pointer">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                    {preferences.soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    In-App Alert Sound
                  </span>
                  <input
                    type="checkbox"
                    disabled={savingPrefs}
                    checked={preferences.soundEnabled}
                    onChange={(e) => handleUpdatePrefs({ ...preferences, soundEnabled: e.target.checked })}
                    className="w-4 h-4 accent-emerald-600"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-subtle)] cursor-pointer">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                    <Moon className="w-4 h-4" />
                    Enable Quiet Hours
                  </span>
                  <input
                    type="checkbox"
                    disabled={savingPrefs}
                    checked={preferences.quietHoursEnabled}
                    onChange={(e) => handleUpdatePrefs({ ...preferences, quietHoursEnabled: e.target.checked })}
                    className="w-4 h-4 accent-emerald-600"
                  />
                </label>

                {preferences.quietHoursEnabled && (
                  <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">Start (CAT)</label>
                        <input
                          type="time"
                          value={preferences.quietHoursStart}
                          onChange={(e) => handleUpdatePrefs({ ...preferences, quietHoursStart: e.target.value })}
                          className="w-full h-9 px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">End (CAT)</label>
                        <input
                          type="time"
                          value={preferences.quietHoursEnd}
                          onChange={(e) => handleUpdatePrefs({ ...preferences, quietHoursEnd: e.target.value })}
                          className="w-full h-9 px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                        />
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                      <span>Allow Trade Signals to bypass Quiet Hours</span>
                      <input
                        type="checkbox"
                        checked={preferences.bypassQuietForSignals}
                        onChange={(e) => handleUpdatePrefs({ ...preferences, bypassQuietForSignals: e.target.checked })}
                        className="w-4 h-4 accent-emerald-600"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                      <span>Allow &ldquo;Get on the Charts&rdquo; Alerts to bypass Quiet Hours</span>
                      <input
                        type="checkbox"
                        checked={preferences.bypassQuietForAlerts}
                        onChange={(e) => handleUpdatePrefs({ ...preferences, bypassQuietForAlerts: e.target.checked })}
                        className="w-4 h-4 accent-emerald-600"
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Registered Devices ({devices.length})
                  </p>
                  <button
                    type="button"
                    onClick={handleSendTestSelf}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
                  >
                    <Send className="w-3 h-3" /> Test Notification
                  </button>
                </div>

                {permissionState === 'granted' && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={handleEnablePush}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
                  >
                    {pushBusy ? 'Syncing Device...' : 'Sync / Register This Device'}
                  </button>
                )}

                {devices.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">No push devices linked yet.</p>
                ) : (
                  <div className="space-y-2">
                    {devices.map((d) => (
                      <div
                        key={d.id}
                        className="p-3 rounded-lg border border-[var(--border-subtle)] flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {d.platform === 'desktop' ? (
                            <Laptop className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          ) : (
                            <Smartphone className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                              {d.deviceLabel} · {d.isActive ? 'Active' : 'Expired'}
                            </p>
                            <p className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                              {d.lastSuccessAt
                                ? `Last delivered ${new Date(d.lastSuccessAt).toLocaleDateString()}`
                                : `Added ${new Date(d.createdAt).toLocaleDateString()}`}
                            </p>
                            {d.lastError && <p className="text-[11px] text-[var(--danger-text)] truncate">{d.lastError}</p>}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveDevice(d.id)}
                          aria-label="Remove device"
                          className="p-2 text-[var(--text-muted)] hover:text-[var(--danger-text)]"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
