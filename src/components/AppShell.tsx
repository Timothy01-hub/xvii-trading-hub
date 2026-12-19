import React, { useState } from 'react';
import { Bell, BookMarked, Calculator, LogOut, MoreHorizontal, X } from 'lucide-react';
import { useBranding } from '../lib/branding';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import { PWAInstallButton } from './PWAInstallButton';
import { MarketSessionClock } from './MarketSessionClock';
import { RiskCalculatorDrawer } from './RiskCalculatorDrawer';
import { TradeJournalDrawer } from './TradeJournalDrawer';
import type { UserProfile } from '../types/foundation';

export interface NavItem {
  id: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface AppShellProps {
  user: UserProfile;
  navItems: NavItem[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  onLogout: () => void;
  onOpenLegal: (type: 'terms' | 'privacy' | 'refund') => void;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  children: React.ReactNode;
}

export function AppShell({
  user,
  navItems,
  activeTab,
  onSelectTab,
  onLogout,
  onOpenLegal,
  unreadNotificationsCount = 0,
  onOpenNotifications,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [riskCalcOpen, setRiskCalcOpen] = useState(false);
  const [journalOpen, setJournalOpen] = useState(false);
  const { branding } = useBranding();

  const activeItem = navItems.find((n) => n.id === activeTab) || navItems[0];
  const primaryMobileTabs = navItems.length > 4 ? navItems.slice(0, 3) : navItems;
  const overflowMobileTabs = navItems.length > 4 ? navItems.slice(3) : [];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col md:flex-row">
      {/* DESKTOP SIDEBAR */}
      <aside className="hidden md:flex md:w-68 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] flex-col shrink-0 sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-[var(--border-subtle)]">
          <BrandMark compact />
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-1" aria-label="Workspace navigation">
          <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">
            Workspace
          </p>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`xvii-tactile relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left whitespace-nowrap ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                    : 'text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[var(--gold-primary)]"
                  />
                )}
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          {/* Institutional Desk Tools */}
          <div className="pt-4 mt-4 border-t border-[var(--border-subtle)] space-y-1">
            <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--gold-text)]">
              Trading Desk Tools
            </p>
            <button
              type="button"
              onClick={() => setRiskCalcOpen(true)}
              className="xvii-tactile w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--gold-soft)] hover:text-[var(--gold-text)] border border-transparent hover:border-[var(--gold-border)]"
            >
              <span className="flex items-center gap-3 min-w-0">
                <Calculator className="w-4 h-4 shrink-0 text-[var(--gold-text)]" />
                <span className="truncate">Risk &amp; Lot Calc</span>
              </span>
              <span className="text-[10px] font-mono uppercase text-[var(--text-muted)]">R:R</span>
            </button>
            <button
              type="button"
              onClick={() => setJournalOpen(true)}
              className="xvii-tactile w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] border border-transparent hover:border-[var(--accent-border)]"
            >
              <span className="flex items-center gap-3 min-w-0">
                <BookMarked className="w-4 h-4 shrink-0 text-[var(--accent-text)]" />
                <span className="truncate">Trade Journal</span>
              </span>
              <span className="text-[10px] font-mono uppercase text-[var(--text-muted)]">Edge</span>
            </button>
          </div>
        </nav>

        <div className="p-4 border-t border-[var(--border-subtle)] space-y-3">
          <div className="px-2">
            <p className="text-sm font-medium text-[var(--text-primary)] truncate">{user.fullName}</p>
            <p className="text-xs text-[var(--text-muted)] truncate font-mono">
              {user.roleName} · {user.phoneNumber}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 px-2 text-xs text-[var(--text-muted)]">
            <button
              type="button"
              onClick={() => onOpenLegal('terms')}
              className="hover:text-[var(--text-primary)] underline-offset-2 hover:underline"
            >
              Terms
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onOpenLegal('privacy')}
              className="hover:text-[var(--text-primary)] underline-offset-2 hover:underline"
            >
              Privacy
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onOpenLegal('refund')}
              className="hover:text-[var(--text-primary)] underline-offset-2 hover:underline"
            >
              Refunds
            </button>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="xvii-tactile w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[var(--border-subtle)] text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] min-h-[40px]"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT COLUMN */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* DESKTOP TOP HEADER */}
        <header className="hidden md:flex h-16 bg-[var(--bg-surface)]/95 backdrop-blur-md border-b border-[var(--border-subtle)] px-6 lg:px-8 items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-sm text-[var(--text-muted)] min-w-0">
            <span className="font-editorial text-lg font-semibold text-[var(--text-primary)] truncate">
              {activeItem?.label || branding.appName}
            </span>
            <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
            <span className="text-xs uppercase tracking-[0.12em] text-[var(--gold-text)] font-medium whitespace-nowrap">
              {user.roleName}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <MarketSessionClock />

            <button
              type="button"
              onClick={() => setRiskCalcOpen(true)}
              title="Risk & Position Size Calculator"
              className="xvii-tactile min-h-[36px] px-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/60 hover:border-[var(--gold-border)] hover:text-[var(--gold-text)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5"
            >
              <Calculator className="w-3.5 h-3.5 text-[var(--gold-text)]" />
              <span className="hidden xl:inline">Risk Calc</span>
            </button>

            <button
              type="button"
              onClick={() => setJournalOpen(true)}
              title="Personal Trade Journal & Edge Tracker"
              className="xvii-tactile min-h-[36px] px-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/60 hover:border-[var(--accent-border)] hover:text-[var(--accent-text)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5"
            >
              <BookMarked className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span className="hidden xl:inline">Journal</span>
            </button>

            <PWAInstallButton />

            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                aria-label="Open notifications"
                className="xvii-tactile relative min-h-[36px] min-w-[36px] px-2.5 flex items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]"
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationsCount > 0 && (
                  <span className="ml-1.5 text-xs font-mono font-bold text-[var(--accent-text)] tabular-nums">
                    {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}
            <ThemeToggle variant="compact" />
            <button
              type="button"
              onClick={onLogout}
              className="xvii-tactile hidden lg:inline-flex px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              End Session
            </button>
          </div>
        </header>

        {/* MOBILE COMPACT TOP HEADER (54px) */}
        <header className="md:hidden sticky top-0 z-30 h-[54px] bg-[var(--bg-surface)]/95 backdrop-blur-md border-b border-[var(--border-subtle)] px-3 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <BrandMark compact />
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <MarketSessionClock compact />
            <button
              type="button"
              onClick={() => setRiskCalcOpen(true)}
              aria-label="Open Risk Calculator"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--gold-text)] hover:bg-[var(--bg-surface-muted)] rounded-lg"
            >
              <Calculator className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setJournalOpen(true)}
              aria-label="Open Trade Journal"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--accent-text)] hover:bg-[var(--bg-surface-muted)] rounded-lg"
            >
              <BookMarked className="w-4 h-4" />
            </button>
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                aria-label="Open notifications"
                className="relative min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg"
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationsCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-[10px] font-mono font-bold flex items-center justify-center">
                    {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* SCROLLABLE VIEWPORT WITH SMOOTH VIEW TRANSITION */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-4 max-w-7xl w-full mx-auto">
          <div key={activeTab} className="xvii-animate-view">
            {children}
          </div>
        </main>

        {/* FOOTER */}
        <footer className="px-4 sm:px-8 py-5 pb-20 md:pb-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-muted)]">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-secondary)]">
              <span className="font-editorial text-sm font-semibold text-[var(--text-primary)]">{branding.appName}</span> · {user.roleName} Desk
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => onOpenLegal('terms')} className="hover:text-[var(--text-primary)] hover:underline">
                Terms &amp; Risk Warning
              </button>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => onOpenLegal('privacy')} className="hover:text-[var(--text-primary)] hover:underline">
                Privacy Policy
              </button>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => onOpenLegal('refund')} className="hover:text-[var(--text-primary)] hover:underline">
                Refund Policy
              </button>
            </div>
          </div>
        </footer>

        {/* MOBILE THUMB-ZONE BOTTOM NAVIGATION BAR (60px) */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-[60px] bg-[var(--bg-surface)]/95 backdrop-blur-md border-t border-[var(--border-subtle)] grid"
          style={{ gridTemplateColumns: `repeat(${primaryMobileTabs.length + (overflowMobileTabs.length ? 1 : 0)}, minmax(0, 1fr))` }}
        >
          {primaryMobileTabs.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {isActive && (
                  <span aria-hidden="true" className="absolute top-0 left-4 right-4 h-0.5 bg-[var(--gold-primary)] rounded-b" />
                )}
                <Icon className="w-5 h-5" />
                <span className="truncate max-w-full px-1">{item.shortLabel}</span>
              </button>
            );
          })}

          {overflowMobileTabs.length > 0 && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                mobileMenuOpen || overflowMobileTabs.some((t) => t.id === activeTab)
                  ? 'text-[var(--accent-text)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
              <span>More</span>
            </button>
          )}
        </nav>

        {/* MOBILE OVERFLOW DRAWER */}
        {mobileMenuOpen && (
          <div className="md:hidden fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex flex-col justify-end" onClick={() => setMobileMenuOpen(false)}>
            <div
              className="xvii-animate-view bg-[var(--bg-surface)] rounded-t-2xl border-t border-[var(--border-subtle)] p-4 pb-6 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-2 pb-2 border-b border-[var(--border-subtle)]">
                <div>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">{user.fullName}</p>
                  <p className="text-xs text-[var(--text-muted)] font-mono">
                    {user.roleName} · {user.phoneNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close menu"
                  className="p-2 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="space-y-1 max-h-[55vh] overflow-y-auto">
                {overflowMobileTabs.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.id === activeTab;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium min-h-[48px] ${
                        isActive
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                      }`}
                    >
                      <Icon className="w-5 h-5" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2 px-2">
                <ThemeToggle variant="full" />
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)] pt-1 gap-2">
                  <button type="button" onClick={() => onOpenLegal('terms')} className="py-2 underline">
                    Terms &amp; Risk Warning
                  </button>
                  <button type="button" onClick={() => onOpenLegal('privacy')} className="py-2 underline">
                    Privacy
                  </button>
                  <button type="button" onClick={() => onOpenLegal('refund')} className="py-2 underline">
                    Refunds
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* INSTITUTIONAL TRADING DESK DRAWERS */}
      <RiskCalculatorDrawer open={riskCalcOpen} onClose={() => setRiskCalcOpen(false)} />
      <TradeJournalDrawer open={journalOpen} userId={user.id} onClose={() => setJournalOpen(false)} />
    </div>
  );
}
