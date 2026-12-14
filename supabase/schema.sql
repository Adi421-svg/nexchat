-- NEXCHAT core schema. Run once in the Supabase SQL editor for a new project.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[A-Za-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  avatar_url text,
  status_text text check (char_length(status_text) <= 80),
  is_online boolean not null default false,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct', 'group')),
  title text check (title is null or char_length(title) between 1 and 60),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  content text check (content is null or char_length(content) <= 10000),
  reply_to uuid references public.messages (id) on delete set null,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

-- Attachment metadata is private and is only readable by conversation members.
create table if not exists public.attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  content_type text not null,
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  created_at timestamptz not null default now()
);

create table if not exists public.message_reactions (
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  emoji text not null check (char_length(emoji) <= 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

create table if not exists public.friendships (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

create table if not exists public.user_statuses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  content text not null check (char_length(content) between 1 and 280),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.blocked_users (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create index if not exists conversation_members_user_idx on public.conversation_members (user_id);
create unique index if not exists profiles_username_ci_unique on public.profiles (lower(username));
create index if not exists messages_conversation_created_idx on public.messages (conversation_id, created_at desc);
create index if not exists notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index if not exists statuses_expiry_idx on public.user_statuses (expires_at);

create or replace function public.create_profile_for_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  base_username text;
  chosen_username text;
begin
  base_username := lower(regexp_replace(coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1), 'member'), '[^a-zA-Z0-9_]', '', 'g'));
  base_username := left(base_username, 17);
  if length(base_username) < 3 then base_username := 'member'; end if;
  perform pg_advisory_xact_lock(hashtextextended(base_username, 0));
  chosen_username := base_username;
  if exists (select 1 from public.profiles where lower(username) = chosen_username) then
    chosen_username := base_username || '_' || left(replace(new.id::text, '-', ''), 6);
  end if;
  insert into public.profiles (id, username, display_name, avatar_url)
  values (
    new.id,
    chosen_username,
    left(coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1), 'Member'), 60),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute function public.create_profile_for_new_user();
revoke all on function public.create_profile_for_new_user() from public, anon, authenticated;

create or replace function public.is_conversation_member(conversation uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.conversation_members
    where conversation_id = $1 and user_id = auth.uid()
  );
$$;
revoke all on function public.is_conversation_member(uuid) from public, anon;

create or replace function public.touch_conversation()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end;
$$;
revoke all on function public.touch_conversation() from public, anon, authenticated;
drop trigger if exists messages_touch_conversation on public.messages;
create trigger messages_touch_conversation after insert on public.messages
for each row execute function public.touch_conversation();

create or replace function public.get_or_create_direct_conversation(target_username text)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  target_id uuid;
  conversation uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select id into target_id from public.profiles where lower(username) = lower(trim(leading '@' from target_username));
  if target_id is null then raise exception 'No NEXCHAT user found with that username'; end if;
  if target_id = auth.uid() then raise exception 'You cannot start a conversation with yourself'; end if;
  if exists (select 1 from public.blocked_users where
    (blocker_id = auth.uid() and blocked_id = target_id) or (blocker_id = target_id and blocked_id = auth.uid())) then
    raise exception 'This conversation is unavailable';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(least(auth.uid()::text, target_id::text) || ':' || greatest(auth.uid()::text, target_id::text), 0));
  select mine.conversation_id into conversation
  from public.conversation_members mine
  join public.conversation_members theirs on theirs.conversation_id = mine.conversation_id
  join public.conversations c on c.id = mine.conversation_id and c.kind = 'direct'
  where mine.user_id = auth.uid() and theirs.user_id = target_id
  limit 1;
  if conversation is not null then return conversation; end if;

  insert into public.conversations (kind, created_by) values ('direct', auth.uid()) returning id into conversation;
  insert into public.conversation_members (conversation_id, user_id, role)
    values (conversation, auth.uid(), 'admin'), (conversation, target_id, 'member');
  return conversation;
end;
$$;
revoke all on function public.get_or_create_direct_conversation(text) from public, anon;

create or replace function public.create_group_conversation(group_title text, member_usernames text[])
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  conversation uuid;
  handle text;
  member_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if length(trim(group_title)) not between 1 and 60 then raise exception 'Group name must be between 1 and 60 characters'; end if;
  if coalesce(array_length(member_usernames, 1), 0) < 1 or array_length(member_usernames, 1) > 49 then
    raise exception 'Add between 1 and 49 other members';
  end if;
  insert into public.conversations (kind, title, created_by) values ('group', trim(group_title), auth.uid()) returning id into conversation;
  insert into public.conversation_members (conversation_id, user_id, role) values (conversation, auth.uid(), 'admin');
  foreach handle in array member_usernames loop
    select id into member_id from public.profiles where lower(username) = lower(trim(leading '@' from handle));
    if member_id is null then raise exception 'No NEXCHAT user found with username: %', handle; end if;
    if member_id = auth.uid() then continue; end if;
    if exists (select 1 from public.blocked_users where
      (blocker_id = auth.uid() and blocked_id = member_id) or (blocker_id = member_id and blocked_id = auth.uid())) then
      raise exception 'A selected member is unavailable';
    end if;
    insert into public.conversation_members (conversation_id, user_id, role) values (conversation, member_id, 'member')
      on conflict do nothing;
  end loop;
  return conversation;
end;
$$;
revoke all on function public.create_group_conversation(text, text[]) from public, anon;

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.attachments enable row level security;
alter table public.message_reactions enable row level security;
alter table public.friendships enable row level security;
alter table public.user_statuses enable row level security;
alter table public.notifications enable row level security;
alter table public.blocked_users enable row level security;

drop policy if exists "Profiles visible to authenticated users" on public.profiles;
create policy "Profiles visible to authenticated users" on public.profiles for select to authenticated using (true);
drop policy if exists "Users create their profile" on public.profiles;
create policy "Users create their profile" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "Users update their profile" on public.profiles;
create policy "Users update their profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "Members read conversations" on public.conversations;
create policy "Members read conversations" on public.conversations for select to authenticated using (public.is_conversation_member(id));
drop policy if exists "Members read roster" on public.conversation_members;
create policy "Members read roster" on public.conversation_members for select to authenticated using (public.is_conversation_member(conversation_id));
drop policy if exists "Users update own read marker" on public.conversation_members;
create policy "Users update own read marker" on public.conversation_members for update to authenticated using (user_id = auth.uid() and public.is_conversation_member(conversation_id)) with check (user_id = auth.uid());
revoke update on public.conversation_members from authenticated;
grant update (last_read_at) on public.conversation_members to authenticated;

drop policy if exists "Members read messages" on public.messages;
create policy "Members read messages" on public.messages for select to authenticated using (public.is_conversation_member(conversation_id));
drop policy if exists "Members send as self" on public.messages;
create policy "Members send as self" on public.messages for insert to authenticated with check (
  sender_id = auth.uid()
  and public.is_conversation_member(conversation_id)
  and (reply_to is null or exists (
    select 1 from public.messages replied
    where replied.id = reply_to and replied.conversation_id = conversation_id
  ))
);
drop policy if exists "Replies stay within the conversation" on public.messages;
drop policy if exists "Authors edit their messages" on public.messages;
create policy "Authors edit their messages" on public.messages for update to authenticated using (sender_id = auth.uid() and public.is_conversation_member(conversation_id)) with check (sender_id = auth.uid());
drop policy if exists "Authors delete their messages" on public.messages;
create policy "Authors delete their messages" on public.messages for delete to authenticated using (sender_id = auth.uid() and public.is_conversation_member(conversation_id));
revoke update on public.messages from authenticated;
grant update (content, edited_at) on public.messages to authenticated;

drop policy if exists "Members read attachments" on public.attachments;
create policy "Members read attachments" on public.attachments for select to authenticated using (
  exists (select 1 from public.messages m where m.id = message_id and public.is_conversation_member(m.conversation_id))
);
drop policy if exists "Members add attachments" on public.attachments;
create policy "Members add attachments" on public.attachments for insert to authenticated with check (
  exists (select 1 from public.messages m where m.id = message_id and m.sender_id = auth.uid() and public.is_conversation_member(m.conversation_id))
);

drop policy if exists "Members read reactions" on public.message_reactions;
create policy "Members read reactions" on public.message_reactions for select to authenticated using (
  exists (select 1 from public.messages m where m.id = message_id and public.is_conversation_member(m.conversation_id))
);
drop policy if exists "Users react as self" on public.message_reactions;
create policy "Users react as self" on public.message_reactions for insert to authenticated with check (
  user_id = auth.uid() and exists (select 1 from public.messages m where m.id = message_id and public.is_conversation_member(m.conversation_id))
);
drop policy if exists "Users remove own reactions" on public.message_reactions;
create policy "Users remove own reactions" on public.message_reactions for delete to authenticated using (user_id = auth.uid());

drop policy if exists "Users read their friendships" on public.friendships;
create policy "Users read their friendships" on public.friendships for select to authenticated using (requester_id = auth.uid() or addressee_id = auth.uid());
drop policy if exists "Users send friend requests" on public.friendships;
create policy "Users send friend requests" on public.friendships for insert to authenticated with check (requester_id = auth.uid());
drop policy if exists "Addressee responds to requests" on public.friendships;
create policy "Addressee responds to requests" on public.friendships for update to authenticated using (addressee_id = auth.uid()) with check (addressee_id = auth.uid());
revoke update on public.friendships from authenticated;
grant update (status) on public.friendships to authenticated;
drop policy if exists "Users manage their statuses" on public.user_statuses;
create policy "Users manage their statuses" on public.user_statuses for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "Users read their notifications" on public.notifications;
create policy "Users read their notifications" on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists "Users update their notifications" on public.notifications;
create policy "Users update their notifications" on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "Users manage blocks" on public.blocked_users;
create policy "Users manage blocks" on public.blocked_users for all to authenticated using (blocker_id = auth.uid()) with check (blocker_id = auth.uid());

grant execute on function public.is_conversation_member(uuid) to authenticated;
grant execute on function public.get_or_create_direct_conversation(text) to authenticated;
grant execute on function public.create_group_conversation(text, text[]) to authenticated;

-- Private Realtime broadcast channels are authorized against the conversation roster.
drop policy if exists "Conversation members receive private broadcasts" on realtime.messages;
create policy "Conversation members receive private broadcasts" on realtime.messages
for select to authenticated using (
  realtime.topic() like 'conversation:%'
  and public.is_conversation_member(split_part(realtime.topic(), ':', 2)::uuid)
);
drop policy if exists "Conversation members send private broadcasts" on realtime.messages;
create policy "Conversation members send private broadcasts" on realtime.messages
for insert to authenticated with check (
  realtime.topic() like 'conversation:%'
  and public.is_conversation_member(split_part(realtime.topic(), ':', 2)::uuid)
);
drop policy if exists "Authenticated users share online presence" on realtime.messages;
create policy "Authenticated users share online presence" on realtime.messages
for select to authenticated using (realtime.topic() = 'presence:global');
drop policy if exists "Authenticated users publish online presence" on realtime.messages;
create policy "Authenticated users publish online presence" on realtime.messages
for insert to authenticated with check (realtime.topic() = 'presence:global');

-- Private file bucket with a 25 MB per-object limit. Upload paths must begin with auth.uid().
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-attachments', 'chat-attachments', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;
insert into storage.buckets (id, name, public, file_size_limit)
values ('profile-avatars', 'profile-avatars', true, 5242880)
on conflict (id) do update set public = true, file_size_limit = 5242880;

drop policy if exists "Users upload their own profile photos" on storage.objects;
create policy "Users upload their own profile photos" on storage.objects for insert to authenticated
with check (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Public profile photos are visible" on storage.objects;
create policy "Public profile photos are visible" on storage.objects for select to public using (bucket_id = 'profile-avatars');
drop policy if exists "Users delete their own profile photos" on storage.objects;
create policy "Users delete their own profile photos" on storage.objects for delete to authenticated
using (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users upload their own chat files" on storage.objects;
create policy "Users upload their own chat files" on storage.objects for insert to authenticated
with check (bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Conversation members access chat files" on storage.objects;
create policy "Conversation members access chat files" on storage.objects for select to authenticated using (
  bucket_id = 'chat-attachments'
  and exists (
    select 1 from public.attachments a
    join public.messages m on m.id = a.message_id
    where a.storage_path = name and public.is_conversation_member(m.conversation_id)
  )
);
drop policy if exists "Users delete their own chat files" on storage.objects;
create policy "Users delete their own chat files" on storage.objects for delete to authenticated
using (bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = auth.uid()::text);

-- Enable postgres_changes for message delivery notifications in the Supabase dashboard
-- (Database > Publications > supabase_realtime > messages).
