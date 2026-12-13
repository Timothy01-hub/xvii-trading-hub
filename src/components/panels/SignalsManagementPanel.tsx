import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BellRing,
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Eye,
  Megaphone,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  Webhook,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  ChartAlertRecord,
  NotificationChannelRecord,
  SignalDirection,
  SignalOrderType,
  SignalPairRecord,
  SignalRecord,
  SignalsSettingsRecord,
  SignalTemplateRecord,
  SignalUpdateType,
  SignalWebhookRecord,
  UserProfile,
} from '../../types/foundation';

interface SignalsManagementPanelProps {
  currentUser: UserProfile;
  refreshNonce?: number;
}

interface AdminOverviewResponse {
  serverNow: string;
  testModeDeveloperOnly: boolean;
  cancelWindowSeconds: number;
  audienceStats: {
    userIds: string[];
    testModeActive: boolean;
    breakdown: Record<string, number>;
  };
  pairs: SignalPairRecord[];
  templates: SignalTemplateRecord[];
  signals: SignalRecord[];
  chartAlerts: ChartAlertRecord[];
}

interface DevMonitorResponse {
  settings: SignalsSettingsRecord;
  vapid: {
    configured: boolean;
    publicKeyPreview: string | null;
    hasPrivateKey: boolean;
    subject: string;
  };
  activePushSubscriptions: number;
  deliverySummary: Record<string, number>;
  deliveries: Array<{
    id: string;
    channel: string;
    status: string;
    attempts: number;
    maxAttempts: number;
    providerStatusCode: number | null;
    errorMessage: string | null;
    category: string;
    title: string;
    userName: string;
    sentAt: string | null;
    openedAt: string | null;
    createdAt: string;
  }>;
  channels: NotificationChannelRecord[];
  webhooks: SignalWebhookRecord[];
  auditLogs: Array<{
    id: string;
    actorName: string;
    action: string;
    previousState: string | null;
    newState: string | null;
    reason: string | null;
    ipAddress: string | null;
    createdAt: string;
  }>;
}

const DEFAULT_BANDS: Record<string, string> = {
  '100': '0.01',
  '500': '0.05',
  '1000': '0.10',
  '5000': '0.50',
};

function toLusakaInputDefault(addMinutes = 15): string {
  const d = new Date(Date.now() + addMinutes * 60_000);
  const offsetMin = -d.getTimezoneOffset();
  const local = new Date(d.getTime() + offsetMin * 60_000);
  return local.toISOString().slice(0, 16);
}

export function SignalsManagementPanel({ currentUser, refreshNonce }: SignalsManagementPanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const hasRelease = isDev || currentUser.permissions.includes('signals.release');
  const hasAudit = isDev || currentUser.permissions.includes('signals.audit');

  const [subTab, setSubTab] = useState<'release' | 'active' | 'alerts' | 'developer'>(
    hasRelease ? 'release' : 'developer'
  );
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [devMonitor, setDevMonitor] = useState<DevMonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Signal Composer state
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [pair, setPair] = useState('EUR/USD');
  const [direction, setDirection] = useState<SignalDirection>('BUY');
  const [orderType, setOrderType] = useState<SignalOrderType>('market');
  const [entryPrice, setEntryPrice] = useState('');
  const [entryZone, setEntryZone] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [tp1, setTp1] = useState('');
  const [tp2, setTp2] = useState('');
  const [tp3, setTp3] = useState('');
  const [riskPercent, setRiskPercent] = useState('1');
  const [timeframe, setTimeframe] = useState('H1');
  const [expiryAt, setExpiryAt] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [analysisNotes, setAnalysisNotes] = useState('');
  const [chartImageUrl, setChartImageUrl] = useState('');
  const [targetPlans, setTargetPlans] = useState<string[]>(['free_trial', 'standard', 'premium']);
  const [targetCustomGroup, setTargetCustomGroup] = useState<'all' | 'large_accounts' | 'micro_accounts'>('all');
  const [lotBands, setLotBands] = useState<Record<string, string>>(DEFAULT_BANDS);

  // Quick add pair / save template
  const [showAddPair, setShowAddPair] = useState(false);
  const [newPairSymbol, setNewPairSymbol] = useState('');
  const [newPairCategory, setNewPairCategory] = useState<'forex' | 'metals' | 'indices' | 'crypto'>('forex');
  const [templateName, setTemplateName] = useState('');

  // Release confirmation modal (2nd tap or 1.2s hold-to-confirm) + 10s cancel window
  const [releasePreviewModal, setReleasePreviewModal] = useState<{
    signal: SignalRecord;
    recipientCount: number;
    testModeActive: boolean;
    breakdown: Record<string, number>;
    cancelWindowSeconds: number;
    idempotencyKey: string;
  } | null>(null);
  const [holdProgress, setHoldProgress] = useState(0);
  const holdTimerRef = useRef<number | null>(null);

  const [cancelWindowBanner, setCancelWindowBanner] = useState<{
    signalId: string;
    pair: string;
    endsAtMs: number;
    recipientCount: number;
  } | null>(null);
  const [cancelWindowSecondsLeft, setCancelWindowSecondsLeft] = useState(0);

  // Signal Update Modal + Soft Delete Modal
  const [updateModalSignal, setUpdateModalSignal] = useState<SignalRecord | null>(null);
  const [updateType, setUpdateType] = useState<SignalUpdateType>('move_sl');
  const [updateMessage, setUpdateMessage] = useState('');
  const [updateNewSl, setUpdateNewSl] = useState('');
  const [updatePartialPct, setUpdatePartialPct] = useState('50');
  const [updateFinalStatus, setUpdateFinalStatus] = useState<'tp_hit' | 'sl_hit' | 'closed_manually'>('tp_hit');
  const [updateOutcomePips, setUpdateOutcomePips] = useState('');
  const [updateOutcomeR, setUpdateOutcomeR] = useState('');
  const [updateOutcomeResult, setUpdateOutcomeResult] = useState<'win' | 'loss' | 'breakeven'>('win');

  const [deleteTarget, setDeleteTarget] = useState<SignalRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  // Chart Alert Broadcaster & Announcements
  const [alertMessage, setAlertMessage] = useState('Get on the charts — New York / London overlap setup forming.');
  const [alertPair, setAlertPair] = useState('EUR/USD');
  const [alertFireMode, setAlertFireMode] = useState<'now' | 'scheduled'>('now');
  const [alertScheduledFor, setAlertScheduledFor] = useState(() => toLusakaInputDefault(15));
  const [alertTargetPlans, setAlertTargetPlans] = useState<string[]>(['free_trial', 'standard', 'premium']);
  const [editingAlert, setEditingAlert] = useState<ChartAlertRecord | null>(null);

  const [announceTitle, setAnnounceTitle] = useState('');
  const [announceBody, setAnnounceBody] = useState('');
  const [announcePlans, setAnnouncePlans] = useState<string[]>(['free_trial', 'standard', 'premium']);

  // Developer Settings & Webhooks forms
  const [devSettingsDraft, setDevSettingsDraft] = useState<SignalsSettingsRecord | null>(null);
  const [webhookName, setWebhookName] = useState('');
  const [webhookPlatform, setWebhookPlatform] = useState<'telegram' | 'whatsapp' | 'discord' | 'custom_webhook'>('telegram');
  const [webhookUrl, setWebhookUrl] = useState('');

  const loadData = useCallback(async () => {
    try {
      const ov = await apiFetch<AdminOverviewResponse>('/api/signals/admin/overview');
      setOverview(ov);
      if (hasAudit) {
        const mon = await apiFetch<DevMonitorResponse>('/api/signals/dev/monitor');
        setDevMonitor(mon);
        setDevSettingsDraft(mon.settings);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load signals workspace.');
    } finally {
      setLoading(false);
    }
  }, [hasAudit]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshNonce]);

  // Live countdown ticker for the 10-second release cancel window
  useEffect(() => {
    if (!cancelWindowBanner) return;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((cancelWindowBanner.endsAtMs - Date.now()) / 1000));
      setCancelWindowSecondsLeft(rem);
      if (rem <= 0) {
        setCancelWindowBanner(null);
        loadData();
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [cancelWindowBanner, loadData]);

  const resetComposer = () => {
    setEditingDraftId(null);
    setEntryPrice('');
    setEntryZone('');
    setStopLoss('');
    setTp1('');
    setTp2('');
    setTp3('');
    setScheduledAt('');
    setExpiryAt('');
    setAnalysisNotes('');
    setChartImageUrl('');
  };

  const applyTemplate = (tpl: SignalTemplateRecord) => {
    setPair(tpl.pair);
    setDirection(tpl.direction);
    setOrderType(tpl.orderType);
    setTimeframe(tpl.timeframe);
    setRiskPercent(String(tpl.riskPercent));
    setAnalysisNotes(tpl.analysisNotes);
    setLotBands({
      '100': String(tpl.lotBands['100'] ?? 0.01),
      '500': String(tpl.lotBands['500'] ?? 0.05),
      '1000': String(tpl.lotBands['1000'] ?? 0.1),
      '5000': String(tpl.lotBands['5000'] ?? 0.5),
    });
    setMessage(`Template "${tpl.name}" loaded.`);
  };

  const handleLoadDraftIntoForm = (sig: SignalRecord) => {
    setEditingDraftId(sig.id);
    setPair(sig.pair);
    setDirection(sig.direction);
    setOrderType(sig.orderType);
    setEntryPrice(sig.entryPrice);
    setEntryZone(sig.entryZone);
    setStopLoss(sig.stopLoss);
    setTp1(sig.tp1);
    setTp2(sig.tp2 || '');
    setTp3(sig.tp3 || '');
    setRiskPercent(String(sig.riskPercent));
    setTimeframe(sig.timeframe);
    setExpiryAt(sig.expiryAt ? sig.expiryAt.slice(0, 16) : '');
    setScheduledAt(sig.scheduledAt ? sig.scheduledAt.slice(0, 16) : '');
    setAnalysisNotes(sig.analysisNotes);
    setChartImageUrl(sig.chartImageUrl);
    setTargetPlans(sig.targetPlans);
    setTargetCustomGroup(
      sig.targetCustomGroup === 'large_accounts' || sig.targetCustomGroup === 'micro_accounts'
        ? sig.targetCustomGroup
        : 'all'
    );
    const nextBands: Record<string, string> = { ...DEFAULT_BANDS };
    for (const b of sig.lotSizeBands) {
      nextBands[String(b.accountSizeUsd)] = String(b.suggestedLots);
    }
    setLotBands(nextBands);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Chart screenshot must be a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > 1_200_000) {
      setError('Chart screenshot must be under 1.2 MB for fast mobile loading.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setChartImageUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const togglePlanIn = (list: string[], plan: string, setter: (next: string[]) => void) => {
    if (list.includes(plan)) {
      if (list.length === 1) return; // keep at least one audience
      setter(list.filter((p) => p !== plan));
    } else {
      setter([...list, plan]);
    }
  };

  const handleSavePair = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/signals/admin/pairs', {
        method: 'POST',
        body: { symbol: newPairSymbol, category: newPairCategory, pipDecimalPlaces: newPairCategory === 'metals' ? 2 : 4 },
      });
      setPair(newPairSymbol.toUpperCase());
      setNewPairSymbol('');
      setShowAddPair(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save pair.');
    }
  };

  const handleSaveTemplate = async () => {
    if (!templateName.trim()) {
      setError('Enter a template name first.');
      return;
    }
    setError(null);
    try {
      await apiFetch('/api/signals/admin/templates', {
        method: 'POST',
        body: {
          name: templateName.trim(),
          pair,
          direction,
          orderType,
          timeframe,
          riskPercent: Number(riskPercent) || 1,
          analysisNotes,
          lotBands: {
            '100': Number(lotBands['100']) || 0.01,
            '500': Number(lotBands['500']) || 0.05,
            '1000': Number(lotBands['1000']) || 0.1,
            '5000': Number(lotBands['5000']) || 0.5,
          },
        },
      });
      setTemplateName('');
      setMessage('Signal template saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save template.');
    }
  };

  const persistSignalDraft = async (scheduleOverride?: string | null): Promise<string | null> => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const payload = {
        pair,
        direction,
        orderType,
        entryPrice: entryPrice.trim(),
        entryZone: entryZone.trim(),
        stopLoss: stopLoss.trim(),
        tp1: tp1.trim(),
        tp2: tp2.trim() || null,
        tp3: tp3.trim() || null,
        riskPercent: Number(riskPercent) || 1,
        timeframe,
        analysisNotes,
        chartImageUrl,
        expiryAt: expiryAt ? new Date(expiryAt).toISOString() : null,
        scheduledAt: scheduleOverride !== undefined ? scheduleOverride : scheduledAt ? new Date(scheduledAt).toISOString() : null,
        targetPlans,
        targetCustomGroup,
        lotSizeBands: {
          '100': Number(lotBands['100']) || 0.01,
          '500': Number(lotBands['500']) || 0.05,
          '1000': Number(lotBands['1000']) || 0.1,
          '5000': Number(lotBands['5000']) || 0.5,
        },
      };

      if (editingDraftId) {
        await apiFetch(`/api/signals/admin/signals/${editingDraftId}`, { method: 'PUT', body: payload });
        setMessage('Draft signal updated.');
        await loadData();
        return editingDraftId;
      } else {
        const res = await apiFetch<{ id: string; status: string }>('/api/signals/admin/signals', {
          method: 'POST',
          idempotencyKey: `sig-create-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          body: payload,
        });
        setMessage(`Signal saved as ${res.status}.`);
        await loadData();
        return res.id;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save signal.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const openReleaseConfirm = async (signalObj?: SignalRecord) => {
    setError(null);
    let targetSig = signalObj;
    if (!targetSig) {
      const savedId = await persistSignalDraft(null);
      if (!savedId) return;
      const ov = await apiFetch<AdminOverviewResponse>('/api/signals/admin/overview');
      setOverview(ov);
      targetSig = ov.signals.find((s) => s.id === savedId);
    }
    if (!targetSig) return;

    setBusy(true);
    try {
      const preview = await apiFetch<{
        signalId: string;
        recipientCount: number;
        testModeActive: boolean;
        breakdown: Record<string, number>;
        cancelWindowSeconds: number;
      }>(`/api/signals/admin/signals/${targetSig.id}/release-preview`, { method: 'POST' });

      setHoldProgress(0);
      setReleasePreviewModal({
        signal: targetSig,
        recipientCount: preview.recipientCount,
        testModeActive: preview.testModeActive,
        breakdown: preview.breakdown,
        cancelWindowSeconds: preview.cancelWindowSeconds,
        idempotencyKey: `rel-${targetSig.id}-${Date.now()}`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to prepare release preview.');
    } finally {
      setBusy(false);
    }
  };

  const executeConfirmedRelease = async () => {
    if (!releasePreviewModal || busy) return;
    const { signal, idempotencyKey } = releasePreviewModal;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        alreadyReleased: boolean;
        recipientCount: number;
        testModeActive: boolean;
        cancelWindowEndsAt: string;
        serverNow: string;
      }>(`/api/signals/admin/signals/${signal.id}/release`, {
        method: 'POST',
        idempotencyKey,
        body: { idempotencyKey },
      });
      setReleasePreviewModal(null);
      resetComposer();

      const offsetMs = new Date(res.serverNow).getTime() - Date.now();
      const endsAtClientMs = new Date(res.cancelWindowEndsAt).getTime() - offsetMs;
      if (endsAtClientMs > Date.now()) {
        setCancelWindowBanner({
          signalId: signal.id,
          pair: signal.pair,
          endsAtMs: endsAtClientMs,
          recipientCount: res.recipientCount,
        });
      }
      setMessage(
        res.alreadyReleased
          ? `${signal.pair} was already released (idempotent protection prevented duplicate send).`
          : `${signal.pair} released live in-app. Push queue starts after the cancel window.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Release failed.');
    } finally {
      setBusy(false);
    }
  };

  const startHoldToConfirm = () => {
    if (holdTimerRef.current) window.clearInterval(holdTimerRef.current);
    const started = Date.now();
    const duration = 1200;
    holdTimerRef.current = window.setInterval(() => {
      const pct = Math.min(100, Math.round(((Date.now() - started) / duration) * 100));
      setHoldProgress(pct);
      if (pct >= 100) {
        if (holdTimerRef.current) window.clearInterval(holdTimerRef.current);
        holdTimerRef.current = null;
        executeConfirmedRelease();
      }
    }, 30);
  };

  const stopHoldToConfirm = () => {
    if (holdTimerRef.current) {
      window.clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setHoldProgress(0);
  };

  const handleCancelWithinWindow = async () => {
    if (!cancelWindowBanner) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/signals/admin/signals/${cancelWindowBanner.signalId}/cancel-window`, {
        method: 'POST',
        body: { reason: 'Cancelled by desk during 10-second verification window before device push.' },
      });
      setCancelWindowBanner(null);
      setMessage('Signal release cancelled within the 10-second window. No push notifications were dispatched.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel within window.');
    } finally {
      setBusy(false);
    }
  };

  const openUpdateModal = (sig: SignalRecord, presetType: SignalUpdateType) => {
    setUpdateModalSignal(sig);
    setUpdateType(presetType);
    setUpdateNewSl(presetType === 'breakeven' ? sig.entryPrice : sig.stopLoss);
    setUpdatePartialPct('50');
    setUpdateFinalStatus('tp_hit');
    setUpdateOutcomePips('');
    setUpdateOutcomeR('');
    setUpdateOutcomeResult('win');
    const defaults: Record<SignalUpdateType, string> = {
      move_sl: `Adjust stop loss on ${sig.pair} to protect position.`,
      breakeven: `Move stop loss to entry (${sig.entryPrice}) — trade is now risk-free.`,
      partial_close: `Take 50% partial profits now and trail stop loss.`,
      close_now: `Close ${sig.pair} position at market.`,
      cancel: `Cancel pending ${sig.pair} setup — market conditions invalidated.`,
    };
    setUpdateMessage(defaults[presetType]);
  };

  const handleSubmitUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!updateModalSignal) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/signals/admin/signals/${updateModalSignal.id}/updates`, {
        method: 'POST',
        idempotencyKey: `upd-${updateModalSignal.id}-${Date.now()}`,
        body: {
          updateType,
          message: updateMessage.trim(),
          newStopLoss: updateType === 'move_sl' || updateType === 'breakeven' ? updateNewSl.trim() : undefined,
          partialClosePercent: updateType === 'partial_close' ? Number(updatePartialPct) : undefined,
          finalStatus: updateType === 'close_now' ? updateFinalStatus : undefined,
          outcomePips: updateType === 'close_now' && updateOutcomePips !== '' ? Number(updateOutcomePips) : undefined,
          outcomeRMultiple: updateType === 'close_now' && updateOutcomeR !== '' ? Number(updateOutcomeR) : undefined,
          outcomeResult: updateType === 'close_now' ? updateOutcomeResult : undefined,
        },
      });
      setUpdateModalSignal(null);
      setMessage('Visible signal update posted and broadcast to audience.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to post update.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSoftDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/signals/admin/signals/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason: deleteReason.trim() },
      });
      setDeleteTarget(null);
      setDeleteReason('');
      setMessage('Signal soft-deleted and recorded in audit log.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to soft-delete signal.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitChartAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editingAlert) {
        await apiFetch(`/api/signals/admin/chart-alerts/${editingAlert.id}`, {
          method: 'PUT',
          body: {
            message: alertMessage.trim(),
            pair: alertPair.trim(),
            scheduledFor: new Date(alertScheduledFor).toISOString(),
          },
        });
        setEditingAlert(null);
        setMessage('Scheduled chart alert updated.');
      } else {
        await apiFetch('/api/signals/admin/chart-alerts', {
          method: 'POST',
          idempotencyKey: `alert-${Date.now()}`,
          body: {
            message: alertMessage.trim(),
            pair: alertPair.trim(),
            fireMode: alertFireMode,
            scheduledFor: alertFireMode === 'scheduled' ? new Date(alertScheduledFor).toISOString() : undefined,
            timezone: 'Africa/Lusaka',
            targetPlans: alertTargetPlans,
          },
        });
        setMessage(
          alertFireMode === 'now'
            ? '"Get on the charts" alert broadcasted live with push notification!'
            : '"Get on the charts" alert scheduled (Africa/Lusaka).'
        );
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send chart alert.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelChartAlert = async (alertId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/signals/admin/chart-alerts/${alertId}/cancel`, {
        method: 'POST',
        body: { reason: 'Desk cancelled chart alert — wait for next London/NY window.' },
      });
      setMessage('Chart alert cancelled and cancellation broadcast to notified members.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel chart alert.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ createdCount: number; testModeActive: boolean }>('/api/signals/admin/announcements', {
        method: 'POST',
        idempotencyKey: `ann-${Date.now()}`,
        body: {
          title: announceTitle.trim(),
          body: announceBody.trim(),
          targetPlans: announcePlans,
        },
      });
      setAnnounceTitle('');
      setAnnounceBody('');
      setMessage(
        `Announcement queued for ${res.createdCount} user(s)${res.testModeActive ? ' (Developer Test Mode Active)' : ''}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to broadcast announcement.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDevSettings = async (nextSettings: SignalsSettingsRecord) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ settings: SignalsSettingsRecord }>('/api/signals/dev/settings', {
        method: 'PUT',
        body: nextSettings,
      });
      setDevSettingsDraft(res.settings);
      setMessage('Signals, Free Trial & Test Mode settings saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleChannel = async (code: string, isEnabled: boolean) => {
    setBusy(true);
    try {
      await apiFetch(`/api/signals/dev/channels/${code}`, {
        method: 'PUT',
        body: { isEnabled },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle channel.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/signals/dev/webhooks', {
        method: 'POST',
        body: { name: webhookName.trim(), platform: webhookPlatform, targetUrl: webhookUrl.trim(), isEnabled: true },
      });
      setWebhookName('');
      setWebhookUrl('');
      setMessage('Signal forwarding webhook saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save webhook.');
    } finally {
      setBusy(false);
    }
  };

  const handleRetryFailedQueue = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ processed: number; sent: number; failed: number }>('/api/signals/dev/deliveries/retry-all', {
        method: 'POST',
      });
      setMessage(`Queue retry finished: ${res.sent} sent, ${res.failed} failed (${res.processed} processed).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to flush retries.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-sm text-[var(--text-muted)]">
        Loading signals & notifications desk...
      </div>
    );
  }

  const draftAndScheduledSignals = (overview?.signals || []).filter(
    (s) => s.status === 'draft' || s.status === 'scheduled'
  );
  const liveAndClosedSignals = (overview?.signals || []).filter(
    (s) => s.status !== 'draft' && s.status !== 'scheduled'
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Signals & Alerts Desk</h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Fast trade signal release with 10s safety cancel window, Chart Alerts, and multi-channel Web Push telemetry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overview?.testModeDeveloperOnly && (
            <span className="px-3 py-1.5 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs font-semibold">
              Test Mode ON · Notifications go to Developer only
            </span>
          )}
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] min-h-[40px]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* 10-SECOND POST-RELEASE CANCEL WINDOW BANNER */}
      {cancelWindowBanner && (
        <div className="p-4 rounded-xl bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold">
                10-Second Cancel Window Active for {cancelWindowBanner.pair} ·{' '}
                <span className="font-mono tabular-nums">{cancelWindowSecondsLeft}s remaining</span>
              </p>
              <p className="text-xs mt-0.5">
                Signal is visible in-app. Device push notifications ({cancelWindowBanner.recipientCount} targeted recipient(s)) are held until this timer hits 0s.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleCancelWithinWindow}
            className="px-4 py-2.5 rounded-lg bg-[var(--danger-text)] text-white text-xs font-semibold min-h-[44px] shrink-0"
          >
            Cancel Release Now
          </button>
        </div>
      )}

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

      {/* SUB-TABS */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-3">
        {hasRelease && (
          <>
            <button
              type="button"
              onClick={() => setSubTab('release')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'release'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <Plus className="w-4 h-4" />
              Create & Drafts ({draftAndScheduledSignals.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('active')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'active'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <Activity className="w-4 h-4" />
              Live & Closed Updates ({liveAndClosedSignals.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('alerts')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'alerts'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <BellRing className="w-4 h-4" />
              Get on Charts & Announcements
            </button>
          </>
        )}
        {hasAudit && (
          <button
            type="button"
            onClick={() => setSubTab('developer')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
              subTab === 'developer'
                ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                : 'border border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            <Settings className="w-4 h-4" />
            Queue Monitor, Channels & Audit
          </button>
        )}
      </div>

      {/* TAB 1: CREATE & RELEASE SIGNAL */}
      {subTab === 'release' && hasRelease && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* FAST SIGNAL FORM (LEFT 7 COLS) */}
            <section className="xl:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[var(--text-primary)]">
                  {editingDraftId ? 'Edit Draft / Scheduled Signal' : 'Fast Signal Composer'}
                </h3>
                {editingDraftId && (
                  <button
                    type="button"
                    onClick={resetComposer}
                    className="text-xs text-[var(--accent-text)] hover:underline font-medium"
                  >
                    Switch to New Signal
                  </button>
                )}
              </div>

              {/* SAVED TEMPLATES */}
              <div className="space-y-2">
                <span className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
                  Quick Templates
                </span>
                <div className="flex flex-wrap gap-2">
                  {(overview?.templates || []).map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] min-h-[36px]"
                    >
                      {tpl.name} · {tpl.pair} {tpl.direction}
                    </button>
                  ))}
                </div>
              </div>

              {/* SAVED PAIRS */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
                    Saved Currency Pairs & Instruments
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAddPair((v) => !v)}
                    className="text-xs font-semibold text-[var(--accent-text)] hover:underline"
                  >
                    {showAddPair ? 'Close' : '+ Add Pair'}
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(overview?.pairs || []).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPair(p.symbol)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border min-h-[36px] ${
                        pair === p.symbol
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-[var(--accent-text)]'
                          : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {p.symbol}
                    </button>
                  ))}
                </div>

                {showAddPair && (
                  <form onSubmit={handleSavePair} className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      required
                      value={newPairSymbol}
                      onChange={(e) => setNewPairSymbol(e.target.value)}
                      placeholder="e.g. USD/CHF or NAS100"
                      className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[40px]"
                    />
                    <select
                      value={newPairCategory}
                      onChange={(e) => setNewPairCategory(e.target.value as 'forex' | 'metals' | 'indices' | 'crypto')}
                      className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[40px]"
                    >
                      <option value="forex">Forex</option>
                      <option value="metals">Metals</option>
                      <option value="indices">Indices</option>
                      <option value="crypto">Crypto</option>
                    </select>
                    <button
                      type="submit"
                      className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                    >
                      Save Pair
                    </button>
                  </form>
                )}
              </div>

              {/* CORE PARAMETERS */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Pair / Instrument</label>
                  <input
                    type="text"
                    value={pair}
                    onChange={(e) => setPair(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Direction</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDirection('BUY')}
                      className={`py-2 rounded-lg text-xs font-bold border min-h-[44px] ${
                        direction === 'BUY'
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-[var(--accent-text)]'
                          : 'border-[var(--border-strong)] text-[var(--text-secondary)]'
                      }`}
                    >
                      BUY
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection('SELL')}
                      className={`py-2 rounded-lg text-xs font-bold border min-h-[44px] ${
                        direction === 'SELL'
                          ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]'
                          : 'border-[var(--border-strong)] text-[var(--text-secondary)]'
                      }`}
                    >
                      SELL
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Order Type</label>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as SignalOrderType)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[44px]"
                  >
                    <option value="market">Market Execution</option>
                    <option value="limit">Limit Order</option>
                    <option value="stop">Stop Order</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Entry Price *</label>
                  <input
                    type="text"
                    value={entryPrice}
                    onChange={(e) => setEntryPrice(e.target.value)}
                    placeholder="e.g. 1.0845"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Entry Zone (Optional)</label>
                  <input
                    type="text"
                    value={entryZone}
                    onChange={(e) => setEntryZone(e.target.value)}
                    placeholder="e.g. 1.0840 - 1.0850"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Stop Loss *</label>
                  <input
                    type="text"
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    placeholder="e.g. 1.0815"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Take Profit 1 *</label>
                  <input
                    type="text"
                    value={tp1}
                    onChange={(e) => setTp1(e.target.value)}
                    placeholder="e.g. 1.0890"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Take Profit 2</label>
                  <input
                    type="text"
                    value={tp2}
                    onChange={(e) => setTp2(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Take Profit 3</label>
                  <input
                    type="text"
                    value={tp3}
                    onChange={(e) => setTp3(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Risk %</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0.1"
                    max="25"
                    value={riskPercent}
                    onChange={(e) => setRiskPercent(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Timeframe</label>
                  <select
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[44px]"
                  >
                    {['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Valid Until</label>
                  <input
                    type="datetime-local"
                    value={expiryAt}
                    onChange={(e) => setExpiryAt(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Schedule Release</label>
                  <input
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[44px]"
                  />
                </div>
              </div>

              {/* SUGGESTED LOT SIZE BANDS */}
              <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] space-y-2.5">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Suggested Lot Sizes by Account Size Band (USD)
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {['100', '500', '1000', '5000'].map((usd) => (
                    <div key={usd}>
                      <label className="block text-[11px] font-mono text-[var(--text-muted)] mb-1">${usd} Account</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={lotBands[usd] ?? ''}
                        onChange={(e) => setLotBands((prev) => ({ ...prev, [usd]: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)] min-h-[40px]"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* ANALYSIS NOTES + OPTIONAL CHART SCREENSHOT */}
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Analysis Notes</label>
                  <textarea
                    rows={3}
                    value={analysisNotes}
                    onChange={(e) => setAnalysisNotes(e.target.value)}
                    placeholder="Key liquidity levels, session catalyst, invalidation trigger..."
                    className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      Chart Screenshot URL (or Upload)
                    </label>
                    <input
                      type="text"
                      value={chartImageUrl.startsWith('data:') ? '(Uploaded screenshot image)' : chartImageUrl}
                      onChange={(e) => setChartImageUrl(e.target.value)}
                      placeholder="https://... or upload PNG/JPG"
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[42px]"
                    />
                  </div>
                  <label className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer min-h-[42px]">
                    <Upload className="w-4 h-4" />
                    Upload Chart Image
                    <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleImageFileChange} className="hidden" />
                  </label>
                </div>
              </div>

              {/* TARGET AUDIENCE */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[var(--border-subtle)]">
                <div>
                  <p className="text-xs font-semibold text-[var(--text-secondary)] mb-2">Target Plans</p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { slug: 'free_trial', label: 'Free Trial' },
                      { slug: 'standard', label: 'Standard' },
                      { slug: 'premium', label: 'Premium' },
                    ].map((pl) => (
                      <label key={pl.slug} className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={targetPlans.includes(pl.slug)}
                          onChange={() => togglePlanIn(targetPlans, pl.slug, setTargetPlans)}
                        />
                        {pl.label}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
                    Custom Audience Group
                  </label>
                  <select
                    value={targetCustomGroup}
                    onChange={(e) =>
                      setTargetCustomGroup(e.target.value as 'all' | 'large_accounts' | 'micro_accounts')
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[40px]"
                  >
                    <option value="all">All Active Eligible Members</option>
                    <option value="large_accounts">Large Accounts ($1,000+ USD)</option>
                    <option value="micro_accounts">Micro Accounts (≤ $500 USD)</option>
                  </select>
                </div>
              </div>

              {/* FORM ACTIONS */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--border-subtle)]">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="Template name..."
                    className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] w-36 min-h-[40px]"
                  />
                  <button
                    type="button"
                    onClick={handleSaveTemplate}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[40px]"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    Save Template
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => persistSignalDraft(scheduledAt ? new Date(scheduledAt).toISOString() : null)}
                    className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
                  >
                    {scheduledAt ? 'Save Scheduled' : editingDraftId ? 'Update Draft' : 'Save Draft'}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entryPrice.trim() || !stopLoss.trim() || !tp1.trim()}
                    onClick={() => openReleaseConfirm()}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                  >
                    <Send className="w-4 h-4" />
                    Release Now
                  </button>
                </div>
              </div>
            </section>

            {/* LIVE MEMBER CARD PREVIEW (RIGHT 5 COLS) */}
            <aside className="xl:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4 sticky top-20">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-text)] flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5" />
                  Live Member Preview
                </span>
                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                  Target: {targetPlans.join(', ')}
                </span>
              </div>

              <div className="relative overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold font-mono ${
                        direction === 'BUY' ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                      }`}
                    >
                      {direction === 'BUY' ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                      {direction}
                    </span>
                    <span className="font-display text-lg font-bold text-[var(--text-primary)]">{pair || 'PAIR'}</span>
                  </div>
                  <span className="text-xs font-mono text-[var(--text-muted)]">
                    {orderType.toUpperCase()} · {timeframe}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                  <div className="p-2 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    <span className="block text-[10px] text-[var(--text-muted)]">Entry</span>
                    <strong className="text-[var(--text-primary)]">{entryPrice || '—'}</strong>
                  </div>
                  <div className="p-2 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    <span className="block text-[10px] text-[var(--danger-text)]">Stop Loss</span>
                    <strong className="text-[var(--danger-text)]">{stopLoss || '—'}</strong>
                  </div>
                  <div className="p-2 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    <span className="block text-[10px] text-[var(--accent-text)]">TP1</span>
                    <strong className="text-[var(--accent-text)]">{tp1 || '—'}</strong>
                  </div>
                </div>

                {(tp2 || tp3 || entryZone) && (
                  <p className="text-xs font-mono text-[var(--text-secondary)]">
                    {entryZone ? `Zone ${entryZone}` : ''}
                    {tp2 ? ` · TP2 ${tp2}` : ''}
                    {tp3 ? ` · TP3 ${tp3}` : ''}
                  </p>
                )}

                <div className="p-2.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-xs flex items-center justify-between">
                  <span className="text-[var(--accent-text)] font-medium">Suggested Lot ($500 sample)</span>
                  <strong className="font-mono text-[var(--accent-text)]">{lotBands['500'] || '0.05'} lots</strong>
                </div>

                {analysisNotes && (
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{analysisNotes}</p>
                )}

                {chartImageUrl && (
                  <img
                    src={chartImageUrl}
                    alt="Chart preview"
                    className="w-full max-h-44 object-cover rounded-lg border border-[var(--border-subtle)]"
                  />
                )}

                <p className="text-[10px] text-[var(--text-muted)] pt-2 border-t border-[var(--border-subtle)]">
                  Trading forex carries a high risk of loss. Signals are educational and not personalised financial advice.
                </p>
              </div>
            </aside>
          </div>

          {/* DRAFTS & SCHEDULED SIGNALS LIST */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-[var(--text-primary)]">Draft & Scheduled Signals Queue</h3>
            {draftAndScheduledSignals.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No pending drafts or scheduled signals.</p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {draftAndScheduledSignals.map((sig) => (
                  <div key={sig.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[var(--text-primary)]">
                        {sig.pair} · {sig.direction} ({sig.orderType.toUpperCase()}) ·{' '}
                        <span className="font-mono text-xs text-[var(--accent-text)] uppercase">{sig.status}</span>
                      </p>
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        Entry {sig.entryPrice} · SL {sig.stopLoss} · TP1 {sig.tp1}
                        {sig.scheduledAt ? ` · Scheduled ${new Date(sig.scheduledAt).toLocaleString()}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleLoadDraftIntoForm(sig)}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[38px]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openReleaseConfirm(sig)}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[38px]"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Release
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(sig);
                          setDeleteReason('');
                        }}
                        className="px-3 py-1.5 rounded-lg border border-[var(--danger-border)] text-xs font-medium text-[var(--danger-text)] min-h-[38px]"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: LIVE & CLOSED SIGNALS UPDATES (IMMUTABLE TRUST RULE) */}
      {subTab === 'active' && hasRelease && (
        <section className="space-y-4">
          <div className="p-3.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
            <strong>Trust & Integrity Policy:</strong> Released signals cannot be silently edited. Every stop-loss adjustment, breakeven move, partial profit, close, or cancellation is posted as a permanent visible update and logged with actor and reason.
          </div>

          {liveAndClosedSignals.length === 0 ? (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-sm text-[var(--text-muted)]">
              No released signals yet.
            </div>
          ) : (
            <div className="space-y-3">
              {liveAndClosedSignals.map((sig) => {
                const isClosed = !['active', 'partially_closed'].includes(sig.status);
                return (
                  <article
                    key={sig.id}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <span
                            className={`font-bold font-mono ${
                              sig.direction === 'BUY' ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                            }`}
                          >
                            {sig.direction}
                          </span>
                          <span className="font-display font-bold text-base text-[var(--text-primary)]">{sig.pair}</span>
                          <span className="text-xs font-mono text-[var(--text-muted)]">
                            {sig.status.replace(/_/g, ' ').toUpperCase()}
                          </span>
                          {sig.outcomeResult && (
                            <span className="text-xs font-mono font-bold text-[var(--accent-text)]">
                              · {sig.outcomeResult.toUpperCase()} ({sig.outcomePips ?? 0} pips)
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono text-[var(--text-secondary)]">
                          Entry {sig.entryPrice} · Current SL {sig.stopLoss} · TP1 {sig.tp1}
                          {sig.releasedAt ? ` · Released ${new Date(sig.releasedAt).toLocaleString()}` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {!isClosed && (
                          <>
                            <button
                              type="button"
                              onClick={() => openUpdateModal(sig, 'move_sl')}
                              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[38px]"
                            >
                              Move SL
                            </button>
                            <button
                              type="button"
                              onClick={() => openUpdateModal(sig, 'breakeven')}
                              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[38px]"
                            >
                              Breakeven
                            </button>
                            <button
                              type="button"
                              onClick={() => openUpdateModal(sig, 'partial_close')}
                              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[38px]"
                            >
                              Partial Close
                            </button>
                            <button
                              type="button"
                              onClick={() => openUpdateModal(sig, 'close_now')}
                              className="px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[38px]"
                            >
                              Close & Record Result
                            </button>
                            <button
                              type="button"
                              onClick={() => openUpdateModal(sig, 'cancel')}
                              className="px-3 py-1.5 rounded-lg border border-[var(--danger-border)] text-xs font-medium text-[var(--danger-text)] min-h-[38px]"
                            >
                              Cancel
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(sig);
                            setDeleteReason('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-muted)] hover:text-[var(--danger-text)] min-h-[38px]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Soft Delete
                        </button>
                      </div>
                    </div>

                    {sig.updates.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1">
                        {sig.updates.map((upd) => (
                          <p key={upd.id} className="text-xs text-[var(--text-secondary)]">
                            <span className="font-mono text-[var(--accent-text)] uppercase">
                              [{upd.updateType.replace(/_/g, ' ')}]
                            </span>{' '}
                            {upd.message}{' '}
                            <span className="text-[var(--text-muted)]">
                              · {upd.authorName} · {new Date(upd.createdAt).toLocaleTimeString()}
                            </span>
                          </p>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: GET ON THE CHARTS ALERT & GENERAL ANNOUNCEMENTS */}
      {subTab === 'alerts' && hasRelease && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* CHART ALERT BROADCASTER */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Radio className="w-5 h-5 text-[var(--accent-text)]" />
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                {editingAlert ? 'Edit Scheduled Chart Alert' : 'Broadcast "Get on the Charts" Alert'}
              </h3>
            </div>

            <form onSubmit={handleSubmitChartAlert} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Alert Message *</label>
                <textarea
                  rows={2}
                  required
                  value={alertMessage}
                  onChange={(e) => setAlertMessage(e.target.value)}
                  className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Pair (Optional)</label>
                  <input
                    type="text"
                    value={alertPair}
                    onChange={(e) => setAlertPair(e.target.value.toUpperCase())}
                    placeholder="e.g. XAU/USD"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] min-h-[42px]"
                  />
                </div>
                {!editingAlert && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Timing</label>
                    <select
                      value={alertFireMode}
                      onChange={(e) => setAlertFireMode(e.target.value as 'now' | 'scheduled')}
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[42px]"
                    >
                      <option value="now">Fire Now (15m countdown)</option>
                      <option value="scheduled">Schedule Specific Time (Africa/Lusaka)</option>
                    </select>
                  </div>
                )}
              </div>

              {(alertFireMode === 'scheduled' || editingAlert) && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Target Time (Africa/Lusaka CAT)
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={alertScheduledFor}
                    onChange={(e) => setAlertScheduledFor(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[42px]"
                  />
                </div>
              )}

              {!editingAlert && (
                <div className="flex flex-wrap gap-3 pt-1">
                  {[
                    { slug: 'free_trial', label: 'Free Trial' },
                    { slug: 'standard', label: 'Standard' },
                    { slug: 'premium', label: 'Premium' },
                  ].map((pl) => (
                    <label key={pl.slug} className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        checked={alertTargetPlans.includes(pl.slug)}
                        onChange={() => togglePlanIn(alertTargetPlans, pl.slug, setAlertTargetPlans)}
                      />
                      {pl.label}
                    </label>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[44px]"
                >
                  <BellRing className="w-4 h-4" />
                  {editingAlert ? 'Save Scheduled Alert' : alertFireMode === 'now' ? 'Broadcast Chart Alert Now' : 'Schedule Alert'}
                </button>
                {editingAlert && (
                  <button
                    type="button"
                    onClick={() => setEditingAlert(null)}
                    className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[44px]"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
            </form>

            <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Recent & Scheduled Chart Alerts
              </h4>
              {(overview?.chartAlerts || []).length === 0 ? (
                <p className="text-xs text-[var(--text-muted)]">No chart alerts created yet.</p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {(overview?.chartAlerts || []).map((a) => (
                    <div key={a.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[var(--text-primary)]">
                          {a.pair ? `${a.pair} · ` : ''}
                          {a.status.toUpperCase()} ·{' '}
                          <span className="font-mono text-[var(--accent-text)]">{a.readyCount} &quot;I&apos;m ready&quot;</span>
                        </p>
                        <p className="text-xs text-[var(--text-secondary)] truncate">{a.message}</p>
                        <p className="text-[11px] font-mono text-[var(--text-muted)]">
                          Target: {new Date(a.scheduledFor).toLocaleString()} ({a.timezone})
                        </p>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        {a.status === 'scheduled' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAlert(a);
                              setAlertMessage(a.message);
                              setAlertPair(a.pair);
                              setAlertScheduledFor(a.scheduledFor.slice(0, 16));
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium"
                          >
                            Edit
                          </button>
                        )}
                        {(a.status === 'active' || a.status === 'scheduled') && (
                          <button
                            type="button"
                            onClick={() => handleCancelChartAlert(a.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-[var(--danger-border)] text-xs font-medium text-[var(--danger-text)]"
                          >
                            Cancel Alert
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* GENERAL ANNOUNCEMENTS */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Megaphone className="w-5 h-5 text-[var(--accent-text)]" />
              <h3 className="text-base font-bold text-[var(--text-primary)]">Broadcast General Announcement</h3>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Send general desk updates, holiday trading hours, or live session reminders via in-app Notification Center & Web Push.
            </p>
            <form onSubmit={handleSendAnnouncement} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Title *</label>
                <input
                  type="text"
                  required
                  value={announceTitle}
                  onChange={(e) => setAnnounceTitle(e.target.value)}
                  placeholder="e.g. Lusaka Friday NFP Session Schedule"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[42px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Message *</label>
                <textarea
                  rows={3}
                  required
                  value={announceBody}
                  onChange={(e) => setAnnounceBody(e.target.value)}
                  placeholder="Write a clear message for members..."
                  className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div className="flex flex-wrap gap-3">
                {[
                  { slug: 'free_trial', label: 'Free Trial' },
                  { slug: 'standard', label: 'Standard' },
                  { slug: 'premium', label: 'Premium' },
                ].map((pl) => (
                  <label key={pl.slug} className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={announcePlans.includes(pl.slug)}
                      onChange={() => togglePlanIn(announcePlans, pl.slug, setAnnouncePlans)}
                    />
                    {pl.label}
                  </label>
                ))}
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[44px]"
              >
                <Send className="w-4 h-4" />
                Send Announcement
              </button>
            </form>
          </section>
        </div>
      )}

      {/* TAB 4: DEVELOPER QUEUE MONITOR, CHANNELS, FREE TRIAL RULES & AUDIT */}
      {subTab === 'developer' && hasAudit && devMonitor && (
        <div className="space-y-6">
          {/* DELIVERY QUEUE KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Queued', val: devMonitor.deliverySummary.queued ?? 0 },
              { label: 'Sent', val: devMonitor.deliverySummary.sent ?? 0 },
              { label: 'Delivered', val: devMonitor.deliverySummary.delivered ?? 0 },
              { label: 'Opened', val: devMonitor.deliverySummary.opened ?? 0 },
              { label: 'Failed', val: devMonitor.deliverySummary.failed ?? 0 },
              { label: 'Active Devices', val: devMonitor.activePushSubscriptions },
            ].map((item) => (
              <div key={item.label} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4">
                <span className="text-xs text-[var(--text-muted)]">{item.label}</span>
                <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">{item.val}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* TEST MODE & FREE TRIAL RULES */}
            {devSettingsDraft && (
              <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold text-[var(--text-primary)]">Free Trial Rules & Developer Test Mode</h3>
                  {!isDev && <span className="text-xs text-[var(--text-muted)]">Developer edit only</span>}
                </div>

                <label className="flex items-start justify-between gap-3 p-3 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] cursor-pointer">
                  <div>
                    <p className="text-xs font-bold text-[var(--warning-text)]">
                      Developer-Only Test Mode
                    </p>
                    <p className="text-[11px] text-[var(--warning-text)] mt-0.5">
                      When ON, all signal, alert, and announcement notifications route ONLY to the Developer account so you can test safely without notifying live members.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!isDev}
                    checked={devSettingsDraft.testModeDeveloperOnly}
                    onChange={(e) =>
                      setDevSettingsDraft({ ...devSettingsDraft, testModeDeveloperOnly: e.target.checked })
                    }
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Trial Delay (min)</label>
                    <input
                      type="number"
                      min="0"
                      max="1440"
                      disabled={!isDev}
                      value={devSettingsDraft.trialDelayMinutes}
                      onChange={(e) =>
                        setDevSettingsDraft({ ...devSettingsDraft, trialDelayMinutes: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono min-h-[40px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Weekly Signal Limit</label>
                    <input
                      type="number"
                      min="0"
                      max="500"
                      disabled={!isDev}
                      value={devSettingsDraft.trialWeeklyLimit}
                      onChange={(e) =>
                        setDevSettingsDraft({ ...devSettingsDraft, trialWeeklyLimit: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono min-h-[40px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Cancel Window (s)</label>
                    <input
                      type="number"
                      min="0"
                      max="60"
                      disabled={!isDev}
                      value={devSettingsDraft.cancelWindowSeconds}
                      onChange={(e) =>
                        setDevSettingsDraft({ ...devSettingsDraft, cancelWindowSeconds: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono min-h-[40px]"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!isDev}
                    checked={devSettingsDraft.trialHideLotSizes}
                    onChange={(e) =>
                      setDevSettingsDraft({ ...devSettingsDraft, trialHideLotSizes: e.target.checked })
                    }
                  />
                  Hide suggested lot sizes on Free Trial accounts (upsell to Standard/Premium)
                </label>

                {isDev && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSaveDevSettings(devSettingsDraft)}
                    className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[42px]"
                  >
                    Save Rules & Test Mode
                  </button>
                )}
              </section>
            )}

            {/* VAPID STATUS & CHANNELS ABSTRACTION */}
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
              <h3 className="text-base font-bold text-[var(--text-primary)]">VAPID Web Push & Channel Adapters</h3>

              <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs font-mono space-y-1">
                <p>
                  VAPID Keys Configured:{' '}
                  <strong className={devMonitor.vapid.configured ? 'text-[var(--accent-text)]' : 'text-[var(--warning-text)]'}>
                    {devMonitor.vapid.configured ? 'YES (Ready)' : 'MISSING (Set VAPID_PUBLIC_KEY & VAPID_PRIVATE_KEY)'}
                  </strong>
                </p>
                <p>Subject: {devMonitor.vapid.subject}</p>
                <p>Public Key Preview: {devMonitor.vapid.publicKeyPreview || 'Not set'}</p>
              </div>

              <div className="space-y-2">
                {devMonitor.channels.map((ch) => (
                  <div
                    key={ch.code}
                    className="p-3 rounded-lg border border-[var(--border-subtle)] flex items-start justify-between gap-3"
                  >
                    <div>
                      <p className="text-xs font-bold text-[var(--text-primary)]">
                        {ch.name}{' '}
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          ({ch.isImplemented ? 'Active Driver' : 'Future Hook'})
                        </span>
                      </p>
                      {ch.costWarning && <p className="text-[11px] text-[var(--warning-text)] mt-0.5">{ch.costWarning}</p>}
                    </div>
                    <input
                      type="checkbox"
                      disabled={!isDev || busy}
                      checked={ch.isEnabled}
                      onChange={(e) => handleToggleChannel(ch.code, e.target.checked)}
                    />
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* WEBHOOK FORWARDING HOOKS */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Webhook className="w-4 h-4 text-[var(--accent-text)]" />
              <h3 className="text-base font-bold text-[var(--text-primary)]">Signal Forwarding Webhooks (Future Platforms)</h3>
            </div>

            {isDev && (
              <form onSubmit={handleAddWebhook} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  type="text"
                  required
                  value={webhookName}
                  onChange={(e) => setWebhookName(e.target.value)}
                  placeholder="Channel label (e.g. VIP Telegram)"
                  className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs min-h-[40px]"
                />
                <select
                  value={webhookPlatform}
                  onChange={(e) =>
                    setWebhookPlatform(e.target.value as 'telegram' | 'whatsapp' | 'discord' | 'custom_webhook')
                  }
                  className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs min-h-[40px]"
                >
                  <option value="telegram">Telegram Bot Relay</option>
                  <option value="whatsapp">WhatsApp Cloud Relay</option>
                  <option value="discord">Discord Webhook</option>
                  <option value="custom_webhook">Custom HTTPS Webhook</option>
                </select>
                <input
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://... (leave empty as placeholder)"
                  className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs min-h-[40px]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                >
                  Add Webhook Hook
                </button>
              </form>
            )}

            {devMonitor.webhooks.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No forwarding webhooks configured yet.</p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {devMonitor.webhooks.map((w) => (
                  <div key={w.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-[var(--text-primary)]">
                      {w.name} ({w.platform}) · {w.targetUrl || 'Placeholder (no URL)'}
                    </span>
                    {isDev && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/signals/dev/webhooks/${w.id}`, { method: 'DELETE' });
                          loadData();
                        }}
                        className="text-[var(--danger-text)] hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* NOTIFICATION DELIVERY LOG + RETRY BUTTON */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[var(--text-primary)]">Recent Push Deliveries & Failures</h3>
              {isDev && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRetryFailedQueue}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] min-h-[38px]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry All Failed Deliveries
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">Recipient</th>
                    <th className="py-2 pr-3">Notification</th>
                    <th className="py-2 pr-3">Channel</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Attempts</th>
                    <th className="py-2">Error / Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {devMonitor.deliveries.slice(0, 30).map((d) => (
                    <tr key={d.id}>
                      <td className="py-2 pr-3 font-medium text-[var(--text-primary)]">{d.userName}</td>
                      <td className="py-2 pr-3 text-[var(--text-secondary)]">{d.title}</td>
                      <td className="py-2 pr-3 font-mono">{d.channel}</td>
                      <td className="py-2 pr-3 font-mono uppercase">{d.status}</td>
                      <td className="py-2 pr-3 font-mono">
                        {d.attempts}/{d.maxAttempts}
                      </td>
                      <td className="py-2 text-[var(--text-muted)]">
                        {d.errorMessage || new Date(d.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* SIGNALS AUDIT TRAIL */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-[var(--text-primary)]">Signals & Alerts Audit Trail</h3>
            <div className="divide-y divide-[var(--border-subtle)] max-h-80 overflow-y-auto">
              {devMonitor.auditLogs.map((a) => (
                <div key={a.id} className="py-2 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                      {a.action} · {a.actorName}
                    </span>
                    <span className="text-[var(--text-muted)]">{new Date(a.createdAt).toLocaleString()}</span>
                  </div>
                  {a.reason && <p className="text-[var(--text-secondary)]">Reason: {a.reason}</p>}
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* RELEASE CONFIRMATION MODAL (Preview + Recipient Count + Hold-to-Confirm / 2nd Tap) */}
      {releasePreviewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                  Confirm Signal Release · {releasePreviewModal.signal.pair}
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Double-check entry, stop loss, and audience before broadcasting live.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopHoldToConfirm();
                  setReleasePreviewModal(null);
                }}
                aria-label="Close confirmation"
                className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] space-y-2 text-xs font-mono">
              <p className="text-sm font-bold text-[var(--text-primary)]">
                {releasePreviewModal.signal.direction} {releasePreviewModal.signal.pair} (
                {releasePreviewModal.signal.orderType.toUpperCase()})
              </p>
              <p>
                Entry: {releasePreviewModal.signal.entryPrice} · SL: {releasePreviewModal.signal.stopLoss} · TP1:{' '}
                {releasePreviewModal.signal.tp1}
              </p>
              <p className="text-[var(--accent-text)] font-bold">
                Recipients: {releasePreviewModal.recipientCount} eligible active account(s)
                {releasePreviewModal.testModeActive ? ' [TEST MODE: DEVELOPER ONLY]' : ''}
              </p>
              <p className="text-[var(--text-muted)]">
                Cancel window after release: {releasePreviewModal.cancelWindowSeconds} seconds before device pushes fire.
              </p>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={busy}
                onMouseDown={startHoldToConfirm}
                onMouseUp={stopHoldToConfirm}
                onMouseLeave={stopHoldToConfirm}
                onTouchStart={startHoldToConfirm}
                onTouchEnd={stopHoldToConfirm}
                className="relative w-full overflow-hidden py-3 px-4 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-bold min-h-[48px] select-none"
              >
                <span
                  className="absolute inset-y-0 left-0 bg-white/25 transition-all"
                  style={{ width: `${holdProgress}%` }}
                />
                <span className="relative z-10">
                  {busy
                    ? 'Releasing Signal...'
                    : holdProgress > 0
                      ? `Holding to Release (${holdProgress}%)...`
                      : 'Hold 1.2s to Release Signal'}
                </span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={executeConfirmedRelease}
                className="w-full py-2.5 px-4 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
              >
                Or Deliberate Second Tap to Confirm Release
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POST VISIBLE SIGNAL UPDATE MODAL */}
      {updateModalSignal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                Post Visible Update · {updateModalSignal.pair}
              </h3>
              <button type="button" onClick={() => setUpdateModalSignal(null)} className="text-[var(--text-muted)]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitUpdate} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Update Action</label>
                <select
                  value={updateType}
                  onChange={(e) => setUpdateType(e.target.value as SignalUpdateType)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm min-h-[42px]"
                >
                  <option value="move_sl">Move Stop Loss</option>
                  <option value="breakeven">Move to Breakeven</option>
                  <option value="partial_close">Close Partially</option>
                  <option value="close_now">Close Signal & Record Outcome</option>
                  <option value="cancel">Cancel Setup</option>
                </select>
              </div>

              {(updateType === 'move_sl' || updateType === 'breakeven') && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">New Stop Loss Price</label>
                  <input
                    type="text"
                    required
                    value={updateNewSl}
                    onChange={(e) => setUpdateNewSl(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono min-h-[42px]"
                  />
                </div>
              )}

              {updateType === 'partial_close' && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Partial Close %</label>
                  <input
                    type="number"
                    min="1"
                    max="99"
                    value={updatePartialPct}
                    onChange={(e) => setUpdatePartialPct(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-mono min-h-[42px]"
                  />
                </div>
              )}

              {updateType === 'close_now' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Final Status</label>
                    <select
                      value={updateFinalStatus}
                      onChange={(e) => setUpdateFinalStatus(e.target.value as 'tp_hit' | 'sl_hit' | 'closed_manually')}
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs min-h-[42px]"
                    >
                      <option value="tp_hit">Take Profit Hit</option>
                      <option value="sl_hit">Stop Loss Hit</option>
                      <option value="closed_manually">Closed Manually</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Result</label>
                    <select
                      value={updateOutcomeResult}
                      onChange={(e) => setUpdateOutcomeResult(e.target.value as 'win' | 'loss' | 'breakeven')}
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs min-h-[42px]"
                    >
                      <option value="win">Win</option>
                      <option value="loss">Loss</option>
                      <option value="breakeven">Breakeven</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Outcome Pips</label>
                    <input
                      type="number"
                      step="0.1"
                      value={updateOutcomePips}
                      onChange={(e) => setUpdateOutcomePips(e.target.value)}
                      placeholder="e.g. 42.5 or -25"
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono min-h-[42px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">R Multiple</label>
                    <input
                      type="number"
                      step="0.01"
                      value={updateOutcomeR}
                      onChange={(e) => setUpdateOutcomeR(e.target.value)}
                      placeholder="e.g. 1.8"
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono min-h-[42px]"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Member Notification Message *
                </label>
                <textarea
                  rows={2}
                  required
                  value={updateMessage}
                  onChange={(e) => setUpdateMessage(e.target.value)}
                  className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUpdateModalSignal(null)}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Post & Notify Audience
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SOFT DELETE AUDIT REASON MODAL */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl p-6 space-y-4">
            <div className="flex items-start gap-2.5 text-[var(--danger-text)]">
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-base font-bold text-[var(--text-primary)]">
                  Soft-Delete Signal · {deleteTarget.pair}
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-1">
                  Soft-deleting hides the signal from feeds while preserving database records. Your user ID and reason are written to the permanent audit log.
                </p>
              </div>
            </div>

            <form onSubmit={handleConfirmSoftDelete} className="space-y-3">
              <textarea
                rows={3}
                required
                minLength={5}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Explain why this signal is being removed (minimum 5 characters)..."
                className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium min-h-[40px]"
                >
                  Keep Signal
                </button>
                <button
                  type="submit"
                  disabled={busy || deleteReason.trim().length < 5}
                  className="px-4 py-2 rounded-lg bg-[var(--danger-text)] text-white text-xs font-semibold min-h-[40px]"
                >
                  Confirm Soft Delete
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
