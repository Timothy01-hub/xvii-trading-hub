# Chat, support & live classes

- routes.ts: REST + SSE API under /api/chat/* (mounted from server/routes.ts createFoundationRouter).
- service.ts: settings, room access/entitlements, bans/mutes, escalation, Jitsi live-class links, retention cleanup.
- filter.ts: moderation filter (profanity, links, phone numbers, emails, scam phrases, custom rules), display-name rules,
  signed attachment tokens, image sniffing and upload to the PRIVATE Supabase bucket chat-attachments-private.
- Tables: initChatTables() in server/db.ts (DO SQLite). Supabase mirror: supabase/migrations/0007_chat_and_live_classes.sql.
- Tests: tests/chat.test.ts (npm test).
