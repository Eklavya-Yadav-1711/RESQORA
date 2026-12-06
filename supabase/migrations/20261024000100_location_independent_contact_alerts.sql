alter table public.users
  add column if not exists emergency_phone text;

alter table public.users
  add constraint users_emergency_phone_check
  check (emergency_phone is null or emergency_phone ~ '^[0-9]{8,15}$');

alter table public.sos_responders
  add column if not exists alert_reason text not null default 'nearby';

alter table public.sos_responders
  add constraint sos_responders_alert_reason_check
  check (alert_reason in ('nearby', 'emergency_contact'));

create index if not exists users_emergency_phone_idx
  on public.users (emergency_phone)
  where emergency_phone is not null;
