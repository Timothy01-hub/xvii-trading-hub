import { useEffect, useState } from 'react';
import {
  Activity,
  LayoutDashboard,
  Users,
  FileCheck2,
  MapPin,
  Scale,
  ShieldAlert,
  FileSearch,
  Bug,
  Layers,
  CreditCard,
  ShieldCheck,
  Settings,
  Receipt,
  BarChart3,
  Wallet,
  BookOpen,
  MessageSquare,
  X,
} from 'lucide-react';
import { apiFetch, openSignalsRealtimeStream, playNotificationChime, setAuthToken } from './lib/api';
import { ThemeProvider, useTheme } from './lib/theme';
import { BrandingProvider, useBranding } from './lib/branding';
import { IsolatedErrorBoundary } from './components/ErrorBoundary';
import { LegalModal } from './components/LegalModal';
import { AuthPortal } from './components/AuthPortal';
import { LocationGuard } from './components/LocationGuard';
import { KycConsentFlow } from './components/KycConsentFlow';
import { AppShell, type NavItem } from './components/AppShell';
import { BrandMark } from './components/BrandMark';
import { ChartAlertBanner } from './components/ChartAlertBanner';
import { NotificationCenterDrawer } from './components/NotificationCenterDrawer';
import { UpdatePrompt } from './components/UpdatePrompt';
import { ImpersonationBanner } from './components/ImpersonationBanner';
import { OverviewPanel } from './components/panels/OverviewPanel';
import { PermissionsAndStaffPanel } from './components/panels/PermissionsAndStaffPanel';
import { KycAndCompliancePanel } from './components/panels/KycAndCompliancePanel';
import { SecurityAndLogsPanel } from './components/panels/SecurityAndLogsPanel';
import { MemberDashboard } from './components/panels/MemberDashboard';
import { BillingManagementPanel } from './components/panels/BillingManagementPanel';
import { BrandingSettingsPanel } from './components/panels/BrandingSettingsPanel';
import { LessonsManagementPanel } from './components/panels/LessonsManagementPanel';
import { SignalsManagementPanel } from './components/panels/SignalsManagementPanel';
import { CommunityChatPanel } from './components/panels/CommunityChatPanel';
import type {
  ChartAlertRecord,
  LegalDocument,
  NotificationPreferencesRecord,
  NotificationRecord,
  PushDeviceRecord,
  UserProfile,
} from './types/foundation';

const STAFF_PORTAL_PATH = '/xvii-desk-5b4n8k';

function isStaffPortalPath(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  return p === STAFF_PORTAL_PATH;
}

export default function App() {
  return (
    <ThemeProvider>
      <BrandingProvider>
        <AppContent />
      </BrandingProvider>
    </ThemeProvider>
  );
}

function AppContent() {
  const { syncFromProfile } = useTheme();
  const { branding } = useBranding();

  const [booting, setBooting] = useState(true);
  const [needsDevSetup, setNeedsDevSetup] = useState(false);
  const [requiresBootstrapSecret, setRequiresBootstrapSecret] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      const urlTab = new URLSearchParams(window.location.search).get('tab');
      if (urlTab) return urlTab;
    }
    return 'overview';
  });
  const [legalDocs, setLegalDocs] = useState<LegalDocument[]>([]);
  const [openLegalType, setOpenLegalType] = useState<'terms' | 'privacy' | 'refund' | null>(null);

  useEffect(() => {
    let mounted = true;
    async function bootstrap() {
      try {
        const [boot, legal] = await Promise.all([
          apiFetch<{ needsDeveloperSetup: boolean; developerBootstrapRequiresSecret: boolean }>('/api/auth/bootstrap-status'),
          apiFetch<{ documents: LegalDocument[] }>('/api/legal'),
        ]);
        if (mounted) {
          setNeedsDevSetup(boot.needsDeveloperSetup);
          setRequiresBootstrapSecret(boot.developerBootstrapRequiresSecret);
          setLegalDocs(legal.documents);
        }
      } catch {
        // Fallback safely
      } finally {
        if (mounted) setBooting(false);
      }
    }
    bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  // Periodic session & location check every 5 minutes during active non-developer sessions
  useEffect(() => {
    if (!user || user.roleSlug === 'developer') return;
    const interval = setInterval(async () => {
      try {
        const res = await apiFetch<{ user: UserProfile }>('/api/auth/me');
        setUser(res.user);
      } catch {
        setAuthToken(null);
        setUser(null);
      }
    }, 5 * 60_000);
    return () => clearInterval(interval);
  }, [user?.id, user?.roleSlug]);

  const handleAuthenticated = (u: UserProfile) => {
    setUser(u);
    syncFromProfile(u.themePreference);
    setNeedsDevSetup(false);
    setActiveTab('overview');
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout error
    }
    setAuthToken(null);
    setUser(null);
    setActiveTab('overview');
  };

  const handleImpersonationSwitch = (nextUser: UserProfile) => {
    setUser(nextUser);
    setActiveTab('overview');
  };

  const activeLegalDoc = openLegalType ? legalDocs.find((d) => d.docType === openLegalType) || null : null;

  if (booting) {
    return (
      <div className="min-h-screen xvii-bg-passthrough text-[var(--text-primary)] flex flex-col items-center justify-center p-6 gap-5">
        <div className="xvii-animate-card flex flex-col items-center gap-4">
          <BrandMark />
          <div className="w-44 h-1 rounded-full xvii-skeleton" />
          <p className="text-xs uppercase tracking-[0.16em] text-[var(--text-muted)] font-medium">
            Initializing {branding.appShortName} Desk
          </p>
        </div>
      </div>
    );
  }

  return (
    <IsolatedErrorBoundary moduleName="global-root" isGlobal>
      {user && user.impersonation?.active && (
        <ImpersonationBanner user={user} onUserSwitched={handleImpersonationSwitch} />
      )}

      {!user ? (
        <AuthPortal
          staffPortal={isStaffPortalPath()}
          needsDeveloperSetup={needsDevSetup}
          requiresBootstrapSecret={requiresBootstrapSecret}
          onAuthenticated={handleAuthenticated}
          onOpenLegal={(type) => setOpenLegalType(type)}
        />
      ) : user.roleSlug !== 'developer' &&
        !user.impersonation?.active &&
        (user.locationStatus === 'gps_required' || user.locationStatus === 'blocked') ? (
        <IsolatedErrorBoundary moduleName="location-guard">
          <LocationGuard user={user} onUpdated={setUser} onLogout={handleLogout} />
        </IsolatedErrorBoundary>
      ) : user.roleSlug === 'member' && (!user.hasConsent || user.kycStatus !== 'approved') ? (
        <IsolatedErrorBoundary moduleName="kyc-consent-flow">
          <KycConsentFlow
            user={user}
            onUpdated={setUser}
            onOpenLegal={(type) => setOpenLegalType(type)}
            onLogout={handleLogout}
          />
        </IsolatedErrorBoundary>
      ) : (
        <RoleWorkspace
          user={user}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onUserUpdated={setUser}
          onImpersonationSwitch={handleImpersonationSwitch}
          onLogout={handleLogout}
          onOpenLegal={(type) => setOpenLegalType(type)}
        />
      )}

      <LegalModal document={activeLegalDoc} onClose={() => setOpenLegalType(null)} />
      <UpdatePrompt />
    </IsolatedErrorBoundary>
  );
}

const DEFAULT_PREFS: NotificationPreferencesRecord = {
  signalsEnabled: true,
  signalUpdatesEnabled: true,
  chartAlertsEnabled: true,
  lessonsEnabled: true,
  announcementsEnabled: true,
  billingEnabled: true,
  soundEnabled: true,
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '06:00',
  bypassQuietForSignals: true,
  bypassQuietForAlerts: true,
};

function RoleWorkspace({
  user,
  activeTab,
  onSelectTab,
  onUserUpdated,
  onImpersonationSwitch,
  onLogout,
  onOpenLegal,
}: {
  user: UserProfile;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onUserUpdated: (u: UserProfile) => void;
  onImpersonationSwitch: (u: UserProfile) => void;
  onLogout: () => void;
  onOpenLegal: (type: 'terms' | 'privacy' | 'refund') => void;
}) {
  const isDev = user.roleSlug === 'developer';
  const has = (code: string) => isDev || user.permissions.includes(code);

  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState<NotificationPreferencesRecord>(DEFAULT_PREFS);
  const [devices, setDevices] = useState<PushDeviceRecord[]>([]);
  const [vapidInfo, setVapidInfo] = useState<{ configured: boolean; publicKey: string | null }>({
    configured: false,
    publicKey: null,
  });
  const [testModeDeveloperOnly, setTestModeDeveloperOnly] = useState(false);

  const [activeChartAlert, setActiveChartAlert] = useState<ChartAlertRecord | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [refreshSignalNonce, setRefreshSignalNonce] = useState(0);
  const [liveToast, setLiveToast] = useState<{ title: string; body: string; tab: string } | null>(null);

  const loadNotificationsAndAlert = async () => {
    try {
      const [notifRes, alertRes] = await Promise.all([
        apiFetch<{
          notifications: NotificationRecord[];
          unreadCount: number;
          preferences: NotificationPreferencesRecord;
          devices: PushDeviceRecord[];
          vapid: { configured: boolean; publicKey: string | null };
          testModeDeveloperOnly: boolean;
        }>('/api/notifications'),
        apiFetch<{ alert: ChartAlertRecord | null; serverNow: string }>('/api/signals/chart-alerts/active'),
      ]);
      setNotifications(notifRes.notifications);
      setUnreadCount(notifRes.unreadCount);
      setPreferences(notifRes.preferences);
      setDevices(notifRes.devices);
      setVapidInfo(notifRes.vapid);
      setTestModeDeveloperOnly(notifRes.testModeDeveloperOnly);
      setActiveChartAlert(alertRes.alert);
      if (alertRes.serverNow) {
        setServerOffsetMs(new Date(alertRes.serverNow).getTime() - Date.now());
      }
    } catch {
      // fail in isolation
    }
  };

  useEffect(() => {
    loadNotificationsAndAlert();
    const closeStream = openSignalsRealtimeStream((evt) => {
      if (evt.type === 'connected') {
        if (evt.serverNow) {
          setServerOffsetMs(new Date(String(evt.serverNow)).getTime() - Date.now());
        }
        const missed = evt.missedCatchUp as
          | { notifications?: number; signals?: number; alerts?: number }
          | undefined;
        if (missed && ((missed.notifications || 0) > 0 || (missed.signals || 0) > 0 || (missed.alerts || 0) > 0)) {
          setRefreshSignalNonce((n) => n + 1);
          loadNotificationsAndAlert();
        }
        return;
      }
      if (evt.type === 'signal_released' || evt.type === 'signal_updated') {
        setRefreshSignalNonce((n) => n + 1);
        loadNotificationsAndAlert();
      }
      if (evt.type === 'chart_alert_updated') {
        setRefreshSignalNonce((n) => n + 1);
        loadNotificationsAndAlert();
      }
      if (evt.type === 'notification_created') {
        const p = (evt.payload || {}) as { title?: string; body?: string; deepLinkTab?: string };
        if (p.title && p.body) {
          setLiveToast({
            title: p.title,
            body: p.body,
            tab: p.deepLinkTab || 'signals',
          });
          if (preferences.soundEnabled) {
            playNotificationChime();
          }
        }
        loadNotificationsAndAlert();
      }
    });
    return () => closeStream();
  }, [user.id, preferences.soundEnabled]);

  useEffect(() => {
    if (!liveToast) return;
    const t = window.setTimeout(() => setLiveToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [liveToast]);

  const navItems: NavItem[] = (() => {
    if (user.roleSlug === 'member') {
      return [
        { id: 'overview', label: 'Member Overview', shortLabel: 'Home', icon: LayoutDashboard },
        { id: 'signals', label: 'Trade Signals', shortLabel: 'Signals', icon: Activity },
        { id: 'lessons', label: 'Courses & Lessons', shortLabel: 'Lessons', icon: BookOpen },
        { id: 'chat', label: 'Community & Live Classes', shortLabel: 'Chat', icon: MessageSquare },
        { id: 'pricing', label: 'Pricing & Checkout', shortLabel: 'Pricing', icon: CreditCard },
        { id: 'history', label: 'History & Receipts', shortLabel: 'Receipts', icon: Receipt },
        { id: 'security', label: 'Settings & Privacy', shortLabel: 'Settings', icon: ShieldCheck },
      ];
    }

    const items: NavItem[] = [{ id: 'overview', label: 'Console Overview', shortLabel: 'Home', icon: LayoutDashboard }];
    if (isDev || has('signals.release') || has('signals.audit')) {
      items.push({ id: 'signals_cms', label: 'Signals & Alerts', shortLabel: 'Signals', icon: Activity });
    }
    if (
      has('lessons.create') ||
      has('lessons.edit') ||
      has('lessons.publish') ||
      has('lessons.delete') ||
      has('lessons.analytics') ||
      has('lessons.reports')
    ) {
      items.push({ id: 'lessons_cms', label: 'Lessons & Builder', shortLabel: 'Lessons', icon: BookOpen });
    }
    items.push({ id: 'chat_cms', label: 'Chat & Live Classes', shortLabel: 'Chat', icon: MessageSquare });
    if (isDev || has('staff.manage')) {
      items.push({
        id: 'team',
        label: isDev ? 'Permissions & Admins' : 'Staff Management',
        shortLabel: isDev ? 'Permissions' : 'Staff',
        icon: Users,
      });
    }
    if (has('kyc.review')) {
      items.push({ id: 'kyc', label: 'KYC Review Queue', shortLabel: 'KYC', icon: FileCheck2 });
    }
    if (has('location.manage')) {
      items.push({ id: 'location', label: 'Geo & Appeals', shortLabel: 'Geo', icon: MapPin });
    }
    if (has('privacy.deletion') || has('legal.edit')) {
      items.push({ id: 'compliance', label: 'Legal & Deletions', shortLabel: 'Legal', icon: Scale });
    }
    if (has('plans.manage') || has('tiers.manage')) {
      items.push({ id: 'plans', label: 'Plans & Pricing', shortLabel: 'Plans', icon: Layers });
    }
    if (has('payments.read') || has('payments.manage') || has('refunds.manage')) {
      items.push({ id: 'payments', label: 'Payments & Refunds', shortLabel: 'Payments', icon: Wallet });
    }
    if (isDev) {
      items.push({ id: 'revenue', label: 'Revenue & Provider', shortLabel: 'Revenue', icon: BarChart3 });
    }
    if (has('security.read')) {
      items.push({ id: 'security', label: 'Security Logs', shortLabel: 'Security', icon: ShieldAlert });
    }
    if (has('audit.read')) {
      items.push({ id: 'audit', label: 'Audit Logs', shortLabel: 'Audit', icon: FileSearch });
    }
    if (has('errors.read')) {
      items.push({ id: 'errors', label: 'Error Dashboard', shortLabel: 'Errors', icon: Bug });
    }
    items.push({
      id: 'settings',
      label: isDev ? 'Branding & Theme' : 'Theme Settings',
      shortLabel: 'Settings',
      icon: Settings,
    });
    return items;
  })();

  const effectiveTab = navItems.some((n) => n.id === activeTab) ? activeTab : 'overview';

  return (
    <AppShell
      user={user}
      navItems={navItems}
      activeTab={effectiveTab}
      onSelectTab={onSelectTab}
      onLogout={onLogout}
      onOpenLegal={onOpenLegal}
      unreadNotificationsCount={unreadCount}
      onOpenNotifications={() => setNotificationsOpen(true)}
    >
      {/* LIVE IN-APP NOTIFICATION TOAST BANNER */}
      {liveToast && (
        <div className="mb-4 p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--accent-primary)] flex items-start justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              onSelectTab(liveToast.tab);
              setLiveToast(null);
            }}
            className="text-left min-w-0 flex-1"
          >
            <p className="text-sm font-bold text-[var(--accent-text)]">{liveToast.title}</p>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">{liveToast.body}</p>
          </button>
          <button
            type="button"
            onClick={() => setLiveToast(null)}
            aria-label="Dismiss toast"
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* PROMINENT "GET ON THE CHARTS" BANNER */}
      <IsolatedErrorBoundary moduleName="chart-alert-banner">
        <ChartAlertBanner
          alert={activeChartAlert}
          serverOffsetMs={serverOffsetMs}
          onConfirmed={(readyCount) => {
            setActiveChartAlert((prev) => (prev ? { ...prev, confirmedByMe: true, readyCount } : prev));
            setRefreshSignalNonce((n) => n + 1);
          }}
        />
      </IsolatedErrorBoundary>

      {user.roleSlug === 'member' && effectiveTab === 'chat' ? (
        <IsolatedErrorBoundary moduleName="member-chat">
          <CommunityChatPanel currentUser={user} mode="member" onNavigate={onSelectTab} />
        </IsolatedErrorBoundary>
      ) : user.roleSlug === 'member' ? (
        <IsolatedErrorBoundary moduleName={`member-${effectiveTab}`}>
          <MemberDashboard
            user={user}
            activeTab={effectiveTab}
            onUserUpdated={onUserUpdated}
            onOpenLegal={onOpenLegal}
            onNavigate={onSelectTab}
            refreshSignalNonce={refreshSignalNonce}
          />
        </IsolatedErrorBoundary>
      ) : (
        <>
          {effectiveTab === 'overview' && (
            <IsolatedErrorBoundary moduleName="console-overview">
              <OverviewPanel
                currentUser={user}
                onNavigate={onSelectTab}
                onUserUpdated={onImpersonationSwitch}
              />
            </IsolatedErrorBoundary>
          )}
          {effectiveTab === 'signals_cms' && (
            <IsolatedErrorBoundary moduleName="signals-cms">
              <SignalsManagementPanel currentUser={user} refreshNonce={refreshSignalNonce} />
            </IsolatedErrorBoundary>
          )}
          {effectiveTab === 'lessons_cms' && (
            <IsolatedErrorBoundary moduleName="lessons-cms">
              <LessonsManagementPanel currentUser={user} />
            </IsolatedErrorBoundary>
          )}
          {effectiveTab === 'chat_cms' && (
            <IsolatedErrorBoundary moduleName="chat-cms">
              <CommunityChatPanel currentUser={user} mode="staff" onNavigate={onSelectTab} />
            </IsolatedErrorBoundary>
          )}
          {effectiveTab === 'team' && (
            <IsolatedErrorBoundary moduleName="permissions-staff">
              <PermissionsAndStaffPanel currentUser={user} />
            </IsolatedErrorBoundary>
          )}
          {(effectiveTab === 'kyc' || effectiveTab === 'location' || effectiveTab === 'compliance') && (
            <IsolatedErrorBoundary moduleName={`compliance-${effectiveTab}`}>
              <KycAndCompliancePanel currentUser={user} section={effectiveTab} />
            </IsolatedErrorBoundary>
          )}
          {(effectiveTab === 'plans' || effectiveTab === 'payments' || effectiveTab === 'revenue') && (
            <IsolatedErrorBoundary moduleName={`billing-${effectiveTab}`}>
              <BillingManagementPanel currentUser={user} section={effectiveTab} />
            </IsolatedErrorBoundary>
          )}
          {(effectiveTab === 'security' || effectiveTab === 'audit' || effectiveTab === 'errors') && (
            <IsolatedErrorBoundary moduleName={`logs-${effectiveTab}`}>
              <SecurityAndLogsPanel mode={effectiveTab} />
            </IsolatedErrorBoundary>
          )}
          {effectiveTab === 'settings' && (
            <IsolatedErrorBoundary moduleName="branding-theme-settings">
              <BrandingSettingsPanel currentUser={user} />
            </IsolatedErrorBoundary>
          )}
        </>
      )}

      <NotificationCenterDrawer
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        notifications={notifications}
        unreadCount={unreadCount}
        preferences={preferences}
        devices={devices}
        vapidConfigured={vapidInfo.configured}
        vapidPublicKey={vapidInfo.publicKey}
        testModeDeveloperOnly={testModeDeveloperOnly}
        onRefresh={loadNotificationsAndAlert}
        onNavigateTab={onSelectTab}
      />
    </AppShell>
  );
}
