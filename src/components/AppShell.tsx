import React, { useState } from 'react';
import { Bell, LogOut, MoreHorizontal, X } from 'lucide-react';
import { useBranding } from '../lib/branding';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import { PWAInstallButton } from './PWAInstallButton';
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
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[var(--border-subtle)] space-y-3">
          <div className="px-2">
            <p className="text-sm font-medium text-[var(--text-primary)] truncate">{user.fullName}</p>
            <p className="text-xs text-[var(--text-muted)] truncate">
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
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[var(--border-subtle)] text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] transition-colors min-h-[40px]"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT COLUMN */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* DESKTOP TOP HEADER (Developer / Admin / Staff / Member) */}
        <header className="hidden md:flex h-16 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-8 items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-sm text-[var(--text-muted)] min-w-0">
            <span className="font-semibold text-[var(--text-primary)] truncate">{branding.appName}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{user.roleName}</span>
            <span aria-hidden="true">/</span>
            <span className="truncate text-[var(--text-secondary)]">{activeItem?.label}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                aria-label="Open notifications"
                className="relative min-h-[40px] min-w-[40px] px-2.5 flex items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] transition-colors"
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
              className="px-3.5 py-2 rounded-lg text-xs font-medium text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
            >
              End Session
            </button>
          </div>
        </header>

        {/* MOBILE COMPACT TOP HEADER (52px) */}
        <header className="md:hidden sticky top-0 z-30 h-[52px] bg-[var(--bg-surface)]/95 backdrop-blur-md border-b border-[var(--border-subtle)] px-3 flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <BrandMark compact />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                aria-label="Open notifications"
                className="relative min-h-[40px] min-w-[40px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg"
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationsCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-[10px] font-mono font-bold flex items-center justify-center">
                    {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}
            <ThemeToggle variant="compact" />
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* SCROLLABLE VIEWPORT */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-4 max-w-7xl w-full mx-auto">
          {children}
        </main>

        {/* FOOTER */}
        <footer className="px-4 sm:px-8 py-5 pb-20 md:pb-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-muted)]">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-secondary)]">
              {branding.appName} · {user.roleName} Portal
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => onOpenLegal('terms')} className="hover:text-[var(--text-primary)] hover:underline">
                Terms & Risk Warning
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
                className={`flex flex-col items-center justify-center min-h-[44px] px-1 transition-colors ${
                  isActive ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium mt-0.5 truncate max-w-full">{item.shortLabel}</span>
              </button>
            );
          })}

          {overflowMobileTabs.length > 0 && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className={`flex flex-col items-center justify-center min-h-[44px] px-1 transition-colors ${
                overflowMobileTabs.some((t) => t.id === activeTab) ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
              <span className="text-[10px] font-medium mt-0.5">More</span>
            </button>
          )}
        </nav>

        {/* MOBILE OVERFLOW BOTTOM SHEET */}
        {mobileMenuOpen && overflowMobileTabs.length > 0 && (
          <div className="md:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end">
            <div className="w-full bg-[var(--bg-surface)] rounded-t-3xl border-t border-[var(--border-subtle)] p-4 space-y-3">
              <div className="w-10 h-1.5 bg-[var(--border-strong)] rounded-full mx-auto" />
              <div className="flex items-center justify-between px-2">
                <span className="text-sm font-semibold text-[var(--text-primary)]">Workspace Sections</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close menu"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[var(--text-muted)]"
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
                    Terms & Risk Warning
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
    </div>
  );
}
