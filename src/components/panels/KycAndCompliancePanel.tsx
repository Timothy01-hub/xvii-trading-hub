import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, XCircle, Eye, Globe, Trash2, FileText } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AllowedCountry,
  DeletionRequestRecord,
  KycSubmissionRecord,
  LegalDocument,
  LocationAppealRecord,
  UserProfile,
} from '../../types/foundation';

interface KycAndCompliancePanelProps {
  currentUser: UserProfile;
  section: 'kyc' | 'location' | 'compliance';
}

export function KycAndCompliancePanel({ currentUser, section }: KycAndCompliancePanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const canKyc = isDev || currentUser.permissions.includes('kyc.review');
  const canGeo = isDev || currentUser.permissions.includes('location.manage');
  const canDeletion = isDev || currentUser.permissions.includes('privacy.deletion');
  const canLegal = isDev || currentUser.permissions.includes('legal.edit');

  const [submissions, setSubmissions] = useState<KycSubmissionRecord[]>([]);
  const [signedUrls, setSignedUrls] = useState<{
    id: string;
    nrcFrontUrl: string;
    nrcBackUrl: string;
    selfieUrl: string;
  } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  const [appeals, setAppeals] = useState<LocationAppealRecord[]>([]);
  const [countries, setCountries] = useState<AllowedCountry[]>([]);
  const [newCountryCode, setNewCountryCode] = useState('');
  const [newCountryName, setNewCountryName] = useState('');
  const [newMinLat, setNewMinLat] = useState('');
  const [newMaxLat, setNewMaxLat] = useState('');
  const [newMinLng, setNewMinLng] = useState('');
  const [newMaxLng, setNewMaxLng] = useState('');

  const [deletions, setDeletions] = useState<DeletionRequestRecord[]>([]);
  const [legalDocs, setLegalDocs] = useState<LegalDocument[]>([]);
  const [editingDoc, setEditingDoc] = useState<LegalDocument | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      if (section === 'kyc' && canKyc) {
        const res = await apiFetch<{ submissions: KycSubmissionRecord[] }>('/api/kyc/submissions');
        setSubmissions(res.submissions);
      }
      if (section === 'location' && canGeo) {
        const [appRes, cRes] = await Promise.all([
          apiFetch<{ appeals: LocationAppealRecord[] }>('/api/location/appeals'),
          apiFetch<{ countries: AllowedCountry[] }>('/api/location/countries'),
        ]);
        setAppeals(appRes.appeals);
        setCountries(cRes.countries);
      }
      if (section === 'compliance') {
        if (canDeletion) {
          const delRes = await apiFetch<{ requests: DeletionRequestRecord[] }>('/api/privacy/deletion-requests');
          setDeletions(delRes.requests);
        }
        const legRes = await apiFetch<{ documents: LegalDocument[] }>('/api/legal');
        setLegalDocs(legRes.documents);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load compliance records.');
    }
  }, [section, canKyc, canGeo, canDeletion]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const inspectKycDocuments = async (id: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ nrcFrontUrl: string; nrcBackUrl: string; selfieUrl: string }>(
        `/api/kyc/submissions/${id}/signed-urls`
      );
      setSignedUrls({ id, ...res });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate short-lived signed URLs.');
    }
  };

  const reviewKyc = async (id: string, status: 'approved' | 'rejected') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/kyc/submissions/${id}/review`, {
        method: 'POST',
        body: { status, rejectionReason: status === 'rejected' ? rejectReason : undefined },
      });
      setMessage(`KYC submission marked as ${status}.`);
      setRejectingId(null);
      setRejectReason('');
      setSignedUrls(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save KYC review.');
    }
  };

  const reviewAppeal = async (id: string, status: 'approved' | 'rejected') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/location/appeals/${id}/review`, {
        method: 'POST',
        body: { status, adminNotes: `Reviewed by ${currentUser.fullName}` },
      });
      setMessage(`Appeal ticket ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review appeal.');
    }
  };

  const toggleCountry = async (country: AllowedCountry) => {
    setError(null);
    try {
      await apiFetch(`/api/location/countries/${country.countryCode}`, {
        method: 'PUT',
        body: { ...country, isEnabled: !country.isEnabled },
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update country.');
    }
  };

  const addCountry = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch(`/api/location/countries/${newCountryCode.trim().toUpperCase()}`, {
        method: 'PUT',
        body: {
          countryName: newCountryName.trim(),
          minLat: Number(newMinLat),
          maxLat: Number(newMaxLat),
          minLng: Number(newMinLng),
          maxLng: Number(newMaxLng),
          isEnabled: true,
        },
      });
      setNewCountryCode('');
      setNewCountryName('');
      setNewMinLat('');
      setNewMaxLat('');
      setNewMinLng('');
      setNewMaxLng('');
      setMessage('Allowed country boundary saved without rebuild.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid country parameters.');
    }
  };

  const handleDeletion = async (id: string, status: 'completed' | 'rejected') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/privacy/deletion-requests/${id}/handle`, {
        method: 'POST',
        body: { status, adminNotes: `Processed by ${currentUser.fullName}` },
      });
      setMessage(`Deletion request marked ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process deletion request.');
    }
  };

  const saveLegalDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/legal/${editingDoc.docType}`, {
        method: 'PUT',
        body: {
          version: editingDoc.version,
          title: editingDoc.title,
          riskWarning: editingDoc.riskWarning,
          content: editingDoc.content,
          isDraftForLegalReview: editingDoc.isDraftForLegalReview,
        },
      });
      setMessage(`${editingDoc.title} updated (v${editingDoc.version}).`);
      setEditingDoc(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update document.');
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {message}
        </div>
      )}

      {section === 'kyc' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">KYC Verification Queue</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Documents remain inside private storage and are viewed strictly via 120-second signed links.
            </p>
          </div>

          {!canKyc ? (
            <div className="p-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-sm text-[var(--text-secondary)]">
              Your role does not currently hold the <span className="font-mono">kyc.review</span> permission.
            </div>
          ) : submissions.length === 0 ? (
            <div className="p-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-center text-sm text-[var(--text-muted)]">
              No member KYC submissions have been received yet.
            </div>
          ) : (
            <div className="space-y-4">
              {submissions.map((sub) => (
                <div key={sub.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-[var(--text-primary)]">{sub.fullName}</h3>
                      <p className="text-xs text-[var(--text-muted)] font-mono mt-0.5">
                        NRC {sub.nrcNumber} · {sub.phoneNumber} · {sub.googleEmail} · Status: {sub.status.toUpperCase()}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => inspectKycDocuments(sub.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[38px]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View Signed Docs
                      </button>
                      {sub.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => reviewKyc(sub.id, 'approved')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] min-h-[38px]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve
                        </button>
                      )}
                      {sub.status !== 'rejected' && (
                        <button
                          type="button"
                          onClick={() => setRejectingId(rejectingId === sub.id ? null : sub.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--danger-border)] text-[var(--danger-text)] text-xs font-medium hover:bg-[var(--danger-bg)] min-h-[38px]"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      )}
                    </div>
                  </div>

                  {sub.rejectionReason && (
                    <p className="text-xs text-[var(--danger-text)]">Rejection reason: {sub.rejectionReason}</p>
                  )}

                  {rejectingId === sub.id && (
                    <div className="p-3.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="State rejection reason (e.g. Blurry NRC back photo)"
                        className="flex-1 h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => reviewKyc(sub.id, 'rejected')}
                        className="px-4 h-10 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 whitespace-nowrap"
                      >
                        Confirm Rejection
                      </button>
                    </div>
                  )}

                  {signedUrls?.id === sub.id && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-[var(--border-subtle)]">
                      <div>
                        <p className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">NRC Front (120s link)</p>
                        <img
                          src={signedUrls.nrcFrontUrl}
                          alt="NRC Front"
                          referrerPolicy="no-referrer"
                          className="w-full h-44 object-cover rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]"
                        />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">NRC Back (120s link)</p>
                        <img
                          src={signedUrls.nrcBackUrl}
                          alt="NRC Back"
                          referrerPolicy="no-referrer"
                          className="w-full h-44 object-cover rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]"
                        />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">Live Selfie (120s link)</p>
                        <img
                          src={signedUrls.selfieUrl}
                          alt="Live Selfie"
                          referrerPolicy="no-referrer"
                          className="w-full h-44 object-cover rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === 'location' && (
        <div className="space-y-8">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Allowed Countries & Location Appeals</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Manage active country geofences without rebuilding the app, and review blocked-user appeals.
            </p>
          </div>

          {!canGeo ? (
            <div className="p-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-sm text-[var(--text-secondary)]">
              Requires <span className="font-mono">location.manage</span> permission.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-[var(--accent-text)]" />
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Allowed Countries</h3>
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {countries.map((c) => (
                    <div key={c.countryCode} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-[var(--text-primary)]">
                          {c.countryName} ({c.countryCode})
                        </p>
                        <p className="text-xs font-mono text-[var(--text-muted)]">
                          Lat {c.minLat}..{c.maxLat} · Lng {c.minLng}..{c.maxLng}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCountry(c)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                          c.isEnabled
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                        }`}
                      >
                        {c.isEnabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  ))}
                </div>

                <form onSubmit={addCountry} className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
                  <p className="text-xs font-semibold text-[var(--text-secondary)]">Add or Update Country Geofence</p>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      maxLength={2}
                      required
                      placeholder="Code (e.g. BW)"
                      value={newCountryCode}
                      onChange={(e) => setNewCountryCode(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono uppercase"
                    />
                    <input
                      type="text"
                      required
                      placeholder="Name (e.g. Botswana)"
                      value={newCountryName}
                      onChange={(e) => setNewCountryName(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                    <input
                      type="number"
                      step="any"
                      required
                      placeholder="Min Lat"
                      value={newMinLat}
                      onChange={(e) => setNewMinLat(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                    />
                    <input
                      type="number"
                      step="any"
                      required
                      placeholder="Max Lat"
                      value={newMaxLat}
                      onChange={(e) => setNewMaxLat(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                    />
                    <input
                      type="number"
                      step="any"
                      required
                      placeholder="Min Lng"
                      value={newMinLng}
                      onChange={(e) => setNewMinLng(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                    />
                    <input
                      type="number"
                      step="any"
                      required
                      placeholder="Max Lng"
                      value={newMaxLng}
                      onChange={(e) => setNewMaxLng(e.target.value)}
                      className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full h-10 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)]"
                  >
                    Save Country Setting
                  </button>
                </form>
              </section>

              <section className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Location & VPN Block Appeals</h3>
                {appeals.length === 0 ? (
                  <p className="text-sm text-[var(--text-muted)] py-6 text-center">No location appeals submitted yet.</p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {appeals.map((a) => (
                      <div key={a.id} className="py-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[var(--text-primary)]">{a.contactEmail}</span>
                          <span className="text-xs font-mono text-[var(--text-muted)]">Status: {a.status.toUpperCase()}</span>
                        </div>
                        <p className="text-sm text-[var(--text-secondary)]">{a.message}</p>
                        <p className="text-xs font-mono text-[var(--text-muted)]">
                          IP: {a.ipAddress || 'unknown'} · Country: {a.ipCountry || 'unknown'} · Trigger: {a.reason || 'n/a'}
                        </p>
                        {a.status === 'open' && (
                          <div className="flex gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => reviewAppeal(a.id, 'approved')}
                              className="px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)]"
                            >
                              Approve & Unlock Session
                            </button>
                            <button
                              type="button"
                              onClick={() => reviewAppeal(a.id, 'rejected')}
                              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {section === 'compliance' && (
        <div className="space-y-8">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Legal Drafts & Data Deletion Workflow</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Manage versioned Terms and Privacy Policy drafts (marked for legal review) and process member deletion requests.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-[var(--text-secondary)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Data Deletion Requests</h3>
              </div>
              {!canDeletion ? (
                <p className="text-sm text-[var(--text-muted)]">Requires <span className="font-mono">privacy.deletion</span> permission.</p>
              ) : deletions.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)] py-4">No member deletion requests pending.</p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {deletions.map((d) => (
                    <div key={d.id} className="py-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[var(--text-primary)]">{d.fullName}</span>
                        <span className="text-xs font-mono text-[var(--text-muted)]">{d.status.toUpperCase()}</span>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] font-mono">
                        {d.phoneNumber} · {d.googleEmail}
                      </p>
                      <p className="text-sm text-[var(--text-secondary)]">{d.reason}</p>
                      {d.status === 'pending' && (
                        <div className="flex gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleDeletion(d.id, 'completed')}
                            className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700"
                          >
                            Purge KYC & Anonymize
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletion(d.id, 'rejected')}
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)]"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[var(--text-secondary)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Editable Legal Documents</h3>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {legalDocs.map((doc) => (
                  <div key={doc.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-[var(--text-primary)]">{doc.title}</p>
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        v{doc.version} · {doc.isDraftForLegalReview ? 'Draft for Legal Review' : 'Published'}
                      </p>
                    </div>
                    {canLegal && (
                      <button
                        type="button"
                        onClick={() => setEditingDoc(doc)}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
                      >
                        Edit Version
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {editingDoc && (
                <form onSubmit={saveLegalDoc} className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Version</label>
                      <input
                        type="text"
                        required
                        value={editingDoc.version}
                        onChange={(e) => setEditingDoc({ ...editingDoc, version: e.target.value })}
                        className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Title</label>
                      <input
                        type="text"
                        required
                        value={editingDoc.title}
                        onChange={(e) => setEditingDoc({ ...editingDoc, title: e.target.value })}
                        className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Forex Risk Warning</label>
                    <textarea
                      rows={2}
                      required
                      value={editingDoc.riskWarning}
                      onChange={(e) => setEditingDoc({ ...editingDoc, riskWarning: e.target.value })}
                      className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Document Body</label>
                    <textarea
                      rows={5}
                      required
                      value={editingDoc.content}
                      onChange={(e) => setEditingDoc({ ...editingDoc, content: e.target.value })}
                      className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={editingDoc.isDraftForLegalReview}
                      onChange={(e) => setEditingDoc({ ...editingDoc, isDraftForLegalReview: e.target.checked })}
                      className="accent-emerald-600"
                    />
                    Keep marked as Draft for Legal Review
                  </label>
                  <div className="flex gap-2">
                    <button type="submit" className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium">
                      Save New Version
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingDoc(null)}
                      className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
