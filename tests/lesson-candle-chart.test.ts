// Tests for `callout` and `candle_chart` lesson blocks, presets, SVG geometry, AI tutor context, and lesson routes.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-candle-chart-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;

const users: Record<string, { id: string; token: string }> = {};
const ids = {
  courseId: 'course-candle-chart-test',
  moduleId: 'mod-candle-chart-test',
};

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  initDatabase();

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
  const permMap = new Map(permRows.map((p) => [p.code, p.id]));

  let seq = 800;
  const mk = (key: string, role: string, perms: string[], name: string) => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@candle-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', 'active')`
    ).run(id, `role-${role}`, name, phone, email, `8000${seq}/10/1`);

    for (const code of perms) {
      const permId = permMap.get(code);
      if (permId) {
        db.prepare(
          `INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
           VALUES (?, ?, ?, 1, ?)`
        ).run(uid(), id, permId, id);
      }
    }

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-test', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), new Date(Date.now() + 86_400_000).toISOString());

    users[key] = { id, token };
    return id;
  };

  mk('editorStaff', 'staff', ['lessons.create', 'lessons.edit', 'lessons.publish'], 'Curriculum Author');
  const memberId = mk('paidMember', 'member', [], 'Paid Active Learner');

  const futureIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-premium', 'active', datetime('now'), ?)`
  ).run(uid(), memberId, futureIso);
  db.prepare(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date)
     VALUES (?, ?, 'plan-premium', 'active', datetime('now'), ?)`
  ).run(uid(), memberId, futureIso);

  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, status, published_at, allowed_plan_slugs, sort_order)
     VALUES (?, 'cat-forex-trading', 'candle-chart-test-course', 'Chart Visuals Course', 'Test course', 'Beginner', 30, 'published', datetime('now'), '["free_trial","standard","premium"]', 99)`
  ).run(ids.courseId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Module One', 'Test module', 1)`
  ).run(ids.moduleId, ids.courseId);

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', createFoundationRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(userKey: string | null, method: string, p: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (userKey) headers.authorization = `Bearer ${users[userKey].token}`;
  const r = await fetch(base + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}

test('all 6 presets have 18-30 made-up candles and pass server validation', async () => {
  const { validateLessonBlocksForSave } = await import('../server/lessons/candle-chart.ts');
  const { CANDLE_CHART_PRESETS } = await import('../src/lib/candlePresets.ts');

  assert.equal(CANDLE_CHART_PRESETS.length, 6);
  const expectedNames = [
    'Candle anatomy',
    'Bullish engulfing',
    'Bearish engulfing',
    'Hammer',
    'Doji',
    'Uptrend structure',
  ];
  assert.deepEqual(
    CANDLE_CHART_PRESETS.map((p) => p.name),
    expectedNames
  );

  for (const preset of CANDLE_CHART_PRESETS) {
    assert.ok(
      preset.chart.candles.length >= 18 && preset.chart.candles.length <= 30,
      `Preset "${preset.name}" should have 18-30 candles, found ${preset.chart.candles.length}`
    );
  }

  const blocks = CANDLE_CHART_PRESETS.map((preset, idx) => ({
    id: `preset-${idx}`,
    type: 'candle_chart',
    title: preset.title,
    caption: preset.caption,
    description: preset.description,
    chart: preset.chart,
  }));

  const res = validateLessonBlocksForSave(blocks);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
});

test('validateCalloutBlock enforces variants, lengths, and strips HTML tags', async () => {
  const { validateCalloutBlock } = await import('../server/lessons/candle-chart.ts');

  for (const variant of ['tip', 'warning', 'story', 'remember']) {
    const res = validateCalloutBlock({
      id: `c-${variant}`,
      type: 'callout',
      variant,
      title: '<b>Quick Note</b>',
      body: '<script>alert(1)</script>Always measure risk per trade first.',
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.block.title, 'Quick Note');
      assert.equal(res.block.body, 'alert(1)Always measure risk per trade first.');
    }
  }

  assert.equal(
    validateCalloutBlock({ id: 'c1', type: 'callout', variant: 'danger', body: 'Valid body text.' }).ok,
    false
  );
  assert.equal(
    validateCalloutBlock({ id: 'c2', type: 'callout', variant: 'tip', body: 'Hi' }).ok,
    false
  );
  assert.equal(
    validateCalloutBlock({ id: 'c3', type: 'callout', variant: 'tip', title: 'x'.repeat(101), body: 'Valid body.' }).ok,
    false
  );
});

test('validateCandleChartBlock enforces OHLC rules, limits, annotation refs, HTML stripping, and preserves other blocks', async () => {
  const { validateCandleChartBlock, validateLessonBlocksForSave } = await import('../server/lessons/candle-chart.ts');

  const validCandles = [
    { o: 100, h: 104, l: 99, c: 103 },
    { o: 103, h: 106, l: 102, c: 105 },
    { o: 105, h: 108, l: 104, c: 106 },
    { o: 106, h: 110, l: 105, c: 109 },
  ];

  // Valid block with all 5 annotation types, steps, challenge, and HTML stripping
  const good = validateCandleChartBlock({
    id: 'ch-ok',
    type: 'candle_chart',
    title: '<em>Engulfing</em> demo',
    caption: '<p>Short caption</p>',
    description: '<div>Fake description long enough for the AI tutor and accessibility.</div>',
    chart: {
      candles: validCandles,
      annotations: [
        { id: 'a1', type: 'label', candle: 1, text: '<b>Peak</b>', position: 'above' },
        { id: 'a2', type: 'highlight', from: 0, to: 2 },
        { id: 'a3', type: 'hline', price: 101, text: '<i>Floor</i>' },
        { id: 'a4', type: 'trendline', fromCandle: 0, fromPrice: 99, toCandle: 3, toPrice: 105, text: 'Trend' },
        { id: 'a5', type: 'arrow', candle: 3, price: 105, direction: 'up', text: 'Move' },
      ],
      steps: [{ text: '<strong>Watch</strong> price climb cleanly.', revealCandles: 4, show: ['a1', 'a3'] }],
      challenge: { prompt: 'Tap candle two or four.', correctCandles: [1, 3] },
    },
  });
  assert.equal(good.ok, true, good.ok ? '' : good.error);
  if (good.ok) {
    assert.equal(good.block.title, 'Engulfing demo');
    assert.equal(good.block.caption, 'Short caption');
    assert.equal(good.block.description, 'Fake description long enough for the AI tutor and accessibility.');
  }

  // Valid chart omitting steps completely
  const noSteps = validateCandleChartBlock({
    id: 'ch-nosteps',
    type: 'candle_chart',
    description: 'Static candlestick diagram showing three sample bars without steps.',
    chart: { candles: validCandles.slice(0, 3) },
  });
  assert.equal(noSteps.ok, true);

  // Too few candles (< 3)
  assert.equal(
    validateCandleChartBlock({
      id: 'ch-few',
      type: 'candle_chart',
      description: 'Valid description of at least twenty characters.',
      chart: { candles: validCandles.slice(0, 2) },
    }).ok,
    false
  );

  // High below close on candle 4 -> clear block-named error
  const badHigh = validateCandleChartBlock({
    id: 'ch-badh',
    type: 'candle_chart',
    title: 'Engulfing demo',
    description: 'Valid description of at least twenty characters.',
    chart: {
      candles: [
        { o: 100, h: 104, l: 99, c: 103 },
        { o: 103, h: 105, l: 101, c: 104 },
        { o: 104, h: 106, l: 102, c: 105 },
        { o: 105, h: 106, l: 104, c: 109 }, // h < c on candle 4
      ],
    },
  });
  assert.equal(badHigh.ok, false);
  if (!badHigh.ok) {
    assert.ok(badHigh.error.includes('Engulfing demo'));
    assert.ok(badHigh.error.includes('candle 4'));
  }

  // Step references non-existent annotation id
  assert.equal(
    validateCandleChartBlock({
      id: 'ch-badref',
      type: 'candle_chart',
      description: 'Valid description of at least twenty characters.',
      chart: {
        candles: validCandles,
        annotations: [{ id: 'a1', type: 'hline', price: 100 }],
        steps: [{ text: 'First reveal step', revealCandles: 2, show: ['missing-id'] }],
      },
    }).ok,
    false
  );

  // Duplicate annotation id
  assert.equal(
    validateCandleChartBlock({
      id: 'ch-dupid',
      type: 'candle_chart',
      description: 'Valid description of at least twenty characters.',
      chart: {
        candles: validCandles,
        annotations: [
          { id: 'dup', type: 'hline', price: 100 },
          { id: 'dup', type: 'highlight', from: 0, to: 1 },
        ],
      },
    }).ok,
    false
  );

  // Over 20,000 char JSON limit (60 candles + 30 max-length annotation IDs referenced across 12 steps)
  const longIds = Array.from({ length: 30 }, (_, idx) => `${String(idx).padStart(2, '0')}-${'z'.repeat(60)}`);
  assert.equal(
    validateCandleChartBlock({
      id: 'ch-huge',
      type: 'candle_chart',
      description: 'Valid description of at least twenty characters.',
      chart: {
        candles: Array.from({ length: 60 }, () => ({ o: 100.1234, h: 105.5678, l: 98.1234, c: 104.4321 })),
        annotations: longIds.map((annId) => ({
          id: annId,
          type: 'label',
          candle: 0,
          position: 'above',
          text: 'A'.repeat(80),
        })),
        steps: Array.from({ length: 12 }, () => ({
          text: 'B'.repeat(300),
          revealCandles: 60,
          show: longIds,
        })),
        challenge: {
          prompt: 'C'.repeat(200),
          correctCandles: [0, 1, 2, 3],
        },
      },
    }).ok,
    false
  );

  // Non-chart blocks pass untouched
  const mixed = validateLessonBlocksForSave([
    { id: 'r1', type: 'rich_text', title: 'Intro', body: 'Hello' },
    { id: 'q1', type: 'quiz', title: 'Quiz' },
  ]);
  assert.equal(mixed.ok, true);
  if (mixed.ok) {
    assert.equal(mixed.blocks[0].type, 'rich_text');
    assert.equal(mixed.blocks[1].type, 'quiz');
  }
});

test('candleChartGeometry computes 8% price range, priceToY, candleX, and handles flat candles & zero range', async () => {
  const {
    DEFAULT_PLOT_RECT,
    computePriceRange,
    priceToY,
    candleX,
    computeCandleShape,
  } = await import('../src/lib/candleChartGeometry.ts');

  const candles = [
    { o: 100, h: 110, l: 100, c: 108 },
    { o: 108, h: 109, l: 101, c: 102 },
    { o: 105, h: 107, l: 103, c: 105 }, // flat o === c
  ];
  const annotations = [{ id: 'h1', type: 'hline' as const, price: 98, text: 'Support' }];
  const pr = computePriceRange(candles, annotations);
  // rawMin = 98 (from hline), rawMax = 110 -> span = 12, 8% pad = 0.96
  assert.ok(Math.abs(pr.min - (98 - 12 * 0.08)) < 1e-6);
  assert.ok(Math.abs(pr.max - (110 + 12 * 0.08)) < 1e-6);

  const highY = priceToY(110, pr, DEFAULT_PLOT_RECT);
  const lowY = priceToY(98, pr, DEFAULT_PLOT_RECT);
  assert.ok(highY < lowY);

  const x0 = candleX(0, 3, DEFAULT_PLOT_RECT);
  const x2 = candleX(2, 3, DEFAULT_PLOT_RECT);
  assert.ok(x0.xCenter < x2.xCenter);

  const s0 = computeCandleShape(candles[0], 0, 3, pr, DEFAULT_PLOT_RECT);
  const s1 = computeCandleShape(candles[1], 1, 3, pr, DEFAULT_PLOT_RECT);
  const s2 = computeCandleShape(candles[2], 2, 3, pr, DEFAULT_PLOT_RECT);
  assert.equal(s0.bullish, true);
  assert.equal(s1.bullish, false);
  assert.equal(s2.flat, true);
  assert.ok(s2.bodyRect.height > 0);
  assert.ok(s2.wickLine.y1 < s2.wickLine.y2);

  // Zero price range: all candles identical at 50
  const flatRange = computePriceRange([
    { o: 50, h: 50, l: 50, c: 50 },
    { o: 50, h: 50, l: 50, c: 50 },
    { o: 50, h: 50, l: 50, c: 50 },
  ]);
  assert.ok(flatRange.range > 0);
  assert.ok(Number.isFinite(priceToY(50, flatRange, DEFAULT_PLOT_RECT)));
});

test('buildLessonTutorContext includes chart title, description, and step.text without candle numbers, plus callout title and body', async () => {
  const { buildLessonTutorContext } = await import('../server/lesson-tutor.ts');
  const { loadLessonForTutorAccessCheck } = await import('../server/lessons/service.ts');
  const { CANDLE_CHART_PRESETS } = await import('../src/lib/candlePresets.ts');
  const { uid } = await import('../server/db.ts');

  const lessonId = `lesson-ctx-${uid()}`;
  const preset = CANDLE_CHART_PRESETS[1];
  const blocks = [
    {
      id: 'b-callout',
      type: 'callout',
      variant: 'warning',
      title: 'FAKE_CALLOUT_TITLE_ALPHA',
      body: 'FAKE_CALLOUT_BODY_BETA explained simply.',
    },
    {
      id: 'b-chart',
      type: 'candle_chart',
      title: 'FAKE_CHART_TITLE_GAMMA',
      caption: 'Ignored caption marker',
      description: 'FAKE_CHART_DESCRIPTION_DELTA describing structure.',
      chart: preset.chart,
    },
  ];

  dbRef
    .prepare(
      `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
       VALUES (?, ?, ?, ?, 'Callout & Chart Context Lesson', 'Testing tutor extraction', 10, ?, 0, 1, 'published', 5)`
    )
    .run(lessonId, ids.courseId, ids.moduleId, lessonId, JSON.stringify(blocks));

  const source = loadLessonForTutorAccessCheck({
    lessonId,
    userId: users.paidMember.id,
    roleSlug: 'member',
    permissions: [],
  });
  assert.ok(source && source.allowed);

  const ctx = buildLessonTutorContext(source);
  assert.equal(ctx.ready, true);
  assert.ok(ctx.material.includes('FAKE_CALLOUT_TITLE_ALPHA'));
  assert.ok(ctx.material.includes('FAKE_CALLOUT_BODY_BETA explained simply.'));
  assert.ok(ctx.material.includes('FAKE_CHART_TITLE_GAMMA'));
  assert.ok(ctx.material.includes('FAKE_CHART_DESCRIPTION_DELTA describing structure.'));
  assert.ok(ctx.material.includes(preset.chart.steps![0].text));
  assert.ok(!ctx.material.includes(String(preset.chart.candles[0].h)), 'Must omit candle prices');
});

test('lesson create/update routes validate and sanitize callout + candle_chart blocks and player route returns them', async () => {
  const { CANDLE_CHART_PRESETS } = await import('../src/lib/candlePresets.ts');
  const preset = CANDLE_CHART_PRESETS[0];

  const badCreate = await call('editorStaff', 'POST', '/lessons/admin/lessons', {
    courseId: ids.courseId,
    moduleId: ids.moduleId,
    title: 'Bad Chart Lesson',
    summary: 'Invalid chart should be rejected',
    blocks: [
      {
        id: 'bad-1',
        type: 'candle_chart',
        title: 'Broken',
        description: 'Description long enough for validation check.',
        chart: {
          candles: [
            { o: 100, h: 105, l: 99, c: 103 },
            { o: 103, h: 106, l: 101, c: 104 },
            { o: 104, h: 102, l: 100, c: 101 }, // h < o
          ],
        },
      },
    ],
  });
  assert.equal(badCreate.status, 400);

  const goodCreate = await call('editorStaff', 'POST', '/lessons/admin/lessons', {
    courseId: ids.courseId,
    moduleId: ids.moduleId,
    title: 'Visual Chart & Callout Lesson',
    summary: 'Clean educational sequence',
    blocks: [
      {
        id: 'c-1',
        type: 'callout',
        variant: 'remember',
        title: '<b>Remember This</b>',
        body: '<i>Open, High, Low, Close</i> tell you who controlled the bar.',
      },
      {
        id: 'ch-1',
        type: 'candle_chart',
        title: preset.title,
        caption: preset.caption,
        description: preset.description,
        chart: preset.chart,
      },
    ],
  });
  assert.equal(goodCreate.status, 201);
  const created = JSON.parse(goodCreate.text);
  const lessonId = created.id;
  assert.ok(lessonId);

  const updateRes = await call('editorStaff', 'PUT', `/lessons/admin/lessons/${lessonId}`, {
    title: 'Visual Chart & Callout Lesson',
    summary: 'Clean educational sequence',
    estimatedMinutes: 12,
    status: 'published',
    blocks: [
      {
        id: 'c-1',
        type: 'callout',
        variant: 'tip',
        title: 'Updated Tip',
        body: 'Walk through the animated steps before answering Spot It.',
      },
      {
        id: 'ch-1',
        type: 'candle_chart',
        title: preset.title,
        caption: preset.caption,
        description: preset.description,
        chart: preset.chart,
      },
    ],
  });
  assert.equal(updateRes.status, 200);

  const playRes = await call('paidMember', 'GET', `/lessons/play/${lessonId}`);
  assert.equal(playRes.status, 200);
  const playJson = JSON.parse(playRes.text);
  assert.equal(playJson.lesson.blocks.length, 2);
  assert.equal(playJson.lesson.blocks[0].type, 'callout');
  assert.equal(playJson.lesson.blocks[0].variant, 'tip');
  assert.equal(playJson.lesson.blocks[1].type, 'candle_chart');
  assert.equal(playJson.lesson.blocks[1].chart.candles.length, preset.chart.candles.length);
  assert.equal(playJson.lesson.blocks[1].chart.steps.length, preset.chart.steps!.length);
});
