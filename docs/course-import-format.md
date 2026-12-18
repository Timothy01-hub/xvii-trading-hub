# XVII Course Import Package Format (`xvii-course-import` v1)

This document specifies the JSON format accepted by the Developer-only **Import a course package** tool in the Control Console (`Overview -> Import a course package`). Imported courses and lessons are always saved as **drafts** (`status = 'draft'`) so they can be reviewed and published manually in **Lessons Management**.

---

## 1. Top-Level Structure & Limits

- **Maximum file/payload size**: `2 MB` (`2,097,152` bytes UTF-8).
- **Format**: `"xvii-course-import"`
- **Version**: `1`
- **Modules**: `1` to `12` modules per course package.
- **Lessons**: `1` to `60` total lessons across all modules in the package.
- **Stable Keys (`key`)**:
  - Required on `course.key`, every `modules[].key`, and every `modules[].lessons[].key`.
  - Pattern: `[A-Za-z0-9-]` only, length `1..80`.
  - Every `key` must be unique within the package.
  - Keys are stored internally inside `custom_fields.importKey` to match re-imports without modifying schema.
- **HTML stripping**: HTML tags (`<...>`) are stripped automatically from all imported text fields and private AI notes.

```json
{
  "format": "xvii-course-import",
  "version": 1,
  "course": {
    "key": "placeholder-course-key-01",
    "title": "Placeholder Course Title",
    "description": "Placeholder course overview text (1 to 1,000 characters).",
    "level": "Beginner",
    "categorySlug": "forex-trading",
    "estimatedDurationMinutes": 45,
    "tags": ["placeholder", "charts"],
    "language": "English",
    "freeForEveryone": false
  },
  "modules": [
    {
      "key": "placeholder-mod-01",
      "title": "Module 1: Placeholder Title",
      "description": "Optional module summary (max 400 characters).",
      "lessons": [
        {
          "key": "placeholder-lesson-01",
          "title": "Placeholder Lesson Title",
          "summary": "Optional short lesson summary (max 400 characters).",
          "estimatedMinutes": 10,
          "isFreePreview": false,
          "blocks": [],
          "aiNotes": {
            "objectives": "Placeholder learning goal.",
            "teachingNotes": "Placeholder private notes for the AI Tutor.",
            "keyTerms": "Placeholder term A, Placeholder term B",
            "commonMistakes": "Placeholder mistake to watch for."
          }
        }
      ]
    }
  ]
}
```

---

## 2. Field Rules

### `course`
- `key` *(required)*: `1..80` chars (`[A-Za-z0-9-]+`).
- `title` *(required)*: `1..140` chars.
- `description` *(required)*: `1..1000` chars.
- `level` *(required)*: `"Beginner"` | `"Intermediate"` | `"Advanced"`.
- `categorySlug` *(required)*: Must match an existing active category slug (the importer never creates new categories; default seeded slugs are `forex-trading`, `risk-management`, `trading-psychology`, `crypto`, `other`).
- `estimatedDurationMinutes` *(optional, default `30`)*: Integer `1..2000`.
- `tags` *(optional)*: Array of up to `20` strings (`1..40` chars each).
- `language` *(optional, default `"English"`)*: `1..40` chars.
- `freeForEveryone` *(optional, default `false`)*: When `true`, sets `isFreePreview = true` on all created/updated draft lessons in the package.

### `modules[]` (1–12 items)
- `key` *(required)*: `1..80` chars (`[A-Za-z0-9-]+`), unique in package.
- `title` *(required)*: `1..140` chars, unique within the package (re-imports match existing modules in the same course by exact title).
- `description` *(optional)*: Max `400` chars.
- `lessons[]` *(required)*: Array of lesson objects (total across all modules `1..60`).

### `modules[].lessons[]`
- `key` *(required)*: `1..80` chars (`[A-Za-z0-9-]+`), unique in package.
- `title` *(required)*: `1..140` chars.
- `summary` *(optional)*: Max `400` chars.
- `estimatedMinutes` *(optional, default `10`)*: Integer `1..240`.
- `isFreePreview` *(optional, default `false`)*: Boolean.
- `blocks[]` *(required)*: `0..100` blocks per lesson (allowed block types listed below).
- `aiNotes` *(optional)*: Private per-lesson AI Tutor guidance (`objectives` <= 2,000 chars, `teachingNotes` <= 20,000 chars, `keyTerms` <= 4,000 chars, `commonMistakes` <= 4,000 chars).

---

## 3. Supported Lesson Block Types

Only four block types are permitted in import packages (`image`, `video`, `pdf`, and `quiz` blocks are rejected):

### A. `rich_text`
Renders safely via React formatting (`RichTextBlocks.tsx`):
- `id` *(optional)*: Auto-generated if omitted.
- `title` *(optional)*: `<= 140` chars.
- `body` *(required)*: `1..15000` chars. Supported line syntax:
  - `## Heading` — Section heading (`h3`)
  - `### Subheading` — Subheading (`h4`)
  - `- Item` or `* Item` — Bullet list items
  - `**bold phrase**` — Inline bold emphasis
  - Blank lines separate paragraphs and lists.

### B. `callout`
- `id` *(optional)*: Auto-generated if omitted.
- `variant` *(required)*: `"tip"` | `"warning"` | `"story"` | `"remember"`.
- `title` *(optional)*: `<= 100` chars.
- `body` *(required)*: Plain text, `5..600` chars.

### C. `candle_chart`
- `id` *(optional)*: Auto-generated if omitted.
- `title` *(optional)*: `<= 120` chars.
- `caption` *(optional)*: `<= 300` chars.
- `description` *(required)*: Plain text describing the chart for accessibility and the AI Tutor (`20..600` chars).
- `chart` *(required, serialized JSON `<= 20,000` chars)*:
  - `candles`: `3..60` objects `{ o, h, l, c }` where `0 <= price <= 1,000,000`, `h >= max(o, c)`, `l <= min(o, c)`.
  - `annotations` *(optional, max `30`)*:
    - `label`: `{ id, type: "label", candle, text (1..80), position: "above"|"below", anchor? }`
    - `highlight`: `{ id, type: "highlight", from, to }` (`0 <= from <= to < candles.length`)
    - `hline`: `{ id, type: "hline", price, text? }`
    - `trendline`: `{ id, type: "trendline", fromCandle, fromPrice, toCandle, toPrice, text? }` (`fromCandle != toCandle`)
    - `arrow`: `{ id, type: "arrow", candle, price, direction: "up"|"down", text? }`
  - `steps` *(optional, max `12`)*: `{ text (5..300), revealCandles (1..candles.length), show: string[] }` (annotation IDs referenced in `show` must exist in `annotations`).
  - `challenge` *(optional)*: `{ prompt (5..200), correctCandles: number[] }` (unique valid candle indices).

### D. `external_link`
- `id` *(optional)*: Auto-generated if omitted.
- `title` *(optional)*: `<= 140` chars.
- `url` *(required)*: Valid `https://` URL (`1..500` chars).
- `description` *(optional)*: `<= 400` chars.

---

## 4. Import Modes & Safety Guarantees

- **`create_only` (default)**: Creates missing draft course, modules, lessons (v1), and `aiNotes`. Previously imported items matched by `key` are skipped untouched.
- **`update_drafts`**: Updates previously imported lessons that are **still in `status = 'draft'`** (bumping `current_version`, recording a new `lesson_versions` row, and updating `aiNotes`). Any lesson in `published`, `scheduled`, or `archived` status is **never** modified and is reported as `skipped: already published`.
- **All-or-nothing transaction**: If any validation rule fails or an unexpected database error occurs during apply, the entire import rolls back with zero partial rows written.
