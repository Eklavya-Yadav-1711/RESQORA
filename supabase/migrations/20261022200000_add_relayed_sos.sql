-- Idempotent representation for an authenticated user forwarding another
-- user's offline SOS. The original victim/location remain authoritative.
alter table public.sos_sessions
  alter column victim_id drop not null;

alter table public.sos_sessions
  add column if not exists relay_event_id text,
  add column if not exists origin_user_id bigint references public.users(id) on delete set null,
  add column if not exists origin_device_id text,
  add column if not exists origin_sender_name text,
  add column if not exists gateway_user_id bigint references public.users(id) on delete set null,
  add column if not exists original_location_captured_at timestamptz;

create unique index if not exists sos_sessions_relay_event_id_idx
  on public.sos_sessions (relay_event_id)
  where relay_event_id is not null;

create index if not exists sos_sessions_origin_user_idx
  on public.sos_sessions (origin_user_id);

notify pgrst, 'reload schema';
