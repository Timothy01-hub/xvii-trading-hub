import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Flag,
  GripVertical,
  History,
  Layers,
  Lock,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { CANDLE_CHART_PRESETS } from '../../lib/candlePresets';
import { RichTextBlocks } from '../RichTextBlocks';
import { CalloutBlock } from '../CalloutBlock';
import { CandleChartBlock } from '../CandleChartBlock';
import type {
  AdminCourseDetailResponse,
  AdminCourseListItem,
  AdminLessonQuizQuestion,
  AdminLessonRecord,
  CalloutVariant,
  CandleChartSpec,
  ContentReportRecord,
  ContentStatus,
  CourseLevel,
  LessonAnalyticsRow,
  LessonBlockItem,
  LessonBlockType,
  LessonCategoryRecord,
  QuizQuestionType,
  UserProfile,
} from '../../types/foundation';

interface LessonsManagementPanelProps {
  currentUser: UserProfile;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read selected file.'));
    reader.readAsDataURL(file);
  });
}

export function LessonsManagementPanel({ currentUser }: LessonsManagementPanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const canCreate = isDev || currentUser.permissions.includes('lessons.create');
  const canEdit = isDev || currentUser.permissions.includes('lessons.edit');
  const canPublish = isDev || currentUser.permissions.includes('lessons.publish');
  const canDelete = isDev || currentUser.permissions.includes('lessons.delete');
  const canAnalytics = isDev || currentUser.permissions.includes('lessons.analytics');
  const canReports = isDev || currentUser.permissions.includes('lessons.reports');

  const [subTab, setSubTab] = useState<'courses' | 'analytics' | 'reports' | 'trash'>(
    canCreate || canEdit || canPublish ? 'courses' : canAnalytics ? 'analytics' : 'reports'
  );

  const [categories, setCategories] = useState<LessonCategoryRecord[]>([]);
  const [courses, setCourses] = useState<AdminCourseListItem[]>([]);
  const [reports, setReports] = useState<ContentReportRecord[]>([]);
  const [deletedLessons, setDeletedLessons] = useState<Array<{ id: string; title: string; courseTitle: string; deletedAt: string }>>([]);
  const [videoProviderName, setVideoProviderName] = useState<string>('cloudflare_stream');
  const [analytics, setAnalytics] = useState<LessonAnalyticsRow[]>([]);

  // New Category & Course state
  const [newCatName, setNewCatName] = useState('');
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseDesc, setNewCourseDesc] = useState('');
  const [newCourseCatId, setNewCourseCatId] = useState('');
  const [newCourseLevel, setNewCourseLevel] = useState<CourseLevel>('Beginner');

  // Selected Course Editor state
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [courseDetail, setCourseDetail] = useState<AdminCourseDetailResponse | null>(null);
  const [cTitle, setCTitle] = useState('');
  const [cDesc, setCDesc] = useState('');
  const [cCatId, setCCatId] = useState('');
  const [cCover, setCCover] = useState('');
  const [cLevel, setCLevel] = useState<CourseLevel>('Beginner');
  const [cDuration, setCDuration] = useState(60);
  const [cLang, setCLang] = useState('English');
  const [cTags, setCTags] = useState('');
  const [cPlans, setCPlans] = useState<string[]>(['standard', 'premium']);
  const [cTrading, setCTrading] = useState(true);
  const [cScheduledAt, setCScheduledAt] = useState('');
  const [cCustomFieldsJson, setCCustomFieldsJson] = useState('{}');

  // Module creation & drag-and-drop
  const [newModTitle, setNewModTitle] = useState('');
  const [newModDesc, setNewModDesc] = useState('');
  const [newLessonTitleByMod, setNewLessonTitleByMod] = useState<Record<string, string>>({});
  const [draggedModId, setDraggedModId] = useState<string | null>(null);
  const [draggedLesson, setDraggedLesson] = useState<{ id: string; moduleId: string } | null>(null);

  // Selected Lesson & Quiz Editor state
  const [editingLesson, setEditingLesson] = useState<AdminLessonRecord | null>(null);
  const [lTitle, setLTitle] = useState('');
  const [lSummary, setLSummary] = useState('');
  const [lMinutes, setLMinutes] = useState(10);
  const [lStatus, setLStatus] = useState<ContentStatus>('draft');
  const [lFreePreview, setLFreePreview] = useState(false);
  const [lTrading, setLTrading] = useState(true);
  const [lChangeNote, setLChangeNote] = useState('');
  const [lCustomFieldsJson, setLCustomFieldsJson] = useState('{}');
  const [lBlocks, setLBlocks] = useState<LessonBlockItem[]>([]);
  const [localDraftNotice, setLocalDraftNotice] = useState<string | null>(null);

  // Quiz editor inside lesson
  const [qTitle, setQTitle] = useState('Lesson Checkpoint Quiz');
  const [qPassMark, setQPassMark] = useState(70);
  const [qMaxAttempts, setQMaxAttempts] = useState<string>('');
  const [qQuestions, setQQuestions] = useState<AdminLessonQuizQuestion[]>([]);

  // Private AI Tutor notes editor (lessons.edit only; never shown to members)
  const [aiNotesOpen, setAiNotesOpen] = useState(false);
  const [aiNotesLoading, setAiNotesLoading] = useState(false);
  const [aiNotesSaving, setAiNotesSaving] = useState(false);
  const [aiObjectives, setAiObjectives] = useState('');
  const [aiTeachingNotes, setAiTeachingNotes] = useState('');
  const [aiKeyTerms, setAiKeyTerms] = useState('');
  const [aiCommonMistakes, setAiCommonMistakes] = useState('');
  const [aiNotesUpdatedAt, setAiNotesUpdatedAt] = useState<string | null>(null);
  const [aiNotesSuccess, setAiNotesSuccess] = useState<string | null>(null);
  const [aiNotesError, setAiNotesError] = useState<string | null>(null);
  const [aiNotesByLesson, setAiNotesByLesson] = useState<Record<string, boolean>>({});
  const activeLessonIdRef = useRef<string | null>(null);

  // Media upload & preview state
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [previewMemberOpen, setPreviewMemberOpen] = useState(false);
  const [reportResolution, setReportResolution] = useState<Record<string, string>>({});
  const [chartJsonDrafts, setChartJsonDrafts] = useState<Record<string, string>>({});
  const [chartJsonErrors, setChartJsonErrors] = useState<Record<string, string>>({});
  const [selectedPresetByBlock, setSelectedPresetByBlock] = useState<Record<string, string>>({});
  const [inlineChartPreview, setInlineChartPreview] = useState<Record<string, boolean>>({});
  const [advancedChartJsonOpen, setAdvancedChartJsonOpen] = useState<Record<string, boolean>>({});

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setError(null);
    try {
      const [catRes, ovRes] = await Promise.all([
        apiFetch<{ categories: LessonCategoryRecord[] }>('/api/lessons/categories'),
        apiFetch<{
          courses: AdminCourseListItem[];
          reports: ContentReportRecord[];
          deletedLessons: Array<{ id: string; title: string; courseTitle: string; deletedAt: string }>;
          videoProviderConfig: { activeProvider: string };
        }>('/api/lessons/admin/overview'),
      ]);
      setCategories(catRes.categories);
      setCourses(ovRes.courses);
      setReports(ovRes.reports);
      setDeletedLessons(ovRes.deletedLessons);
      setVideoProviderName(ovRes.videoProviderConfig?.activeProvider || 'cloudflare_stream');
      if (!newCourseCatId && catRes.categories[0]) {
        setNewCourseCatId(catRes.categories[0].id);
      }

      if (canAnalytics) {
        const anRes = await apiFetch<{ analytics: LessonAnalyticsRow[] }>('/api/lessons/admin/analytics');
        setAnalytics(anRes.analytics);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load content management data.');
    }
  }, [canAnalytics, newCourseCatId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const loadCourseBuilder = useCallback(async (courseId: string) => {
    setError(null);
    setEditingCourseId(courseId);
    try {
      const detail = await apiFetch<AdminCourseDetailResponse>(`/api/lessons/admin/courses/${encodeURIComponent(courseId)}`);
      setCourseDetail(detail);
      const nextNotesMap: Record<string, boolean> = {};
      for (const m of detail.modules) {
        for (const l of m.lessons) {
          const withFlag = l as AdminLessonRecord & { hasAiNotes?: boolean };
          if (typeof withFlag.hasAiNotes === 'boolean') {
            nextNotesMap[l.id] = withFlag.hasAiNotes;
          }
        }
      }
      setAiNotesByLesson(nextNotesMap);
      setCTitle(detail.course.title);
      setCDesc(detail.course.description);
      setCCatId(detail.course.categoryId);
      setCCover(detail.course.coverImageUrl || '');
      setCLevel(detail.course.level);
      setCDuration(detail.course.estimatedDurationMinutes);
      setCLang(detail.course.language);
      setCTags(detail.course.tags.join(', '));
      setCPlans(detail.course.allowedPlanSlugs);
      setCTrading(detail.course.isTradingRelated);
      setCScheduledAt(detail.course.scheduledAt ? detail.course.scheduledAt.slice(0, 16) : '');
      setCCustomFieldsJson(JSON.stringify(detail.course.customFields || {}, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open course builder.');
    }
  }, []);

  const loadLessonAiNotes = useCallback(
    async (lessonId: string) => {
      if (!canEdit) return;
      setAiNotesLoading(true);
      setAiNotesError(null);
      setAiNotesSuccess(null);
      try {
        const res = await apiFetch<{
          lessonId: string;
          objectives: string;
          teachingNotes: string;
          keyTerms: string;
          commonMistakes: string;
          updatedAt: string | null;
        }>(`/api/lessons/${encodeURIComponent(lessonId)}/ai-notes`);
        if (activeLessonIdRef.current !== lessonId) return;
        setAiObjectives(res.objectives || '');
        setAiTeachingNotes(res.teachingNotes || '');
        setAiKeyTerms(res.keyTerms || '');
        setAiCommonMistakes(res.commonMistakes || '');
        setAiNotesUpdatedAt(res.updatedAt || null);
        const hasAny =
          Boolean(res.objectives?.trim()) ||
          Boolean(res.teachingNotes?.trim()) ||
          Boolean(res.keyTerms?.trim()) ||
          Boolean(res.commonMistakes?.trim());
        setAiNotesByLesson((prev) => ({ ...prev, [lessonId]: hasAny }));
      } catch (err) {
        if (activeLessonIdRef.current !== lessonId) return;
        setAiNotesError(err instanceof Error ? err.message : 'Unable to load AI tutor notes.');
      } finally {
        if (activeLessonIdRef.current === lessonId) {
          setAiNotesLoading(false);
        }
      }
    },
    [canEdit]
  );

  const handleSaveAiNotes = async () => {
    if (!editingLesson || !canEdit) return;
    const targetLessonId = editingLesson.id;
    setAiNotesSaving(true);
    setAiNotesError(null);
    setAiNotesSuccess(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        lessonId: string;
        objectives: string;
        teachingNotes: string;
        keyTerms: string;
        commonMistakes: string;
        updatedAt: string | null;
        hasAiNotes: boolean;
      }>(`/api/lessons/${encodeURIComponent(targetLessonId)}/ai-notes`, {
        method: 'PUT',
        body: {
          objectives: aiObjectives,
          teachingNotes: aiTeachingNotes,
          keyTerms: aiKeyTerms,
          commonMistakes: aiCommonMistakes,
        },
      });
      setAiNotesByLesson((prev) => ({ ...prev, [targetLessonId]: Boolean(res.hasAiNotes) }));
      if (activeLessonIdRef.current !== targetLessonId) return;
      setAiObjectives(res.objectives);
      setAiTeachingNotes(res.teachingNotes);
      setAiKeyTerms(res.keyTerms);
      setAiCommonMistakes(res.commonMistakes);
      setAiNotesUpdatedAt(res.updatedAt);
      setAiNotesSuccess('Private AI Tutor notes saved.');
    } catch (err) {
      if (activeLessonIdRef.current !== targetLessonId) return;
      setAiNotesError(err instanceof Error ? err.message : 'Unable to save AI tutor notes.');
    } finally {
      setAiNotesSaving(false);
    }
  };

  const openLessonEditor = (lesson: AdminLessonRecord) => {
    activeLessonIdRef.current = lesson.id;
    setEditingLesson(lesson);
    const draftRaw = localStorage.getItem(`xvii_cms_lesson_draft_${lesson.id}`);
    if (draftRaw) {
      try {
        const draft = JSON.parse(draftRaw) as {
          title: string;
          summary: string;
          estimatedMinutes: number;
          blocks: LessonBlockItem[];
          savedAt: string;
        };
        setLTitle(draft.title);
        setLSummary(draft.summary);
        setLMinutes(draft.estimatedMinutes);
        setLBlocks(draft.blocks);
        setLocalDraftNotice(`Restored unsaved local editor draft from ${new Date(draft.savedAt).toLocaleTimeString()}`);
      } catch {
        setLTitle(lesson.title);
        setLSummary(lesson.summary);
        setLMinutes(lesson.estimatedMinutes);
        setLBlocks(lesson.blocks);
        setLocalDraftNotice(null);
      }
    } else {
      setLTitle(lesson.title);
      setLSummary(lesson.summary);
      setLMinutes(lesson.estimatedMinutes);
      setLBlocks(lesson.blocks);
      setLocalDraftNotice(null);
    }

    setLStatus(lesson.status);
    setLFreePreview(lesson.isFreePreview);
    setLTrading(lesson.isTradingRelated);
    setLChangeNote('');
    setLCustomFieldsJson(JSON.stringify(lesson.customFields || {}, null, 2));

    if (lesson.quiz) {
      setQTitle(lesson.quiz.title);
      setQPassMark(lesson.quiz.passMarkPercent);
      setQMaxAttempts(lesson.quiz.maxAttempts !== null ? String(lesson.quiz.maxAttempts) : '');
      setQQuestions(lesson.quiz.questions);
    } else {
      setQTitle(`${lesson.title} Quiz`);
      setQPassMark(70);
      setQMaxAttempts('');
      setQQuestions([]);
    }

    setAiNotesOpen(false);
    setAiObjectives('');
    setAiTeachingNotes('');
    setAiKeyTerms('');
    setAiCommonMistakes('');
    setAiNotesUpdatedAt(null);
    setAiNotesSuccess(null);
    setAiNotesError(null);

    const activeBlocks = (draftRaw ? (() => {
      try {
        return (JSON.parse(draftRaw) as { blocks?: LessonBlockItem[] }).blocks || lesson.blocks;
      } catch {
        return lesson.blocks;
      }
    })() : lesson.blocks);
    const initialDrafts: Record<string, string> = {};
    for (const blk of activeBlocks) {
      if (blk.type === 'candle_chart') {
        initialDrafts[blk.id] = JSON.stringify(blk.chart || CANDLE_CHART_PRESETS[0].chart, null, 2);
      }
    }
    setChartJsonDrafts(initialDrafts);
    setChartJsonErrors({});
    setSelectedPresetByBlock({});
    setInlineChartPreview({});
    setAdvancedChartJsonOpen({});

    if (canEdit) {
      void loadLessonAiNotes(lesson.id);
    }
  };

  // Autosave editor drafts locally on change so dropped connection loses nothing
  useEffect(() => {
    if (!editingLesson) return;
    localStorage.setItem(
      `xvii_cms_lesson_draft_${editingLesson.id}`,
      JSON.stringify({
        title: lTitle,
        summary: lSummary,
        estimatedMinutes: lMinutes,
        blocks: lBlocks,
        savedAt: new Date().toISOString(),
      })
    );
  }, [editingLesson?.id, lTitle, lSummary, lMinutes, lBlocks]);

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/lessons/categories', { method: 'POST', body: { name: newCatName.trim() } });
      setNewCatName('');
      setMessage('Category created.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create category.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ id: string }>('/api/lessons/admin/courses', {
        method: 'POST',
        body: {
          title: newCourseTitle.trim(),
          description: newCourseDesc.trim(),
          categoryId: newCourseCatId,
          level: newCourseLevel,
        },
      });
      setNewCourseTitle('');
      setNewCourseDesc('');
      setMessage('Draft course created. Opening builder...');
      await loadOverview();
      await loadCourseBuilder(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create course.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCourse = async (nextStatus?: ContentStatus) => {
    if (!courseDetail) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      let parsedCustom: Record<string, unknown> = {};
      try {
        parsedCustom = JSON.parse(cCustomFieldsJson || '{}');
      } catch {
        throw new Error('Custom Fields must be valid JSON.');
      }
      const statusToSend = nextStatus || courseDetail.course.status;
      await apiFetch(`/api/lessons/admin/courses/${encodeURIComponent(courseDetail.course.id)}`, {
        method: 'PUT',
        body: {
          title: cTitle.trim(),
          description: cDesc.trim(),
          categoryId: cCatId,
          coverImageUrl: cCover.trim(),
          level: cLevel,
          estimatedDurationMinutes: Number(cDuration),
          language: cLang.trim(),
          tags: cTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          allowedPlanSlugs: cPlans,
          isTradingRelated: cTrading,
          status: statusToSend,
          scheduledAt: statusToSend === 'scheduled' && cScheduledAt ? new Date(cScheduledAt).toISOString() : null,
          customFields: parsedCustom,
        },
      });
      setMessage(`Course saved (${statusToSend}).`);
      await loadCourseBuilder(courseDetail.course.id);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save course settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicateCourse = async (courseId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/lessons/admin/courses/${encodeURIComponent(courseId)}/duplicate`, { method: 'POST' });
      setMessage('Course duplicated as a new draft.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to duplicate course.');
    } finally {
      setBusy(false);
    }
  };

  const handleSoftDeleteCourse = async (courseId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/lessons/admin/courses/${encodeURIComponent(courseId)}`, { method: 'DELETE' });
      setMessage('Course moved to soft-deleted trash.');
      if (editingCourseId === courseId) {
        setEditingCourseId(null);
        setCourseDetail(null);
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete course.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseDetail || !newModTitle.trim()) return;
    setBusy(true);
    try {
      await apiFetch('/api/lessons/admin/modules', {
        method: 'POST',
        body: { courseId: courseDetail.course.id, title: newModTitle.trim(), description: newModDesc.trim() },
      });
      setNewModTitle('');
      setNewModDesc('');
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add module.');
    } finally {
      setBusy(false);
    }
  };

  const persistModuleOrder = async (orderedIds: string[]) => {
    if (!courseDetail) return;
    try {
      await apiFetch('/api/lessons/admin/modules/reorder', {
        method: 'POST',
        body: { orderedIds },
      });
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reorder modules.');
    }
  };

  const moveModule = (index: number, delta: -1 | 1) => {
    if (!courseDetail) return;
    const mods = [...courseDetail.modules];
    const target = index + delta;
    if (target < 0 || target >= mods.length) return;
    [mods[index], mods[target]] = [mods[target], mods[index]];
    persistModuleOrder(mods.map((m) => m.id));
  };

  const handleCreateLesson = async (moduleId: string) => {
    if (!courseDetail) return;
    const title = (newLessonTitleByMod[moduleId] || '').trim();
    if (!title) return;
    setBusy(true);
    try {
      await apiFetch('/api/lessons/admin/lessons', {
        method: 'POST',
        body: {
          courseId: courseDetail.course.id,
          moduleId,
          title,
          summary: 'New draft lesson',
          blocks: [{ id: `blk-${Date.now()}`, type: 'rich_text', title: 'Overview', body: 'Write lesson content here.' }],
        },
      });
      setNewLessonTitleByMod((prev) => ({ ...prev, [moduleId]: '' }));
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create lesson.');
    } finally {
      setBusy(false);
    }
  };

  const persistLessonOrder = async (moduleId: string, orderedIds: string[]) => {
    if (!courseDetail) return;
    try {
      await apiFetch('/api/lessons/admin/lessons/reorder', {
        method: 'POST',
        body: { moduleId, orderedIds },
      });
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reorder lessons.');
    }
  };

  const moveLesson = (moduleId: string, lessons: AdminLessonRecord[], idx: number, delta: -1 | 1) => {
    const arr = [...lessons];
    const target = idx + delta;
    if (target < 0 || target >= arr.length) return;
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    persistLessonOrder(moduleId, arr.map((l) => l.id));
  };

  const handleDuplicateLesson = async (lessonId: string) => {
    if (!courseDetail) return;
    setBusy(true);
    try {
      await apiFetch(`/api/lessons/admin/lessons/${encodeURIComponent(lessonId)}/duplicate`, { method: 'POST' });
      setMessage('Lesson duplicated as draft.');
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to duplicate lesson.');
    } finally {
      setBusy(false);
    }
  };

  const handleSoftDeleteLesson = async (lessonId: string) => {
    if (!courseDetail) return;
    setBusy(true);
    try {
      await apiFetch(`/api/lessons/admin/lessons/${encodeURIComponent(lessonId)}`, { method: 'DELETE' });
      if (editingLesson?.id === lessonId) setEditingLesson(null);
      setMessage('Lesson moved to soft-deleted trash.');
      await loadCourseBuilder(courseDetail.course.id);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete lesson.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLessonAndQuiz = async (nextStatus?: ContentStatus) => {
    if (!editingLesson || !courseDetail) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      let parsedCustom: Record<string, unknown> = {};
      try {
        parsedCustom = JSON.parse(lCustomFieldsJson || '{}');
      } catch {
        throw new Error('Lesson Custom Fields must be valid JSON.');
      }

      const invalidChartBlock = lBlocks.find((b) => b.type === 'candle_chart' && Boolean(chartJsonErrors[b.id]));
      if (invalidChartBlock) {
        throw new Error(
          `Fix invalid JSON in chart block "${invalidChartBlock.title || invalidChartBlock.id}" before saving.`
        );
      }

      const statusToSend = nextStatus || lStatus;
      await apiFetch(`/api/lessons/admin/lessons/${encodeURIComponent(editingLesson.id)}`, {
        method: 'PUT',
        body: {
          title: lTitle.trim(),
          summary: lSummary.trim(),
          estimatedMinutes: Number(lMinutes),
          blocks: lBlocks,
          isFreePreview: lFreePreview,
          isTradingRelated: lTrading,
          status: statusToSend,
          customFields: parsedCustom,
          changeNote: lChangeNote.trim() || `Saved via builder (${statusToSend})`,
        },
      });

      if (qQuestions.length > 0) {
        await apiFetch(`/api/lessons/admin/lessons/${encodeURIComponent(editingLesson.id)}/quiz`, {
          method: 'PUT',
          body: {
            title: qTitle.trim() || 'Lesson Quiz',
            passMarkPercent: Number(qPassMark),
            maxAttempts: qMaxAttempts ? Number(qMaxAttempts) : null,
            questions: qQuestions,
          },
        });
      }

      localStorage.removeItem(`xvii_cms_lesson_draft_${editingLesson.id}`);
      setLocalDraftNotice(null);
      setLStatus(statusToSend);
      setMessage('Lesson & quiz saved with new version snapshot.');
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save lesson.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreVersion = async (versionNumber: number) => {
    if (!editingLesson || !courseDetail) return;
    setBusy(true);
    try {
      await apiFetch(`/api/lessons/admin/lessons/${encodeURIComponent(editingLesson.id)}/restore-version`, {
        method: 'POST',
        body: { versionNumber },
      });
      localStorage.removeItem(`xvii_cms_lesson_draft_${editingLesson.id}`);
      setMessage(`Restored lesson content from v${versionNumber}.`);
      setEditingLesson(null);
      await loadCourseBuilder(courseDetail.course.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore lesson version.');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadBlockMedia = async (blockId: string, mediaType: 'video' | 'pdf' | 'image', file: File) => {
    if (!courseDetail) return;
    setUploadingMedia(true);
    setError(null);
    try {
      const base64DataUrl = await readFileAsDataUrl(file);
      const res = await apiFetch<{ asset: { id: string; originalFilename: string } }>('/api/lessons/admin/media/upload', {
        method: 'POST',
        body: {
          courseId: courseDetail.course.id,
          lessonId: editingLesson?.id || null,
          mediaType,
          filename: file.name,
          mimeType: file.type || (mediaType === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
          base64DataUrl,
        },
      });
      setLBlocks((prev) =>
        prev.map((b) =>
          b.id === blockId
            ? { ...b, assetId: res.asset.id, title: b.title || res.asset.originalFilename, originalFilename: res.asset.originalFilename }
            : b
        )
      );
      setMessage(`Uploaded private ${mediaType}: ${res.asset.originalFilename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Media upload rejected.');
    } finally {
      setUploadingMedia(false);
    }
  };

  const addBlock = (type: LessonBlockType) => {
    const id = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const defaultPreset = CANDLE_CHART_PRESETS[0];
    const clonedPresetChart: CandleChartSpec = JSON.parse(JSON.stringify(defaultPreset.chart));
    const defaults: Record<LessonBlockType, LessonBlockItem> = {
      rich_text: { id, type: 'rich_text', title: 'New Section', body: '## Key Concept\n\nExplain the trading concept here.' },
      callout: { id, type: 'callout', variant: 'tip', title: 'Key Takeaway', body: 'Write a concise tip, warning, or rule to remember.' },
      candle_chart: {
        id,
        type: 'candle_chart',
        title: defaultPreset.title,
        caption: defaultPreset.caption,
        description: defaultPreset.description,
        chart: clonedPresetChart,
      },
      image: { id, type: 'image', title: 'Chart Illustration', url: '', caption: '' },
      video: { id, type: 'video', title: 'Protected Lesson Video' },
      pdf: { id, type: 'pdf', title: 'Downloadable Worksheet (PDF)' },
      external_link: { id, type: 'external_link', title: 'Reference Resource', url: 'https://', description: '' },
      quiz: { id, type: 'quiz', title: 'Checkpoint Quiz' },
    };
    if (type === 'candle_chart') {
      setChartJsonDrafts((prev) => ({ ...prev, [id]: JSON.stringify(clonedPresetChart, null, 2) }));
      setSelectedPresetByBlock((prev) => ({ ...prev, [id]: defaultPreset.id }));
      setInlineChartPreview((prev) => ({ ...prev, [id]: true }));
    }
    setLBlocks((prev) => [...prev, defaults[type]]);
  };

  const moveBlock = (idx: number, delta: -1 | 1) => {
    const arr = [...lBlocks];
    const target = idx + delta;
    if (target < 0 || target >= arr.length) return;
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    setLBlocks(arr);
  };

  const handleHandleReport = async (reportId: string, status: 'in_review' | 'resolved' | 'dismissed') => {
    const note = (reportResolution[reportId] || 'Reviewed by curriculum team').trim();
    setBusy(true);
    try {
      await apiFetch(`/api/lessons/admin/reports/${encodeURIComponent(reportId)}/handle`, {
        method: 'POST',
        body: { status, resolutionNotes: note },
      });
      setMessage(`Report marked ${status}.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update report.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreDeleted = async (kind: 'course' | 'lesson', id: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/lessons/admin/${kind === 'course' ? 'courses' : 'lessons'}/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
      });
      setMessage(`Soft-deleted ${kind} restored.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore deleted item.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* HEADER + SUB-NAVIGATION */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Lessons & Curriculum Builder</h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Media Target: <span className="font-mono text-[var(--text-primary)]">{videoProviderName}</span> ·{' '}
            {canPublish ? 'Full Publish Access' : 'Draft / Edit Access Only (Publishing requires permission)'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(canCreate || canEdit || canPublish) && (
            <button
              type="button"
              onClick={() => setSubTab('courses')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'courses'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              Courses & Builder
            </button>
          )}
          {canAnalytics && (
            <button
              type="button"
              onClick={() => setSubTab('analytics')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'analytics'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              Analytics
            </button>
          )}
          {canReports && (
            <button
              type="button"
              onClick={() => setSubTab('reports')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'reports'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              Reports ({reports.filter((r) => r.status === 'open').length})
            </button>
          )}
          {isDev && (
            <button
              type="button"
              onClick={() => setSubTab('trash')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                subTab === 'trash'
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <ArchiveRestore className="w-3.5 h-3.5" />
              Deleted Trash
            </button>
          )}
        </div>
      </div>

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

      {/* ==================================================================== */}
      {/* TAB 1: COURSES & BUILDER                                             */}
      {/* ==================================================================== */}
      {subTab === 'courses' && !editingCourseId && (
        <div className="space-y-6">
          {(canCreate || canEdit) && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* Category Creator */}
              <form onSubmit={handleCreateCategory} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Add Curriculum Category</h3>
                <input
                  type="text"
                  required
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="e.g., Price Action, Prop Firms"
                  className="w-full px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[40px]"
                >
                  Add Category
                </button>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Active: {categories.map((c) => c.name).join(' · ')}
                </p>
              </form>

              {/* New Course Creator */}
              {canCreate && (
                <form
                  onSubmit={handleCreateCourse}
                  className="lg:col-span-2 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3"
                >
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">Create New Course (Starts as Draft)</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      value={newCourseTitle}
                      onChange={(e) => setNewCourseTitle(e.target.value)}
                      placeholder="Course Title"
                      className="sm:col-span-2 px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                    />
                    <select
                      value={newCourseCatId}
                      onChange={(e) => setNewCourseCatId(e.target.value)}
                      className="px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      value={newCourseDesc}
                      onChange={(e) => setNewCourseDesc(e.target.value)}
                      placeholder="Brief course description..."
                      className="sm:col-span-2 px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                    />
                    <select
                      value={newCourseLevel}
                      onChange={(e) => setNewCourseLevel(e.target.value as CourseLevel)}
                      className="px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                    >
                      <option value="Beginner">Beginner</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Advanced">Advanced</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[40px]"
                  >
                    <Plus className="w-4 h-4" />
                    Create Draft Course
                  </button>
                </form>
              )}
            </div>
          )}

          {/* COURSES LIST */}
          <div className="space-y-3">
            {courses
              .filter((c) => !c.deletedAt)
              .map((course) => (
                <div
                  key={course.id}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-mono text-[var(--text-muted)]">
                      {course.categoryName} · {course.level} · Status: {course.status.toUpperCase()} · {course.moduleCount} modules · {course.lessonCount} lessons
                    </p>
                    <h3 className="font-display text-base font-bold text-[var(--text-primary)] truncate">{course.title}</h3>
                    <p className="text-xs text-[var(--text-secondary)] truncate">{course.description}</p>
                    <p className="text-[11px] font-mono text-[var(--text-muted)]">
                      Plans: {course.allowedPlanSlugs.join(', ')}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => loadCourseBuilder(course.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      Open Builder
                    </button>
                    {canCreate && (
                      <button
                        type="button"
                        onClick={() => handleDuplicateCourse(course.id)}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Duplicate
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => handleSoftDeleteCourse(course.id)}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-[var(--danger-border)] text-xs font-medium text-[var(--danger-text)] min-h-[40px]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* COURSE & MODULE & LESSON BUILDER VIEW                                */}
      {/* ==================================================================== */}
      {subTab === 'courses' && editingCourseId && courseDetail && (
        <div className="space-y-6">
          <button
            type="button"
            onClick={() => {
              setEditingCourseId(null);
              setCourseDetail(null);
              setEditingLesson(null);
            }}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] hover:underline"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to All Courses
          </button>

          {/* COURSE SETTINGS CARD */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">Course Settings & Publishing</h3>
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  Current Status: {courseDetail.course.status.toUpperCase()}
                  {courseDetail.course.scheduledAt ? ` · Scheduled ${new Date(courseDetail.course.scheduledAt).toLocaleString()}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSaveCourse('draft')}
                    className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] min-h-[40px]"
                  >
                    Save Draft
                  </button>
                )}
                {canPublish && (
                  <>
                    <button
                      type="button"
                      disabled={busy || !cScheduledAt}
                      onClick={() => handleSaveCourse('scheduled')}
                      className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] disabled:opacity-40 min-h-[40px]"
                    >
                      Schedule Date
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSaveCourse('published')}
                      className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                    >
                      Publish Now
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs text-[var(--text-muted)] mb-1">Course Title</label>
                <input
                  type="text"
                  value={cTitle}
                  onChange={(e) => setCTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Category</label>
                <select
                  value={cCatId}
                  onChange={(e) => setCCatId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Level</label>
                <select
                  value={cLevel}
                  onChange={(e) => setCLevel(e.target.value as CourseLevel)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                >
                  <option value="Beginner">Beginner</option>
                  <option value="Intermediate">Intermediate</option>
                  <option value="Advanced">Advanced</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-[var(--text-muted)] mb-1">Description</label>
                <input
                  type="text"
                  value={cDesc}
                  onChange={(e) => setCDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Estimated Minutes</label>
                <input
                  type="number"
                  min={1}
                  value={cDuration}
                  onChange={(e) => setCDuration(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Language</label>
                <input
                  type="text"
                  value={cLang}
                  onChange={(e) => setCLang(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-[var(--text-muted)] mb-1">Tags (comma separated)</label>
                <input
                  type="text"
                  value={cTags}
                  onChange={(e) => setCTags(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Schedule Publish Date</label>
                <input
                  type="datetime-local"
                  value={cScheduledAt}
                  onChange={(e) => setCScheduledAt(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">Cover Image URL</label>
                <input
                  type="text"
                  value={cCover}
                  onChange={(e) => setCCover(e.target.value)}
                  placeholder="https://... or /assets/..."
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1 text-xs">
              <div className="flex items-center gap-3">
                <span className="font-medium text-[var(--text-secondary)]">Allowed Plans:</span>
                {(['free_trial', 'standard', 'premium'] as const).map((slug) => (
                  <label key={slug} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cPlans.includes(slug)}
                      onChange={(e) =>
                        setCPlans((prev) => (e.target.checked ? [...prev, slug] : prev.filter((p) => p !== slug)))
                      }
                      className="accent-[var(--accent-primary)]"
                    />
                    <span className="font-mono">{slug}</span>
                  </label>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cTrading}
                  onChange={(e) => setCTrading(e.target.checked)}
                  className="accent-[var(--accent-primary)]"
                />
                <span>Show Trading Risk Disclaimer</span>
              </label>
            </div>

            <div>
              <label className="block text-xs text-[var(--text-muted)] mb-1">Custom Fields (Extensible JSON Hook)</label>
              <textarea
                rows={2}
                value={cCustomFieldsJson}
                onChange={(e) => setCCustomFieldsJson(e.target.value)}
                className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
          </section>

          {/* MODULES & LESSONS (DRAG AND DROP + TOUCH REORDER) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 space-y-4">
              <form onSubmit={handleCreateModule} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-2.5">
                <h4 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-[var(--accent-text)]" />
                  Modules & Drag-and-Drop Order
                </h4>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newModTitle}
                    onChange={(e) => setNewModTitle(e.target.value)}
                    placeholder="New module title..."
                    className="flex-1 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold"
                  >
                    Add
                  </button>
                </div>
              </form>

              {courseDetail.modules.map((mod, mIdx) => (
                <section
                  key={mod.id}
                  draggable={canEdit}
                  onDragStart={() => setDraggedModId(mod.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (draggedModId && draggedModId !== mod.id) {
                      const ids = courseDetail.modules.map((m) => m.id).filter((id) => id !== draggedModId);
                      const targetIdx = ids.indexOf(mod.id);
                      ids.splice(targetIdx, 0, draggedModId);
                      persistModuleOrder(ids);
                    }
                    setDraggedModId(null);
                  }}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden"
                >
                  <div className="px-4 py-3 bg-[var(--bg-surface-muted)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <GripVertical className="w-4 h-4 text-[var(--text-muted)] shrink-0 cursor-grab" />
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        M{mIdx + 1}: {mod.title}
                      </span>
                    </div>
                    {canEdit && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button type="button" onClick={() => moveModule(mIdx, -1)} aria-label="Move module up" className="p-1 text-[var(--text-muted)]">
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" onClick={() => moveModule(mIdx, 1)} aria-label="Move module down" className="p-1 text-[var(--text-muted)]">
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="divide-y divide-[var(--border-subtle)]">
                    {mod.lessons.map((lesson, lIdx) => (
                      <div
                        key={lesson.id}
                        draggable={canEdit}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          setDraggedLesson({ id: lesson.id, moduleId: mod.id });
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.stopPropagation();
                          if (draggedLesson && draggedLesson.id !== lesson.id) {
                            const ids = mod.lessons.map((l) => l.id).filter((id) => id !== draggedLesson.id);
                            const tIdx = ids.indexOf(lesson.id);
                            ids.splice(tIdx >= 0 ? tIdx : ids.length, 0, draggedLesson.id);
                            persistLessonOrder(mod.id, ids);
                          }
                          setDraggedLesson(null);
                        }}
                        className={`p-3 flex items-center justify-between gap-2 ${
                          editingLesson?.id === lesson.id ? 'bg-[var(--accent-soft)]' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => openLessonEditor(lesson)}
                          className="text-left min-w-0 flex-1"
                        >
                          <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {mIdx + 1}.{lIdx + 1} {lesson.title}
                          </p>
                          <p className="text-[11px] font-mono text-[var(--text-muted)]">
                            {lesson.status} · v{lesson.currentVersion}
                            {lesson.isFreePreview ? ' · Free Preview' : ''}
                            {canEdit &&
                            (aiNotesByLesson[lesson.id] ?? (lesson as AdminLessonRecord & { hasAiNotes?: boolean }).hasAiNotes) ? (
                              <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] font-sans font-semibold">
                                Has AI notes
                              </span>
                            ) : null}
                          </p>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {canEdit && (
                            <>
                              <button type="button" onClick={() => moveLesson(mod.id, mod.lessons, lIdx, -1)} className="p-1 text-[var(--text-muted)]">
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button type="button" onClick={() => moveLesson(mod.id, mod.lessons, lIdx, 1)} className="p-1 text-[var(--text-muted)]">
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </>
                          )}
                          {canCreate && (
                            <button type="button" onClick={() => handleDuplicateLesson(lesson.id)} title="Duplicate lesson" className="p-1 text-[var(--text-muted)]">
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button type="button" onClick={() => handleSoftDeleteLesson(lesson.id)} title="Soft delete lesson" className="p-1 text-[var(--danger-text)]">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}

                    {canCreate && (
                      <div className="p-3 flex gap-2">
                        <input
                          type="text"
                          value={newLessonTitleByMod[mod.id] || ''}
                          onChange={(e) => setNewLessonTitleByMod((p) => ({ ...p, [mod.id]: e.target.value }))}
                          placeholder="Add lesson title..."
                          className="flex-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          onClick={() => handleCreateLesson(mod.id)}
                          className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)]"
                        >
                          + Lesson
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              ))}
            </div>

            {/* RIGHT SIDE: LESSON BLOCK, MEDIA, QUIZ & VERSION HISTORY EDITOR */}
            <div className="lg:col-span-7">
              {!editingLesson ? (
                <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-8 text-center text-sm text-[var(--text-muted)]">
                  Select any lesson on the left to edit blocks, upload private media, build quizzes, preview as a member, or restore earlier versions.
                </div>
              ) : (
                <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                    <div>
                      <h4 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        Editing: {editingLesson.title}
                      </h4>
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        Version v{editingLesson.currentVersion} · Status: {lStatus}
                      </p>
                      {localDraftNotice && (
                        <p className="text-xs text-[var(--accent-text)] mt-1">{localDraftNotice}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewMemberOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] min-h-[40px]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Preview as Member
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveLessonAndQuiz('draft')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] min-h-[40px]"
                      >
                        <Save className="w-3.5 h-3.5" />
                        Save Draft
                      </button>
                      {canPublish && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSaveLessonAndQuiz('published')}
                          className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                        >
                          Publish Lesson
                        </button>
                      )}
                    </div>
                  </div>

                  {error && (
                    <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs font-medium">
                      {error}
                    </div>
                  )}

                  {/* LESSON METADATA */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[var(--text-muted)] mb-1">Lesson Title</label>
                      <input
                        type="text"
                        value={lTitle}
                        onChange={(e) => setLTitle(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--text-muted)] mb-1">Estimated Minutes</label>
                      <input
                        type="number"
                        min={1}
                        value={lMinutes}
                        onChange={(e) => setLMinutes(Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-[var(--text-muted)] mb-1">Summary</label>
                      <input
                        type="text"
                        value={lSummary}
                        onChange={(e) => setLSummary(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="sm:col-span-2 flex flex-wrap gap-5 text-xs pt-1">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lTrading}
                          onChange={(e) => setLTrading(e.target.checked)}
                          className="accent-[var(--accent-primary)]"
                        />
                        <span>Display Trading Risk Disclaimer</span>
                      </label>
                      {isDev && (
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={lFreePreview}
                            onChange={(e) => setLFreePreview(e.target.checked)}
                            className="accent-[var(--accent-primary)]"
                          />
                          <span>Developer Free Preview Override</span>
                        </label>
                      )}
                    </div>
                  </div>

                  {/* ORDERED BLOCK BUILDER */}
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h5 className="text-sm font-semibold text-[var(--text-primary)]">Ordered Content Blocks</h5>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            { type: 'rich_text', label: 'Rich text' },
                            { type: 'callout', label: 'Callout card' },
                            { type: 'candle_chart', label: 'Animated candle chart' },
                            { type: 'video', label: 'Video' },
                            { type: 'pdf', label: 'PDF' },
                            { type: 'image', label: 'Image' },
                            { type: 'external_link', label: 'External link' },
                          ] as ReadonlyArray<{ type: LessonBlockType; label: string }>
                        ).map((item) => (
                          <button
                            key={item.type}
                            type="button"
                            onClick={() => addBlock(item.type)}
                            className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
                          >
                            + {item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {lBlocks.map((block, bIdx) => (
                      <div key={block.id} className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-semibold text-[var(--accent-text)] uppercase">
                            #{bIdx + 1} · {block.type === 'candle_chart' ? 'Animated candle chart' : block.type === 'callout' ? 'Callout card' : block.type}
                          </span>
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => moveBlock(bIdx, -1)} className="p-1 text-[var(--text-muted)]">
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" onClick={() => moveBlock(bIdx, 1)} className="p-1 text-[var(--text-muted)]">
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setLBlocks((prev) => prev.filter((b) => b.id !== block.id))}
                              className="p-1 text-[var(--danger-text)]"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <input
                          type="text"
                          value={block.title || ''}
                          onChange={(e) =>
                            setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, title: e.target.value } : b)))
                          }
                          placeholder={
                            block.type === 'callout'
                              ? 'Optional callout title (up to 100 chars)...'
                              : block.type === 'candle_chart'
                                ? 'Chart title (optional, up to 120 chars)...'
                                : 'Block heading...'
                          }
                          className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                        />

                        {block.type === 'rich_text' && (
                          <textarea
                            rows={4}
                            value={block.body || ''}
                            onChange={(e) =>
                              setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, body: e.target.value } : b)))
                            }
                            placeholder="Supports ## Heading, **bold**, and - bullet points"
                            className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                          />
                        )}

                        {block.type === 'callout' && (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <label className="text-[11px] font-mono text-[var(--text-muted)]">
                                  Variant:
                                </label>
                                <select
                                  value={block.variant || 'tip'}
                                  onChange={(e) =>
                                    setLBlocks((prev) =>
                                      prev.map((b) =>
                                        b.id === block.id ? { ...b, variant: e.target.value as CalloutVariant } : b
                                      )
                                    )
                                  }
                                  className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                >
                                  <option value="tip">Tip</option>
                                  <option value="warning">Warning</option>
                                  <option value="story">Story</option>
                                  <option value="remember">Remember</option>
                                </select>
                              </div>
                              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                {(block.body || '').trim().length} / 600 chars (min 5)
                              </span>
                            </div>
                            <textarea
                              rows={3}
                              value={block.body || ''}
                              onChange={(e) =>
                                setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, body: e.target.value } : b)))
                              }
                              placeholder="Plain text callout body (5-600 chars, HTML tags stripped on save)..."
                              className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                            />
                          </div>
                        )}

                        {block.type === 'candle_chart' && (() => {
                          const selectedPresetId = selectedPresetByBlock[block.id] || CANDLE_CHART_PRESETS[0].id;
                          const draftText =
                            chartJsonDrafts[block.id] ?? JSON.stringify(block.chart || CANDLE_CHART_PRESETS[0].chart, null, 2);
                          const jsonErr = chartJsonErrors[block.id];
                          const candleCount = block.chart?.candles?.length ?? 0;
                          const stepCount = block.chart?.steps?.length ?? 0;
                          const hasChallenge = Boolean(block.chart?.challenge);
                          const showPreview = Boolean(inlineChartPreview[block.id]);
                          const showAdvancedJson = Boolean(advancedChartJsonOpen[block.id]);
                          const descLen = (block.description || '').trim().length;

                          const applyPreset = (presetId: string) => {
                            const preset = CANDLE_CHART_PRESETS.find((p) => p.id === presetId) || CANDLE_CHART_PRESETS[0];
                            const cloned: CandleChartSpec = JSON.parse(JSON.stringify(preset.chart));
                            setSelectedPresetByBlock((prev) => ({ ...prev, [block.id]: preset.id }));
                            setLBlocks((prev) =>
                              prev.map((b) =>
                                b.id === block.id
                                  ? {
                                      ...b,
                                      title: preset.title,
                                      caption: preset.caption,
                                      description: preset.description,
                                      chart: cloned,
                                    }
                                  : b
                              )
                            );
                            setChartJsonDrafts((prev) => ({
                              ...prev,
                              [block.id]: JSON.stringify(cloned, null, 2),
                            }));
                            setChartJsonErrors((prev) => {
                              const next = { ...prev };
                              delete next[block.id];
                              return next;
                            });
                          };

                          return (
                            <div className="space-y-3 pt-1">
                              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                <div className="flex flex-wrap items-center gap-2">
                                  <label className="text-[11px] font-mono text-[var(--text-muted)]">
                                    Preset template:
                                  </label>
                                  <select
                                    value={selectedPresetId}
                                    onChange={(e) => applyPreset(e.target.value)}
                                    className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs text-[var(--text-primary)]"
                                  >
                                    {CANDLE_CHART_PRESETS.map((preset) => (
                                      <option key={preset.id} value={preset.id}>
                                        {preset.name}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => applyPreset(selectedPresetId)}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-semibold"
                                  >
                                    Reset to Preset
                                  </button>
                                </div>

                                <div className="flex items-center gap-2">
                                  <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                    {candleCount} candles · {stepCount} {stepCount === 1 ? 'step' : 'steps'}
                                    {hasChallenge ? ' · Spot It' : ''}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setInlineChartPreview((prev) => ({ ...prev, [block.id]: !prev[block.id] }))
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)]"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    {showPreview ? 'Hide Preview' : 'Preview Chart'}
                                  </button>
                                </div>
                              </div>

                              <input
                                type="text"
                                value={block.caption || ''}
                                onChange={(e) =>
                                  setLBlocks((prev) =>
                                    prev.map((b) => (b.id === block.id ? { ...b, caption: e.target.value } : b))
                                  )
                                }
                                placeholder="Short caption under chart heading (optional, max 300 chars)..."
                                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                              />

                              <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                                  <label className="text-[var(--text-secondary)] font-semibold">
                                    Description (required — accessibility & AI Tutor)
                                  </label>
                                  <span
                                    className={
                                      descLen < 20 || descLen > 600
                                        ? 'text-[var(--danger-text)]'
                                        : 'text-[var(--text-muted)]'
                                    }
                                  >
                                    {descLen} / 600 chars (min 20)
                                  </span>
                                </div>
                                <textarea
                                  rows={2}
                                  value={block.description || ''}
                                  onChange={(e) =>
                                    setLBlocks((prev) =>
                                      prev.map((b) => (b.id === block.id ? { ...b, description: e.target.value } : b))
                                    )
                                  }
                                  placeholder="Plain text describing what this chart shows (20-600 chars)..."
                                  className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                />
                              </div>

                              {showPreview && block.chart && (
                                <CandleChartBlock
                                  title={block.title}
                                  caption={block.caption}
                                  description={block.description}
                                  chart={block.chart}
                                />
                              )}

                              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-2">
                                <button
                                  type="button"
                                  aria-expanded={showAdvancedJson}
                                  onClick={() =>
                                    setAdvancedChartJsonOpen((prev) => ({
                                      ...prev,
                                      [block.id]: !prev[block.id],
                                    }))
                                  }
                                  className="w-full flex items-center justify-between text-xs font-mono font-semibold text-[var(--text-secondary)]"
                                >
                                  <span>Advanced: edit chart JSON</span>
                                  {showAdvancedJson ? (
                                    <ChevronUp className="w-4 h-4" />
                                  ) : (
                                    <ChevronDown className="w-4 h-4" />
                                  )}
                                </button>

                                {showAdvancedJson && (
                                  <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                                    <p className="text-[11px] text-[var(--text-muted)]">
                                      3–60 candles, optional annotations (max 30), steps (max 12), and Spot It challenge. Max 20,000 chars.
                                    </p>
                                    <textarea
                                      rows={8}
                                      value={draftText}
                                      onChange={(e) => {
                                        const raw = e.target.value;
                                        setChartJsonDrafts((prev) => ({ ...prev, [block.id]: raw }));
                                        try {
                                          if (raw.length > 20000) {
                                            throw new Error('Chart JSON cannot exceed 20,000 characters.');
                                          }
                                          const parsed = JSON.parse(raw) as CandleChartSpec;
                                          if (
                                            !parsed ||
                                            !Array.isArray(parsed.candles) ||
                                            parsed.candles.length < 3 ||
                                            parsed.candles.length > 60
                                          ) {
                                            throw new Error('chart.candles must contain 3 to 60 candles.');
                                          }
                                          if (parsed.steps !== undefined && !Array.isArray(parsed.steps)) {
                                            throw new Error('chart.steps must be an array when provided.');
                                          }
                                          setLBlocks((prev) =>
                                            prev.map((b) => (b.id === block.id ? { ...b, chart: parsed } : b))
                                          );
                                          setChartJsonErrors((prev) => {
                                            const next = { ...prev };
                                            delete next[block.id];
                                            return next;
                                          });
                                        } catch (parseErr) {
                                          setChartJsonErrors((prev) => ({
                                            ...prev,
                                            [block.id]:
                                              parseErr instanceof Error ? parseErr.message : 'Invalid JSON syntax.',
                                          }));
                                        }
                                      }}
                                      className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-[11px] font-mono text-[var(--text-primary)]"
                                    />
                                    {jsonErr && (
                                      <p className="text-xs text-[var(--danger-text)] font-medium">{jsonErr}</p>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })()}

                        {(block.type === 'video' || block.type === 'pdf' || block.type === 'image') && (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                                <Upload className="w-3.5 h-3.5" />
                                {uploadingMedia ? 'Uploading...' : `Upload Private ${block.type.toUpperCase()}`}
                                <input
                                  type="file"
                                  className="hidden"
                                  accept={
                                    block.type === 'video'
                                      ? 'video/mp4,video/webm'
                                      : block.type === 'pdf'
                                        ? 'application/pdf'
                                        : 'image/jpeg,image/png,image/webp'
                                  }
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) handleUploadBlockMedia(block.id, block.type as 'video' | 'pdf' | 'image', f);
                                  }}
                                />
                              </label>
                              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                {block.assetId ? `Asset linked (${block.originalFilename || block.assetId})` : 'Or enter external URL below'}
                              </span>
                            </div>
                            <input
                              type="text"
                              value={block.url || ''}
                              onChange={(e) =>
                                setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, url: e.target.value } : b)))
                              }
                              placeholder="Optional direct HTTPS URL"
                              className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                            />
                          </div>
                        )}

                        {block.type === 'external_link' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="url"
                              value={block.url || ''}
                              onChange={(e) =>
                                setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, url: e.target.value } : b)))
                              }
                              placeholder="https://..."
                              className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                            />
                            <input
                              type="text"
                              value={block.description || ''}
                              onChange={(e) =>
                                setLBlocks((prev) => prev.map((b) => (b.id === block.id ? { ...b, description: e.target.value } : b)))
                              }
                              placeholder="Short resource note"
                              className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* QUIZ BUILDER */}
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="flex items-center justify-between">
                      <h5 className="text-sm font-semibold text-[var(--text-primary)]">Checkpoint Quiz Builder</h5>
                      <button
                        type="button"
                        onClick={() =>
                          setQQuestions((prev) => [
                            ...prev,
                            {
                              id: `nq-${Date.now()}`,
                              questionType: 'multiple_choice',
                              prompt: '',
                              options: ['Option A', 'Option B'],
                              correctAnswers: ['Option A'],
                              explanation: '',
                              sortOrder: prev.length + 1,
                            },
                          ])
                        }
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)]"
                      >
                        + Add Question
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        value={qTitle}
                        onChange={(e) => setQTitle(e.target.value)}
                        placeholder="Quiz Title"
                        className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={qPassMark}
                        onChange={(e) => setQPassMark(Number(e.target.value))}
                        placeholder="Pass Mark %"
                        className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                      <input
                        type="number"
                        min={0}
                        value={qMaxAttempts}
                        onChange={(e) => setQMaxAttempts(e.target.value)}
                        placeholder="Max retakes (blank=unlimited)"
                        className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                    </div>

                    {qQuestions.map((qq, idx) => (
                      <div key={qq.id} className="p-3.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <select
                            value={qq.questionType}
                            onChange={(e) => {
                              const nextType = e.target.value as QuizQuestionType;
                              setQQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        questionType: nextType,
                                        options: nextType === 'true_false' ? ['True', 'False'] : item.options,
                                        correctAnswers: nextType === 'true_false' ? ['True'] : item.correctAnswers,
                                      }
                                    : item
                                )
                              );
                            }}
                            className="px-2.5 py-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs"
                          >
                            <option value="multiple_choice">Multiple Choice</option>
                            <option value="true_false">True / False</option>
                            <option value="multiple_answer">Multiple Answer</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => setQQuestions((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-xs text-[var(--danger-text)]"
                          >
                            Remove
                          </button>
                        </div>
                        <input
                          type="text"
                          value={qq.prompt}
                          onChange={(e) =>
                            setQQuestions((prev) => prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item)))
                          }
                          placeholder="Question prompt..."
                          className="w-full px-2.5 py-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs"
                        />
                        <input
                          type="text"
                          value={qq.options.join(' | ')}
                          onChange={(e) =>
                            setQQuestions((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, options: e.target.value.split('|').map((s) => s.trim()).filter(Boolean) }
                                  : item
                              )
                            )
                          }
                          placeholder="Options separated by | (e.g., Option A | Option B | Option C)"
                          className="w-full px-2.5 py-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                        />
                        <input
                          type="text"
                          value={qq.correctAnswers.join(' | ')}
                          onChange={(e) =>
                            setQQuestions((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, correctAnswers: e.target.value.split('|').map((s) => s.trim()).filter(Boolean) }
                                  : item
                              )
                            )
                          }
                          placeholder="Exact correct answer(s) separated by |"
                          className="w-full px-2.5 py-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                        />
                        <input
                          type="text"
                          value={qq.explanation}
                          onChange={(e) =>
                            setQQuestions((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, explanation: e.target.value } : item))
                            )
                          }
                          placeholder="Explanation shown after submission..."
                          className="w-full px-2.5 py-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs"
                        />
                      </div>
                    ))}
                  </div>

                  {/* VERSION NOTE, CUSTOM FIELDS & VERSION HISTORY RESTORE */}
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        value={lChangeNote}
                        onChange={(e) => setLChangeNote(e.target.value)}
                        placeholder="Version change note (e.g., Clarified lot size table)"
                        className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                      <input
                        type="text"
                        value={lCustomFieldsJson}
                        onChange={(e) => setLCustomFieldsJson(e.target.value)}
                        placeholder='Custom Fields JSON e.g. {"difficultyTag":"core"}'
                        className="px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs text-[var(--text-primary)]"
                      />
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                        <History className="w-4 h-4 text-[var(--accent-text)]" />
                        Lesson Version History
                      </p>
                      <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg">
                        {editingLesson.versions.map((ver) => (
                          <div key={ver.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <span className="font-mono font-semibold text-[var(--text-primary)]">v{ver.versionNumber}</span>
                              <span className="text-[var(--text-muted)]">
                                {' '}
                                · {ver.changeNote} · {new Date(ver.createdAt).toLocaleString()}
                              </span>
                            </div>
                            {canEdit && ver.versionNumber !== editingLesson.currentVersion && (
                              <button
                                type="button"
                                onClick={() => handleRestoreVersion(ver.versionNumber)}
                                className="px-2.5 py-1 rounded border border-[var(--border-strong)] font-semibold text-[var(--accent-text)]"
                              >
                                Restore v{ver.versionNumber}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* PRIVATE AI TUTOR NOTES (VISIBLE ONLY TO EDITORS) */}
                  {canEdit && (
                    <div className="border-t border-[var(--border-subtle)] pt-4">
                      <div className="border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-surface-muted)]">
                        <button
                          type="button"
                          onClick={() => setAiNotesOpen((prev) => !prev)}
                          aria-expanded={aiNotesOpen}
                          className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-surface)] transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Lock className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                            <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                              AI Tutor notes (private, never shown to members)
                            </span>
                            {aiNotesByLesson[editingLesson.id] && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                                Has AI notes
                              </span>
                            )}
                          </div>
                          {aiNotesOpen ? (
                            <ChevronUp className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          )}
                        </button>

                        {aiNotesOpen && (
                          <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-4">
                            <p className="text-xs text-[var(--text-secondary)] flex items-center gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                              Approved guidance for the future lesson AI tutor. Stored privately and never sent to member views.
                            </p>

                            {aiNotesLoading ? (
                              <p className="text-xs text-[var(--text-muted)]">Loading private AI notes...</p>
                            ) : (
                              <>
                                {aiNotesError && (
                                  <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs">
                                    {aiNotesError}
                                  </div>
                                )}
                                {aiNotesSuccess && (
                                  <div className="p-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-xs">
                                    {aiNotesSuccess}
                                  </div>
                                )}

                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-xs">
                                    <label htmlFor="ai-notes-objectives" className="font-medium text-[var(--text-primary)]">
                                      Learning objectives
                                    </label>
                                    <span
                                      className={`font-mono text-[11px] ${
                                        aiObjectives.length > 2000 ? 'text-[var(--danger-text)]' : 'text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {aiObjectives.length} / 2,000
                                    </span>
                                  </div>
                                  <textarea
                                    id="ai-notes-objectives"
                                    rows={3}
                                    maxLength={2000}
                                    value={aiObjectives}
                                    onChange={(e) => {
                                      setAiObjectives(e.target.value);
                                      setAiNotesSuccess(null);
                                    }}
                                    placeholder="What the member should understand by the end of this lesson..."
                                    className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-xs">
                                    <label htmlFor="ai-notes-teaching" className="font-medium text-[var(--text-primary)]">
                                      Teaching notes
                                    </label>
                                    <span
                                      className={`font-mono text-[11px] ${
                                        aiTeachingNotes.length > 20000 ? 'text-[var(--danger-text)]' : 'text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {aiTeachingNotes.length.toLocaleString()} / 20,000
                                    </span>
                                  </div>
                                  <textarea
                                    id="ai-notes-teaching"
                                    rows={6}
                                    maxLength={20000}
                                    value={aiTeachingNotes}
                                    onChange={(e) => {
                                      setAiTeachingNotes(e.target.value);
                                      setAiNotesSuccess(null);
                                    }}
                                    placeholder="Approved explanations, walkthrough steps, and teaching boundaries..."
                                    className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                  />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between text-xs">
                                      <label htmlFor="ai-notes-terms" className="font-medium text-[var(--text-primary)]">
                                        Key terms
                                      </label>
                                      <span
                                        className={`font-mono text-[11px] ${
                                          aiKeyTerms.length > 4000 ? 'text-[var(--danger-text)]' : 'text-[var(--text-muted)]'
                                        }`}
                                      >
                                        {aiKeyTerms.length.toLocaleString()} / 4,000
                                      </span>
                                    </div>
                                    <textarea
                                      id="ai-notes-terms"
                                      rows={4}
                                      maxLength={4000}
                                      value={aiKeyTerms}
                                      onChange={(e) => {
                                        setAiKeyTerms(e.target.value);
                                        setAiNotesSuccess(null);
                                      }}
                                      placeholder="Definitions and vocabulary the tutor should use..."
                                      className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between text-xs">
                                      <label htmlFor="ai-notes-mistakes" className="font-medium text-[var(--text-primary)]">
                                        Common mistakes
                                      </label>
                                      <span
                                        className={`font-mono text-[11px] ${
                                          aiCommonMistakes.length > 4000 ? 'text-[var(--danger-text)]' : 'text-[var(--text-muted)]'
                                        }`}
                                      >
                                        {aiCommonMistakes.length.toLocaleString()} / 4,000
                                      </span>
                                    </div>
                                    <textarea
                                      id="ai-notes-mistakes"
                                      rows={4}
                                      maxLength={4000}
                                      value={aiCommonMistakes}
                                      onChange={(e) => {
                                        setAiCommonMistakes(e.target.value);
                                        setAiNotesSuccess(null);
                                      }}
                                      placeholder="Frequent misunderstandings and how to correct them..."
                                      className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                                    />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                                  <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                    {aiNotesUpdatedAt
                                      ? `Last saved: ${new Date(aiNotesUpdatedAt).toLocaleString()}`
                                      : 'Not saved yet'}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={aiNotesSaving || aiNotesLoading}
                                    onClick={handleSaveAiNotes}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[40px]"
                                  >
                                    <Save className="w-3.5 h-3.5" />
                                    {aiNotesSaving ? 'Saving AI Notes...' : 'Save AI Notes'}
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: CONTENT ANALYTICS                                             */}
      {/* ==================================================================== */}
      {subTab === 'analytics' && (
        <div className="space-y-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-muted)]">
                  <th className="py-3 px-4 font-semibold">Course / Lesson</th>
                  <th className="py-3 px-4 font-semibold">Views</th>
                  <th className="py-3 px-4 font-semibold">Learners</th>
                  <th className="py-3 px-4 font-semibold">Completion %</th>
                  <th className="py-3 px-4 font-semibold">Drop-Off %</th>
                  <th className="py-3 px-4 font-semibold">Avg Quiz Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {analytics.map((row) => (
                  <tr key={row.lessonId}>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-[var(--text-primary)]">{row.lessonTitle}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">{row.courseTitle}</p>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums">{row.totalViews}</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{row.uniqueLearners}</td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <div className="w-16 h-2 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                          <div className="h-full bg-[var(--chart-1)]" style={{ width: `${row.completionRatePercent}%` }} />
                        </div>
                        <span className="font-mono font-semibold">{row.completionRatePercent}%</span>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <div className="w-16 h-2 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                          <div className="h-full bg-[var(--chart-3)]" style={{ width: `${row.dropOffRatePercent}%` }} />
                        </div>
                        <span className="font-mono">{row.dropOffRatePercent}%</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono">
                      {row.avgQuizScorePercent !== null ? `${row.avgQuizScorePercent}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: CONTENT REPORTS QUEUE                                         */}
      {/* ==================================================================== */}
      {subTab === 'reports' && (
        <div className="space-y-4">
          {reports.length === 0 ? (
            <div className="p-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-center text-sm text-[var(--text-muted)]">
              No member content reports have been submitted.
            </div>
          ) : (
            reports.map((rep) => (
              <div key={rep.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-mono text-[var(--text-muted)]">
                      {rep.reasonCategory.toUpperCase()} · Status: {rep.status.toUpperCase()} · {new Date(rep.createdAt).toLocaleString()}
                    </p>
                    <h4 className="text-sm font-bold text-[var(--text-primary)]">
                      {rep.lessonTitle || 'Lesson'} ({rep.courseTitle || 'Course'})
                    </h4>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">{rep.details}</p>
                    <p className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                      Reported by {rep.reporterName} · {rep.reporterPhone}
                    </p>
                  </div>
                </div>

                {canReports && (rep.status === 'open' || rep.status === 'in_review') && (
                  <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-[var(--border-subtle)]">
                    <input
                      type="text"
                      value={reportResolution[rep.id] || ''}
                      onChange={(e) => setReportResolution((p) => ({ ...p, [rep.id]: e.target.value }))}
                      placeholder="Resolution notes..."
                      className="flex-1 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => handleHandleReport(rep.id, 'resolved')}
                      className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold"
                    >
                      Mark Resolved
                    </button>
                    <button
                      type="button"
                      onClick={() => handleHandleReport(rep.id, 'dismissed')}
                      className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)]"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 4: DEVELOPER SOFT-DELETED RESTORE                                */}
      {/* ==================================================================== */}
      {subTab === 'trash' && isDev && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Soft-Deleted Courses</h3>
            {courses.filter((c) => c.deletedAt).length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No deleted courses in trash.</p>
            ) : (
              courses
                .filter((c) => c.deletedAt)
                .map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 text-xs py-2 border-b border-[var(--border-subtle)]">
                    <span className="font-medium text-[var(--text-primary)]">{c.title}</span>
                    <button
                      type="button"
                      onClick={() => handleRestoreDeleted('course', c.id)}
                      className="px-3 py-1.5 rounded bg-[var(--accent-primary)] text-[var(--text-on-accent)] font-semibold"
                    >
                      Restore Course
                    </button>
                  </div>
                ))
            )}
          </section>

          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Soft-Deleted Lessons</h3>
            {deletedLessons.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No deleted lessons in trash.</p>
            ) : (
              deletedLessons.map((dl) => (
                <div key={dl.id} className="flex items-center justify-between gap-2 text-xs py-2 border-b border-[var(--border-subtle)]">
                  <div>
                    <p className="font-medium text-[var(--text-primary)]">{dl.title}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">{dl.courseTitle}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestoreDeleted('lesson', dl.id)}
                    className="px-3 py-1.5 rounded bg-[var(--accent-primary)] text-[var(--text-on-accent)] font-semibold"
                  >
                    Restore Lesson
                  </button>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {/* PREVIEW AS MEMBER MODAL */}
      {previewMemberOpen && editingLesson && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-[var(--bg-surface)] w-full max-w-3xl max-h-[88vh] rounded-xl border border-[var(--border-subtle)] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <p className="text-xs font-mono text-[var(--accent-text)] uppercase">Preview as Member</p>
                <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">{lTitle}</h3>
              </div>
              <button type="button" onClick={() => setPreviewMemberOpen(false)} className="p-1.5 text-[var(--text-muted)]">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-4">
              {lTrading && (
                <div className="p-3.5 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Trading forex carries a high risk of loss. Content is educational and is not financial advice.</span>
                </div>
              )}
              {lBlocks.map((b) => {
                if (b.type === 'callout') {
                  return (
                    <CalloutBlock
                      key={b.id}
                      variant={b.variant}
                      title={b.title}
                      body={b.body}
                    />
                  );
                }
                if (b.type === 'candle_chart') {
                  return (
                    <CandleChartBlock
                      key={b.id}
                      title={b.title}
                      caption={b.caption}
                      description={b.description}
                      chart={b.chart}
                    />
                  );
                }
                return (
                  <div key={b.id} className="p-4 rounded-lg border border-[var(--border-subtle)] space-y-2">
                    {b.title && <h4 className="font-semibold text-sm text-[var(--text-primary)]">{b.title}</h4>}
                    {b.type === 'rich_text' && <RichTextBlocks content={b.body || ''} />}
                    {b.type !== 'rich_text' && (
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        [{b.type.toUpperCase()} block — {b.originalFilename || b.url || 'Private signed media asset'}]
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
