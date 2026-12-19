import { useMemo, useState } from 'react';
import { Calculator, Check, Copy, TrendingDown, TrendingUp, X, ShieldAlert } from 'lucide-react';

interface InstrumentPreset {
  symbol: string;
  label: string;
  pipSize: number;
  pipValuePerLot: number; // USD per 1.00 standard lot per pip/point
  unitLabel: string;
  defaultEntry: string;
  defaultSl: string;
  defaultTp: string;
}

const INSTRUMENTS: InstrumentPreset[] = [
  { symbol: 'EUR/USD', label: 'EUR/USD', pipSize: 0.0001, pipValuePerLot: 10, unitLabel: 'pips', defaultEntry: '1.0850', defaultSl: '1.0820', defaultTp: '1.0925' },
  { symbol: 'GBP/USD', label: 'GBP/USD', pipSize: 0.0001, pipValuePerLot: 10, unitLabel: 'pips', defaultEntry: '1.2680', defaultSl: '1.2640', defaultTp: '1.2780' },
  { symbol: 'USD/JPY', label: 'USD/JPY', pipSize: 0.01, pipValuePerLot: 6.7, unitLabel: 'pips', defaultEntry: '154.20', defaultSl: '153.70', defaultTp: '155.45' },
  { symbol: 'XAU/USD', label: 'XAU/USD (Gold)', pipSize: 0.1, pipValuePerLot: 10, unitLabel: 'pips', defaultEntry: '2645.0', defaultSl: '2635.0', defaultTp: '2670.0' },
  { symbol: 'US30', label: 'US30 (Dow)', pipSize: 1, pipValuePerLot: 1, unitLabel: 'pts', defaultEntry: '43500', defaultSl: '43420', defaultTp: '43700' },
  { symbol: 'NAS100', label: 'NAS100', pipSize: 1, pipValuePerLot: 1, unitLabel: 'pts', defaultEntry: '21200', defaultSl: '21140', defaultTp: '21360' },
  { symbol: 'BTC/USD', label: 'BTC/USD', pipSize: 1, pipValuePerLot: 1, unitLabel: 'pts', defaultEntry: '94500', defaultSl: '93500', defaultTp: '97500' },
];

interface RiskCalculatorDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function RiskCalculatorDrawer({ open, onClose }: RiskCalculatorDrawerProps) {
  const [symbol, setSymbol] = useState('XAU/USD');
  const [direction, setDirection] = useState<'LONG' | 'SHORT'>('LONG');
  const [balance, setBalance] = useState('1000');
  const [riskPct, setRiskPct] = useState('1.0');
  const [entry, setEntry] = useState('2645.0');
  const [stopLoss, setStopLoss] = useState('2635.0');
  const [takeProfit, setTakeProfit] = useState('2670.0');
  const [copied, setCopied] = useState(false);

  const preset = INSTRUMENTS.find((i) => i.symbol === symbol) || INSTRUMENTS[0];

  const handleSelectInstrument = (nextSymbol: string) => {
    setSymbol(nextSymbol);
    const p = INSTRUMENTS.find((i) => i.symbol === nextSymbol);
    if (p) {
      setEntry(p.defaultEntry);
      setStopLoss(p.defaultSl);
      setTakeProfit(p.defaultTp);
      setDirection('LONG');
    }
  };

  const calc = useMemo(() => {
    const bal = parseFloat(balance);
    const pct = parseFloat(riskPct);
    const en = parseFloat(entry);
    const sl = parseFloat(stopLoss);
    const tp = parseFloat(takeProfit);

    if (!Number.isFinite(bal) || bal <= 0 || !Number.isFinite(pct) || pct <= 0 || !Number.isFinite(en) || !Number.isFinite(sl)) {
      return { valid: false, reason: 'Enter valid positive balance, risk %, entry, and stop loss.' };
    }

    const slDistanceRaw = direction === 'LONG' ? en - sl : sl - en;
    if (slDistanceRaw <= 0) {
      return {
        valid: false,
        reason: direction === 'LONG' ? 'For a LONG setup, Stop Loss must be below Entry.' : 'For a SHORT setup, Stop Loss must be above Entry.',
      };
    }

    const slPips = slDistanceRaw / preset.pipSize;
    const riskUsd = bal * (pct / 100);
    const lots = riskUsd / (slPips * preset.pipValuePerLot);

    const hasTp = Number.isFinite(tp);
    const tpDistanceRaw = hasTp ? (direction === 'LONG' ? tp - en : en - tp) : 0;
    const tpValid = hasTp && tpDistanceRaw > 0;
    const tpPips = tpValid ? tpDistanceRaw / preset.pipSize : 0;
    const rr = tpValid ? tpPips / slPips : 0;
    const rewardUsd = tpValid ? riskUsd * rr : 0;

    return {
      valid: true,
      riskUsd,
      rewardUsd,
      slPips,
      tpPips,
      tpValid,
      rr,
      lots,
      units: Math.round(lots * 100_000),
      highRiskWarning: pct > 3,
    };
  }, [balance, riskPct, entry, stopLoss, takeProfit, direction, preset]);

  const handleCopySetup = async () => {
    if (!calc.valid) return;
    const lines = [
      `XVII DESK SETUP · ${symbol} (${direction})`,
      `Entry: ${entry} | SL: ${stopLoss} (${calc.slPips?.toFixed(1)} ${preset.unitLabel})`,
      calc.tpValid ? `TP: ${takeProfit} (${calc.tpPips?.toFixed(1)} ${preset.unitLabel}) | R:R 1:${calc.rr?.toFixed(2)}` : `TP: Open`,
      `Risk: ${riskPct}% ($${calc.riskUsd?.toFixed(2)}) | Size: ${calc.lots?.toFixed(2)} lots`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API fallback ignored cleanly
    }
  };

  if (!open) return null;

  const riskShare = calc.valid && calc.tpValid && calc.rr ? (1 / (1 + calc.rr)) * 100 : 50;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Risk and Position Size Calculator"
        onClick={(e) => e.stopPropagation()}
        className="xvii-animate-drawer w-full max-w-md h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-[var(--shadow-elevated)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--gold-soft)] border border-[var(--gold-border)] flex items-center justify-center text-[var(--gold-text)]">
              <Calculator className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-editorial text-xl font-semibold text-[var(--text-primary)] leading-tight">
                Risk &amp; Lot Calculator
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">Institutional position sizing before execution</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close risk calculator"
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Instrument & Direction */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                Instrument
              </label>
              <select
                value={symbol}
                onChange={(e) => handleSelectInstrument(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              >
                {INSTRUMENTS.map((i) => (
                  <option key={i.symbol} value={i.symbol}>
                    {i.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                Direction
              </label>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] h-10">
                <button
                  type="button"
                  onClick={() => setDirection('LONG')}
                  className={`xvii-tactile rounded-md text-xs font-semibold flex items-center justify-center gap-1 ${
                    direction === 'LONG'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  Long
                </button>
                <button
                  type="button"
                  onClick={() => setDirection('SHORT')}
                  className={`xvii-tactile rounded-md text-xs font-semibold flex items-center justify-center gap-1 ${
                    direction === 'SHORT'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <TrendingDown className="w-3.5 h-3.5" />
                  Short
                </button>
              </div>
            </div>
          </div>

          {/* Account & Risk % */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                Account Balance ($)
              </label>
              <input
                type="number"
                min="1"
                step="any"
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                Risk Per Trade (%)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min="0.1"
                  max="25"
                  step="0.25"
                  value={riskPct}
                  onChange={(e) => setRiskPct(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
                />
              </div>
              <div className="flex items-center gap-1 mt-1.5">
                {['0.5', '1.0', '1.5', '2.0'].map((presetRisk) => (
                  <button
                    key={presetRisk}
                    type="button"
                    onClick={() => setRiskPct(presetRisk)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-medium border transition-colors ${
                      riskPct === presetRisk
                        ? 'bg-[var(--gold-soft)] border-[var(--gold-border)] text-[var(--gold-text)]'
                        : 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {presetRisk}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Entry / SL / TP */}
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                Entry
              </label>
              <input
                type="number"
                step="any"
                value={entry}
                onChange={(e) => setEntry(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-sm focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--danger-text)] mb-1.5">
                Stop Loss
              </label>
              <input
                type="number"
                step="any"
                value={stopLoss}
                onChange={(e) => setStopLoss(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--danger-border)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider font-semibold text-[var(--accent-text)] mb-1.5">
                Take Profit
              </label>
              <input
                type="number"
                step="any"
                value={takeProfit}
                onChange={(e) => setTakeProfit(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--accent-border)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {/* Results Card */}
          {!calc.valid ? (
            <div className="p-4 rounded-xl bg-[var(--danger-bg)] border border-[var(--danger-border)] text-xs text-[var(--danger-text)]">
              {calc.reason}
            </div>
          ) : (
            <div className="rounded-xl bg-[var(--bg-surface-muted)]/70 border border-[var(--gold-border)] p-4 space-y-4">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                    Recommended Size
                  </p>
                  <p className="font-mono text-3xl font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                    {calc.lots!.toFixed(2)}{' '}
                    <span className="text-sm font-normal text-[var(--text-muted)]">lots</span>
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                    Risk : Reward
                  </p>
                  <p className="font-mono text-2xl font-bold text-[var(--gold-text)] tabular-nums mt-0.5">
                    {calc.tpValid ? `1 : ${calc.rr!.toFixed(2)}` : '—'}
                  </p>
                </div>
              </div>

              {/* Visual R:R Bar */}
              {calc.tpValid && (
                <div className="space-y-1.5">
                  <div className="h-2 rounded-full overflow-hidden flex bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    <div className="bg-rose-500 h-full transition-all duration-300" style={{ width: `${riskShare}%` }} />
                    <div className="bg-emerald-500 h-full transition-all duration-300 flex-1" />
                  </div>
                  <div className="flex justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    <span>Risk: -${calc.riskUsd!.toFixed(2)} ({calc.slPips!.toFixed(1)} {preset.unitLabel})</span>
                    <span>Reward: +${calc.rewardUsd!.toFixed(2)} ({calc.tpPips!.toFixed(1)} {preset.unitLabel})</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[var(--border-subtle)] text-xs">
                <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Capital At Risk</p>
                  <p className="font-mono font-semibold text-sm text-[var(--danger-text)] tabular-nums mt-0.5">
                    ${calc.riskUsd!.toFixed(2)}
                  </p>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Est. Units</p>
                  <p className="font-mono font-semibold text-sm text-[var(--text-primary)] tabular-nums mt-0.5">
                    {calc.units!.toLocaleString()}
                  </p>
                </div>
              </div>

              {calc.highRiskWarning && (
                <div className="p-2.5 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] flex items-start gap-2 text-xs text-[var(--warning-text)]">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Risk exceeds 3% per trade. Institutional desks typically cap single-trade exposure at 0.5% – 2.0%.</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2.5">
          <button
            type="button"
            disabled={!calc.valid}
            onClick={handleCopySetup}
            className="xvii-tactile flex-1 h-11 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--text-on-accent)] text-sm font-medium flex items-center justify-center gap-2"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Setup Copied for XVII Chat' : 'Copy Setup for XVII Room'}</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
