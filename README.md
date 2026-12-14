# NEXCHAT

A responsive, dark-first messaging app built with React, TypeScript, Vite, and Supabase. NEXCHAT pairs a quiet, premium interface with conversation-scoped access controls; it does not use demo accounts or simulated chat data.

## What works

- Email/password sign-up and sign-in, email verification, Google OAuth, password recovery, persistent Supabase sessions, and sign-out.
- Unique usernames and editable profile names, profile photos, and light/dark theme preference.
- Direct conversations by username and group creation by username list.
- Persisted messages with Supabase Realtime updates, ephemeral typing indicators, replies, edits, deletes, emoji reactions, unread counts, and read receipts.
- Conversation search, private file uploads (up to 25 MB), and signed download links.
- Live online indicators through Supabase Realtime Presence.

The schema also includes foundations for friend requests, statuses, notifications, and blocks, but these do not yet have end-user flows. Calls/WebRTC, stories, forwarding, message requests, account deletion/session management, group-member administration, push notifications, rate limiting beyond Supabase Auth's configured limits, and end-to-end encryption are not implemented. No calling controls are shown as functional. Database RLS protects access to stored records; messages are not end-to-end encrypted.

## Requirements

- Node.js 20.19+ or 22.12+
- A Supabase project

## Local setup

1. Install dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env` and set your Supabase project URL and **publishable/anon key**:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-public-anon-key
   ```

   These are browser-visible project settings; never put a `service_role` key in this app or in a `VITE_` variable.

3. Run `supabase/schema.sql` once in the Supabase SQL Editor. It creates the tables, signup profile trigger, direct/group conversation RPCs, private storage buckets, indexes, Realtime authorization, and RLS policies.

4. In **Database → Publications**, enable `messages` and `conversation_members` in `supabase_realtime` for message delivery and read receipts. Realtime Presence and private Broadcast authorization are covered by the SQL policies.

5. In **Authentication → URL Configuration**, set the local site URL to `http://localhost:5173` and add it to the redirect allow list. Enable email sign-ups and configure SMTP for production verification/reset messages.

6. To enable Google sign-in, configure the Google OAuth provider in Supabase with your Google client ID/secret and add Supabase's callback URL in Google Cloud. Keep the provider secret in Supabase, not in this repository.

7. Start the app:

   ```sh
   npm run dev
   ```

   Open `http://localhost:5173`. Create two accounts in separate browser sessions to verify direct and group conversations.

## Scripts

```sh
npm run dev       # local development
npm run build     # TypeScript project check + production build
npm run preview   # serve the production build locally
npm run lint      # Oxlint
```

## Security notes

- All application tables have RLS enabled. Conversations, member rosters, messages, reactions, and attachment metadata are scoped to their authorized members.
- Direct/group creation is done through security-definer RPCs with fixed search paths; clients cannot directly insert conversations or membership records.
- `conversation_members` clients can update only their own `last_read_at` column. Message updates are restricted to message authors.
- Attachments are held in a private bucket. Access is checked against conversation membership and downloads use short-lived signed URLs. Profile photos are intentionally public.
- Supabase Auth handles credential storage and session refresh. Configure production redirect URLs, SMTP, OAuth, and Auth rate limits in the Supabase dashboard.
- The SQL is an initial schema for a new project, not a versioned migration system. Review it and test policy changes in a non-production project before deploying.
