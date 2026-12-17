// Pure, DB-free and AI-free helpers for AI Tutor "Scenario" practice mode.
import { parseQuizJson, type TutorQuizDifficulty } from './lesson-tutor-quiz-core.ts';

export { parseQuizJson };

export type ScenarioVerdict = 'strong' | 'good' | 'needs_work';
export type ScenarioLevel = 'rookie' | 'analyst' | 'strategist';
export type ScenarioDifficulty = TutorQuizDifficulty;

export interface ValidatedScenario {
  scenario: string;
  question: string;
  rubric: [string, string, string];
  modelAnswer: string;
}

export interface ValidatedScenarioEvaluation {
  covered: [boolean, boolean, boolean];
  feedback: string;
  tip: string;
}

function stripHtmlAndTrim(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countWords(text: string): number {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function validateScenario(obj: unknown): ValidatedScenario | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;

  if (typeof record.scenario !== 'string') return null;
  const scenario = stripHtmlAndTrim(record.scenario);
  if (scenario.length < 60 || scenario.length > 600) return null;

  if (typeof record.question !== 'string') return null;
  const question = stripHtmlAndTrim(record.question);
  if (question.length < 10 || question.length > 200) return null;

  if (!Array.isArray(record.rubric) || record.rubric.length !== 3) return null;
  const cleanRubric: string[] = [];
  for (const item of record.rubric) {
    if (typeof item !== 'string') return null;
    const cleaned = stripHtmlAndTrim(item);
    if (cleaned.length < 10 || cleaned.length > 200) return null;
    cleanRubric.push(cleaned);
  }

  const uniqueRubric = new Set(cleanRubric.map((r) => r.toLowerCase()));
  if (uniqueRubric.size !== 3) return null;

  if (typeof record.modelAnswer !== 'string') return null;
  const modelAnswer = stripHtmlAndTrim(record.modelAnswer);
  if (modelAnswer.length < 40 || modelAnswer.length > 600) return null;

  return {
    scenario,
    question,
    rubric: [cleanRubric[0], cleanRubric[1], cleanRubric[2]],
    modelAnswer,
  };
}

export function validateEvaluation(obj: unknown): ValidatedScenarioEvaluation | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;

  if (!Array.isArray(record.covered) || record.covered.length !== 3) return null;
  if (!record.covered.every((item) => typeof item === 'boolean')) return null;

  if (typeof record.feedback !== 'string') return null;
  const feedback = stripHtmlAndTrim(record.feedback);
  if (feedback.length < 10 || feedback.length > 500) return null;

  if (typeof record.tip !== 'string') return null;
  const tip = stripHtmlAndTrim(record.tip);
  if (tip.length > 200) return null;

  return {
    covered: [record.covered[0], record.covered[1], record.covered[2]],
    feedback,
    tip,
  };
}

export function verdictFromCovered(covered: readonly boolean[]): ScenarioVerdict {
  const hits = covered.filter((c) => c === true).length;
  if (hits >= 3) return 'strong';
  if (hits === 2) return 'good';
  return 'needs_work';
}

export function pointsForVerdict(verdict: ScenarioVerdict): number {
  switch (verdict) {
    case 'strong':
      return 3;
    case 'good':
      return 2;
    case 'needs_work':
    default:
      return 1;
  }
}

export function computeScenarioLevel(params: {
  attempts: number;
  strong: number;
  good: number;
  points: number;
}): ScenarioLevel {
  const attempts = Math.max(0, Math.floor(params.attempts || 0));
  const points = Math.max(0, Number(params.points) || 0);

  if (attempts < 2) return 'rookie';
  if (attempts >= 5 && Math.round(points * 10) >= attempts * 23) return 'strategist';
  return 'analyst';
}

export function pickScenarioDifficulty(params: {
  courseLevel: string;
  consecutiveGood: number;
  lastWasNeedsWork: boolean | number;
}): ScenarioDifficulty {
  const level = String(params.courseLevel || '').trim().toLowerCase();
  let idx = level === 'advanced' ? 2 : level === 'intermediate' ? 1 : 0;

  if (Boolean(params.lastWasNeedsWork)) {
    idx = Math.max(0, idx - 1);
  } else if (Number(params.consecutiveGood || 0) >= 3) {
    idx = Math.min(2, idx + 1);
  }

  return (['easy', 'medium', 'hard'] as const)[idx];
}
