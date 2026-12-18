import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileJson,
  Upload,
} from 'lucide-react';
import { apiFetch, createIdempotencyKey } from '../../lib/api';

type ImportMode = 'create_only' | 'update_drafts';

interface PreviewSummary {
  modules: number;
  lessons: number;
  charts: number;
  callouts: number;
  richTextBlocks: number;
  aiNotes: number;
  newItems: number;
  skipped: number;
  updatedDrafts: number;
}

interface PlannedLessonItem {
  moduleTitle: string;
  title: string;
  action: 'create' | 'skip_existing' | 'update_draft';
  message?: string;
}

interface PreviewResponse {
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary: PreviewSummary;
  lessons: PlannedLessonItem[];
  categories: string[];
}

interface ApplyResponse {
  ok: boolean;
  courseId: string;
  courseAction: 'create' | 'skip_existing';
  summary: PreviewSummary;
  lessons: PlannedLessonItem[];
}

interface CourseImportPanelProps {
  onNavigate: (tab: string) => void;
}

const MAX_PACKAGE_BYTES = 2 * 1024 * 1024;

function buildSamplePackageObject(): Record<string, unknown> {
  const baseCandles = [
    { o: 100.0, h: 101.4, l: 99.5, c: 101.0 },
    { o: 101.0, h: 102.2, l: 100.6, c: 101.9 },
    { o: 101.9, h: 102.8, l: 101.3, c: 102.4 },
    { o: 102.4, h: 103.5, l: 102.0, c: 103.1 },
    { o: 103.1, h: 103.6, l: 102.2, c: 102.6 },
    { o: 102.6, h: 103.0, l: 101.7, c: 102.0 },
    { o: 102.0, h: 102.5, l: 101.1, c: 101.4 },
    { o: 101.4, h: 101.9, l: 100.4, c: 100.8 },
    { o: 100.8, h: 101.3, l: 99.9, c: 100.3 },
    { o: 100.3, h: 101.6, l: 100.0, c: 101.3 },
    { o: 101.3, h: 102.5, l: 101.0, c: 102.1 },
    { o: 102.1, h: 103.4, l: 101.8, c: 103.0 },
    { o: 103.0, h: 104.2, l: 102.7, c: 103.8 },
    { o: 103.8, h: 104.5, l: 103.1, c: 103.4 },
    { o: 103.4, h: 104.9, l: 103.2, c: 104.6 },
    { o: 104.6, h: 105.7, l: 104.1, c: 105.3 },
    { o: 105.3, h: 106.1, l: 104.8, c: 105.9 },
    { o: 105.9, h: 106.8, l: 105.4, c: 106.4 },
  ];

  return {
    format: 'xvii-course-import',
    version: 1,
    course: {
      key: 'sample-placeholder-course-01',
      title: 'Sample Placeholder Course Title',
      description:
        'Sample placeholder overview text showing how external course packages are structured for draft import.',
      level: 'Beginner',
      categorySlug: 'forex-trading',
      estimatedDurationMinutes: 25,
      tags: ['sample', 'draft-preview'],
      language: 'English',
      freeForEveryone: false,
    },
    modules: [
      {
        key: 'sample-mod-01',
        title: 'Module 1: Placeholder Concepts',
        description: 'Sample module description with placeholder copy only.',
        lessons: [
          {
            key: 'sample-lesson-01',
            title: 'Sample Lesson: Reading a Basic Move',
            summary: 'Demonstrates rich_text, callout, candle_chart blocks, and optional private aiNotes.',
            estimatedMinutes: 12,
            isFreePreview: false,
            blocks: [
              {
                type: 'rich_text',
                title: 'Placeholder Section Heading',
                body:
                  '## Main Idea\n\nThis is placeholder **bold** text demonstrating supported formatting.\n\n### Checklist\n- First placeholder bullet item\n- Second placeholder bullet item',
              },
              {
                type: 'callout',
                variant: 'tip',
                title: 'Placeholder Study Tip',
                body: 'Always review each imported draft lesson carefully before publishing it to learners.',
              },
              {
                type: 'candle_chart',
                title: 'Sample Animated Candle Sequence',
                caption: 'Placeholder caption illustrating step-by-step candle progression.',
                description:
                  'A sample 18-candle sequence showing an initial rise, brief pullback toward 100.3, and upward continuation.',
                chart: {
                  candles: baseCandles,
                  annotations: [
                    { id: 'ann-zone', type: 'highlight', from: 7, to: 10 },
                    { id: 'ann-level', type: 'hline', price: 100.0, text: 'Sample floor' },
                    {
                      id: 'ann-label',
                      type: 'label',
                      candle: 9,
                      text: 'Turn point',
                      position: 'below',
                      anchor: 'bounce',
                    },
                  ],
                  steps: [
                    {
                      text: 'Step 1 reveals the initial climb across the first six placeholder candles.',
                      revealCandles: 6,
                      show: ['ann-level'],
                    },
                    {
                      text: 'Step 2 shows the pullback zone and turning candle near the floor.',
                      revealCandles: 11,
                      show: ['ann-level', 'ann-zone', 'ann-label'],
                    },
                    {
                      text: 'Step 3 reveals the full 18-candle continuation example.',
                      revealCandles: 18,
                      show: ['ann-level', 'ann-zone', 'ann-label'],
                    },
                  ],
                  challenge: {
                    prompt: 'Tap the lowest turning candle inside the highlighted zone.',
                    correctCandles: [9],
                  },
                },
              },
            ],
            aiNotes: {
              objectives: 'Sample objective: recognize the pullback sequence in this placeholder lesson.',
              teachingNotes: 'Sample private guidance for the AI Tutor, never shown directly as lesson text.',
              keyTerms: 'Placeholder term A, Placeholder term B',
              commonMistakes: 'Sample mistake: rushing before the full candle sequence finishes.',
            },
          },
        ],
      },
    ],
  };
}

export function CourseImportPanel({ onNavigate }: CourseImportPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [mode, setMode] = useState<ImportMode>('create_only');

  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const [clientError, setClientError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [checkedSignature, setCheckedSignature] = useState<string>('');
  const [applySuccess, setApplySuccess] = useState<ApplyResponse | null>(null);

  const currentSignature = useMemo(() => `${rawJson}::${mode}`, [rawJson, mode]);
  const isCheckCurrent =
    preview !== null &&
    preview.ok &&
    preview.errors.length === 0 &&
    checkedSignature === currentSignature;

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setClientError(null);
    setApplySuccess(null);

    if (!file.name.toLowerCase().endsWith('.json')) {
      setClientError('Please select a valid .json course package file.');
      e.target.value = '';
      return;
    }

    if (file.size > MAX_PACKAGE_BYTES) {
      setClientError('Selected file exceeds the 2 MB package limit.');
      e.target.value = '';
      return;
    }

    try {
      const text = await file.text();
      if (new TextEncoder().encode(text).length > MAX_PACKAGE_BYTES) {
        setClientError('Package text exceeds the 2 MB size limit.');
        return;
      }
      setFileName(file.name);
      setRawJson(text);
      setPreview(null);
      setCheckedSignature('');
    } catch {
      setClientError('Unable to read the selected JSON file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleDownloadSample = () => {
    const sample = buildSamplePackageObject();
    const text = JSON.stringify(sample, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xvii-sample-course-package.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const parsePackageInput = (): Record<string, unknown> | null => {
    const trimmed = rawJson.trim();
    if (!trimmed) {
      setClientError('Upload a .json file or paste course package JSON first.');
      return null;
    }
    const bytes = new TextEncoder().encode(trimmed).length;
    if (bytes > MAX_PACKAGE_BYTES) {
      setClientError('Course package exceeds the 2 MB limit.');
      return null;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setClientError('Top-level JSON value must be an object.');
        return null;
      }
      return parsed as Record<string, unknown>;
    } catch {
      setClientError('Invalid JSON syntax. Please check commas, quotes, and brackets.');
      return null;
    }
  };

  const handleCheckPackage = async () => {
    setClientError(null);
    setApplySuccess(null);
    const parsedPkg = parsePackageInput();
    if (!parsedPkg) return;

    setChecking(true);
    try {
      const res = await apiFetch<PreviewResponse>('/api/lessons/admin/import/preview', {
        method: 'POST',
        body: { package: parsedPkg, mode },
      });
      setPreview(res);
      setCheckedSignature(currentSignature);
    } catch (err) {
      setPreview(null);
      setCheckedSignature('');
      setClientError(err instanceof Error ? err.message : 'Unable to check course package.');
    } finally {
      setChecking(false);
    }
  };

  const handleConfirmApply = async () => {
    const parsedPkg = parsePackageInput();
    if (!parsedPkg) {
      setShowConfirmModal(false);
      return;
    }

    setApplying(true);
    setClientError(null);
    try {
      const res = await apiFetch<ApplyResponse>('/api/lessons/admin/import/apply', {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: { package: parsedPkg, mode },
      });
      setShowConfirmModal(false);
      setApplySuccess(res);
      setPreview(null);
      setCheckedSignature('');
    } catch (err) {
      setShowConfirmModal(false);
      setClientError(err instanceof Error ? err.message : 'Course import failed.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">Import a course package</h3>
            <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)]">
              Drafts Only · Developer
            </span>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            Validate and import external course JSON packages (max 2 MB, up to 12 modules and 60 lessons) as unpublished drafts. Published lessons are never overwritten.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadSample}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] transition-colors min-h-[44px] shrink-0"
        >
          <Download className="w-4 h-4" />
          Download sample package
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] transition-colors min-h-[44px]"
            >
              <Upload className="w-4 h-4 text-[var(--accent-text)]" />
              Choose .json file
            </button>
            {fileName && (
              <span className="text-xs font-mono text-[var(--text-secondary)] truncate max-w-[240px]">
                {fileName}
              </span>
            )}
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--text-secondary)]">Import mode</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setMode('create_only');
                  setApplySuccess(null);
                }}
                className={`text-left p-3 rounded-lg border text-xs transition-colors min-h-[44px] ${
                  mode === 'create_only'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="font-semibold">Create new items only</div>
                <div className="text-[11px] opacity-80 mt-0.5">Skips previously imported lessons.</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('update_drafts');
                  setApplySuccess(null);
                }}
                className={`text-left p-3 rounded-lg border text-xs transition-colors min-h-[44px] ${
                  mode === 'update_drafts'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="font-semibold">Also update my earlier draft lessons</div>
                <div className="text-[11px] opacity-80 mt-0.5">Updates matching drafts; skips published.</div>
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="course-import-json-input" className="block text-xs font-medium text-[var(--text-secondary)]">
            Or paste course package JSON
          </label>
          <textarea
            id="course-import-json-input"
            value={rawJson}
            onChange={(e) => {
              setRawJson(e.target.value);
              setApplySuccess(null);
              if (clientError) setClientError(null);
            }}
            rows={7}
            placeholder='{"format": "xvii-course-import", "version": 1, ...}'
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={checking || applying}
          onClick={handleCheckPackage}
          className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] transition-colors min-h-[44px] disabled:opacity-50"
        >
          {checking ? 'Checking package...' : 'Check package'}
        </button>

        <button
          type="button"
          disabled={!isCheckCurrent || checking || applying}
          onClick={() => setShowConfirmModal(true)}
          className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] transition-colors min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {applying ? 'Importing drafts...' : 'Import as drafts'}
        </button>

        {!isCheckCurrent && rawJson.trim().length > 0 && (
          <span className="text-xs text-[var(--text-muted)]">
            Run Check package with the current JSON & mode to enable Import as drafts.
          </span>
        )}
      </div>

      {clientError && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{clientError}</span>
        </div>
      )}

      {preview && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {preview.ok ? (
                <CheckCircle2 className="w-4 h-4 text-[var(--accent-text)]" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[var(--danger-text)]" />
              )}
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                {preview.ok ? 'Package passed validation — ready to import as drafts' : 'Validation found issues'}
              </span>
            </div>
            <span className="text-xs font-mono text-[var(--text-muted)]">
              Dry-run check · Nothing saved yet
            </span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2 text-center">
            {[
              ['Modules', preview.summary.modules],
              ['Lessons', preview.summary.lessons],
              ['Charts', preview.summary.charts],
              ['Callouts', preview.summary.callouts],
              ['Rich text', preview.summary.richTextBlocks],
              ['AI notes', preview.summary.aiNotes],
              ['New', preview.summary.newItems],
              ['Update', preview.summary.updatedDrafts],
              ['Skipped', preview.summary.skipped],
            ].map(([label, val]) => (
              <div key={String(label)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2">
                <div className="text-sm font-bold font-mono text-[var(--text-primary)]">{val}</div>
                <div className="text-[10px] text-[var(--text-muted)]">{label}</div>
              </div>
            ))}
          </div>

          {preview.warnings.length > 0 && (
            <div className="p-3 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs space-y-1">
              {preview.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          )}

          {preview.errors.length > 0 && (
            <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs space-y-1.5">
              <div className="font-semibold">Fix these errors before importing:</div>
              <ul className="list-disc pl-4 space-y-1 max-h-48 overflow-y-auto font-mono text-[11px]">
                {preview.errors.map((errMsg, idx) => (
                  <li key={idx}>{errMsg}</li>
                ))}
              </ul>
              {preview.categories.length > 0 && (
                <div className="pt-1 font-sans">
                  Available category slugs: <span className="font-mono">{preview.categories.join(', ')}</span>
                </div>
              )}
            </div>
          )}

          {preview.lessons.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                Lesson plan ({preview.lessons.length})
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {preview.lessons.map((item, idx) => (
                  <div key={idx} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="text-[var(--text-muted)]">{item.moduleTitle} / </span>
                      <span className="font-medium text-[var(--text-primary)]">{item.title}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {item.message && <span className="text-[11px] text-[var(--text-muted)]">{item.message}</span>}
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border ${
                          item.action === 'create'
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                            : item.action === 'update_draft'
                              ? 'bg-[var(--warning-bg)] border-[var(--warning-border)] text-[var(--warning-text)]'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                        }`}
                      >
                        {item.action === 'create' ? 'New' : item.action === 'update_draft' ? 'Update' : 'Skipped'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {applySuccess && (
        <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-[var(--accent-text)] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  Course package imported as drafts
                </div>
                <div className="text-xs text-[var(--text-secondary)]">
                  Created {applySuccess.summary.newItems} item(s), updated {applySuccess.summary.updatedDrafts} draft(s), skipped {applySuccess.summary.skipped}. Review and publish lessons in Lessons Management.
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onNavigate('lessons_cms')}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] transition-colors min-h-[44px] shrink-0"
            >
              <span>Open Lessons Management</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {showConfirmModal && preview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="course-import-confirm-title"
        >
          <div className="bg-[var(--bg-surface)] w-full max-w-md rounded-xl border border-[var(--border-subtle)] p-6 space-y-4">
            <h3 id="course-import-confirm-title" className="font-display text-lg font-bold text-[var(--text-primary)]">
              Import course package as drafts?
            </h3>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              This will create <strong>{preview.summary.newItems}</strong> new draft item(s)
              {preview.summary.updatedDrafts > 0
                ? `, update ${preview.summary.updatedDrafts} existing draft lesson(s)`
                : ''}
              {preview.summary.skipped > 0 ? `, and skip ${preview.summary.skipped} existing item(s)` : ''}.
              Everything stays in <strong>draft</strong> status until you publish it manually.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={applying}
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applying}
                onClick={handleConfirmApply}
                className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[40px] disabled:opacity-50"
              >
                {applying ? 'Importing...' : 'Confirm & Import Drafts'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
