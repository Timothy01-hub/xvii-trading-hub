import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, Shield, Check, Lock, Search } from 'lucide-react';
import { apiFetch, clientValidators } from '../../lib/api';
import type { PermissionItem, RoleSlug, UserProfile } from '../../types/foundation';

interface ManagedUser {
  id: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  roleSlug: RoleSlug;
  roleName: string;
  permissions: string[];
  accountStatus: string;
  createdBy: string | null;
  createdAt: string;
}

interface PromotableMember {
  id: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  createdAt: string;
}

interface PermissionsAndStaffPanelProps {
  currentUser: UserProfile;
}

export function PermissionsAndStaffPanel({ currentUser }: PermissionsAndStaffPanelProps) {
  const isDeveloper = currentUser.roleSlug === 'developer';
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [allPermissions, setAllPermissions] = useState<PermissionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [targetRole, setTargetRole] = useState<'admin' | 'staff'>(isDeveloper ? 'admin' : 'staff');
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [googleEmail, setGoogleEmail] = useState('');
  const [password, setPassword] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editingPerms, setEditingPerms] = useState<string[]>([]);
  const [editReason, setEditReason] = useState('');

  const canManageStaff =
    isDeveloper || (currentUser.roleSlug === 'admin' && currentUser.permissions.includes('staff.manage'));
  const [memberSearch, setMemberSearch] = useState('');
  const [promotableMembers, setPromotableMembers] = useState<PromotableMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [promotingMember, setPromotingMember] = useState<PromotableMember | null>(null);
  const [promotePerms, setPromotePerms] = useState<string[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [metaRes, usersRes] = await Promise.all([
        apiFetch<{ permissions: PermissionItem[] }>('/api/rbac/metadata'),
        apiFetch<{ users: ManagedUser[] }>('/api/rbac/users'),
      ]);
      setAllPermissions(metaRes.permissions);
      setUsers(usersRes.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load roles and permissions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const loadPromotableMembers = useCallback(
    async (searchText: string) => {
      if (!canManageStaff) return;
      setMembersLoading(true);
      setMembersError(null);
      try {
        const qs = searchText.trim() ? `?search=${encodeURIComponent(searchText.trim())}` : '';
        const res = await apiFetch<{ members: PromotableMember[] }>(`/api/rbac/promotable-members${qs}`);
        setPromotableMembers(res.members);
      } catch (err) {
        setMembersError(err instanceof Error ? err.message : 'Unable to load existing members.');
      } finally {
        setMembersLoading(false);
      }
    },
    [canManageStaff]
  );

  useEffect(() => {
    if (!canManageStaff) return;
    const timer = window.setTimeout(() => {
      loadPromotableMembers(memberSearch);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [canManageStaff, memberSearch, loadPromotableMembers]);

  const canDelegate = (permCode: string) => isDeveloper || currentUser.permissions.includes(permCode);

  const toggleCreatePerm = (code: string) => {
    if (!canDelegate(code)) return;
    setSelectedPerms((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const toggleEditPerm = (code: string) => {
    if (!canDelegate(code)) return;
    setEditingPerms((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!fullName.trim() || !clientValidators.isPhoneValid(phoneNumber) || !clientValidators.isEmailValid(googleEmail) || !clientValidators.isPasswordValid(password)) {
      setError('Provide a valid name, Zambian phone number, Google email, and 8+ character password.');
      return;
    }

    setSaving(true);
    try {
      const endpoint = targetRole === 'admin' ? '/api/rbac/admins' : '/api/rbac/staff';
      await apiFetch(endpoint, {
        method: 'POST',
        body: {
          fullName: fullName.trim(),
          phoneNumber: phoneNumber.trim(),
          googleEmail: googleEmail.trim(),
          password,
          permissionCodes: selectedPerms,
        },
      });
      setSuccess(`${targetRole === 'admin' ? 'Admin' : 'Staff'} account created with ${selectedPerms.length} delegated permission(s).`);
      setFullName('');
      setPhoneNumber('');
      setGoogleEmail('');
      setPassword('');
      setSelectedPerms([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSaving(false);
    }
  };

  const togglePromotePerm = (code: string) => {
    if (!canDelegate(code)) return;
    setPromotePerms((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const handleConfirmPromote = async () => {
    if (!promotingMember) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiFetch(`/api/rbac/members/${promotingMember.id}/make-staff`, {
        method: 'POST',
        body: { permissionCodes: promotePerms },
      });
      setSuccess(
        `${promotingMember.fullName} promoted to Staff with ${promotePerms.length} delegated permission(s).`
      );
      setPromotingMember(null);
      setPromotePerms([]);
      await Promise.all([loadPromotableMembers(memberSearch), loadData()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to promote member to Staff.');
    } finally {
      setSaving(false);
    }
  };

  const handleSavePermissions = async (userId: string) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiFetch(`/api/rbac/users/${userId}/permissions`, {
        method: 'PUT',
        body: {
          permissionCodes: editingPerms,
          reason: editReason.trim() || 'Updated via management console',
        },
      });
      setSuccess('Permissions updated and recorded in the audit log.');
      setEditingUserId(null);
      setEditReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update permissions.');
    } finally {
      setSaving(false);
    }
  };

  const filteredUsers = users.filter((u) => {
    if (isDeveloper) return u.roleSlug === 'admin' || u.roleSlug === 'staff';
    return u.roleSlug === 'staff';
  });

  return (
    <div className="space-y-8">
      <div>
        <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
          {isDeveloper ? 'Permissions & Admin Management' : 'Staff Management'}
        </h2>
        <p className="text-sm text-[var(--text-secondary)] mt-1">
          {isDeveloper
            ? 'Create Admin accounts and assign exact per-user permissions. All changes are logged immutably.'
            : 'Create Staff accounts and delegate only permissions granted to your own Admin account.'}
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
          {error}
        </div>
      )}
      {success && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {success}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <UserPlus className="w-4 h-4 text-[var(--accent-text)]" />
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {isDeveloper ? 'Create Admin or Staff' : 'Create Staff Account'}
              </h3>
            </div>
            {isDeveloper && (
              <div className="flex items-center gap-1 p-1 bg-[var(--bg-surface-muted)] rounded-lg">
                <button
                  type="button"
                  onClick={() => setTargetRole('admin')}
                  className={`px-3 py-1 text-xs font-medium rounded-md ${
                    targetRole === 'admin'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  Admin
                </button>
                <button
                  type="button"
                  onClick={() => setTargetRole('staff')}
                  className={`px-3 py-1 text-xs font-medium rounded-md ${
                    targetRole === 'staff'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  Staff
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleCreateAccount} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Phone (+260)</label>
                <input
                  type="text"
                  required
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+260971234567"
                  className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Google Email</label>
                <input
                  type="email"
                  required
                  value={googleEmail}
                  onChange={(e) => setGoogleEmail(e.target.value)}
                  placeholder="team@gmail.com"
                  className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Temporary Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
              />
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-[var(--text-secondary)]">
                Delegated Permissions ({selectedPerms.length} selected)
              </span>
              <div className="max-h-60 overflow-y-auto border border-[var(--border-subtle)] rounded-lg divide-y divide-[var(--border-subtle)]">
                {allPermissions.map((perm) => {
                  const allowed = canDelegate(perm.code);
                  const checked = selectedPerms.includes(perm.code);
                  return (
                    <label
                      key={perm.id}
                      className={`flex items-start gap-3 p-3 text-xs ${
                        allowed ? 'cursor-pointer hover:bg-[var(--bg-surface-muted)]' : 'opacity-45 cursor-not-allowed bg-[var(--bg-surface-muted)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!allowed}
                        checked={checked}
                        onChange={() => toggleCreatePerm(perm.code)}
                        className="mt-0.5 accent-emerald-600"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--text-primary)]">{perm.name}</span>
                          {!allowed && <Lock className="w-3 h-3 text-[var(--text-muted)] shrink-0" />}
                        </div>
                        <p className="text-[var(--text-muted)] mt-0.5">{perm.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full h-11 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors"
            >
              {saving ? 'Creating...' : `Create ${targetRole === 'admin' ? 'Admin' : 'Staff'} Account`}
            </button>
          </form>
        </section>

        <section className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Shield className="w-4 h-4 text-[var(--text-secondary)]" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {isDeveloper ? 'Active Admin & Staff Accounts' : 'Your Delegated Staff Accounts'}
            </h3>
          </div>

          {loading ? (
            <div className="space-y-3">
              <div className="h-14 rounded-lg bg-[var(--bg-surface-muted)] animate-pulse" />
              <div className="h-14 rounded-lg bg-[var(--bg-surface-muted)] animate-pulse" />
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-[var(--border-strong)] rounded-lg text-sm text-[var(--text-muted)]">
              No {isDeveloper ? 'Admin or Staff' : 'Staff'} accounts created yet. Use the form on the left to add your first operator.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {filteredUsers.map((u) => {
                const isEditing = editingUserId === u.id;
                return (
                  <div key={u.id} className="py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.fullName}</p>
                        <p className="text-xs text-[var(--text-muted)] font-mono truncate">
                          {u.roleName} · {u.phoneNumber} · {u.googleEmail}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (isEditing) {
                            setEditingUserId(null);
                          } else {
                            setEditingUserId(u.id);
                            setEditingPerms(u.permissions);
                          }
                        }}
                        className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] whitespace-nowrap shrink-0 min-h-[36px]"
                      >
                        {isEditing ? 'Cancel' : 'Edit Permissions'}
                      </button>
                    </div>

                    {!isEditing ? (
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        <span className="font-medium text-[var(--text-primary)]">Permissions:</span>{' '}
                        {u.permissions.length > 0 ? u.permissions.join(' · ') : 'None assigned'}
                      </p>
                    ) : (
                      <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {allPermissions.map((perm) => {
                            const allowed = canDelegate(perm.code);
                            const checked = editingPerms.includes(perm.code);
                            return (
                              <label
                                key={perm.id}
                                className={`flex items-center gap-2 text-xs p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
                                  allowed ? 'cursor-pointer' : 'opacity-45 cursor-not-allowed'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!allowed}
                                  checked={checked}
                                  onChange={() => toggleEditPerm(perm.code)}
                                  className="accent-emerald-600"
                                />
                                <span className="truncate font-medium text-[var(--text-primary)]">{perm.name}</span>
                              </label>
                            );
                          })}
                        </div>
                        <input
                          type="text"
                          value={editReason}
                          onChange={(e) => setEditReason(e.target.value)}
                          placeholder="Reason for audit log (optional)"
                          className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                        />
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSavePermissions(u.id)}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)]"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Save & Log Change
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {canManageStaff && (
        <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <UserPlus className="w-4 h-4 text-[var(--accent-text)]" />
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Add an existing member to Staff</h3>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-3" />
              <input
                type="search"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search name, phone, or email..."
                aria-label="Search existing members"
                className="w-full h-10 pl-9 pr-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
              />
            </div>
          </div>

          {membersError && (
            <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
              {membersError}
            </div>
          )}

          {promotingMember && (
            <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--accent-border)] space-y-3">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Promote {promotingMember.fullName} to Staff?
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-1">
                  {promotingMember.fullName} will become Staff with no permissions unless you tick some below.
                </p>
              </div>
              <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(isDeveloper ? allPermissions : allPermissions.filter((p) => canDelegate(p.code))).map((perm) => {
                  const checked = promotePerms.includes(perm.code);
                  return (
                    <label
                      key={perm.id}
                      className="flex items-start gap-2 text-xs p-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] cursor-pointer hover:opacity-95"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePromotePerm(perm.code)}
                        className="mt-0.5 accent-emerald-600"
                      />
                      <div className="min-w-0">
                        <span className="block font-medium text-[var(--text-primary)]">{perm.name}</span>
                        <span className="block text-[var(--text-muted)] mt-0.5">{perm.description}</span>
                      </div>
                    </label>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleConfirmPromote}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" />
                  {saving ? 'Promoting...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setPromotingMember(null);
                    setPromotePerms([]);
                  }}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {membersLoading ? (
            <div className="space-y-3">
              <div className="h-14 rounded-lg bg-[var(--bg-surface-muted)] animate-pulse" />
              <div className="h-14 rounded-lg bg-[var(--bg-surface-muted)] animate-pulse" />
            </div>
          ) : promotableMembers.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-[var(--border-strong)] rounded-lg text-sm text-[var(--text-muted)]">
              {memberSearch.trim()
                ? 'No active members match your search.'
                : 'No active members available to promote.'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {promotableMembers.map((m) => (
                <div key={m.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{m.fullName}</p>
                    <p className="text-xs text-[var(--text-muted)] font-mono truncate">
                      {m.phoneNumber} · {m.googleEmail}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setError(null);
                      setSuccess(null);
                      setPromotingMember(m);
                      setPromotePerms([]);
                    }}
                    className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] whitespace-nowrap shrink-0 min-h-[36px] disabled:opacity-60"
                  >
                    Make Staff
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
