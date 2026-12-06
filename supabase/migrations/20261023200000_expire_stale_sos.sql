-- End SOS sessions after one day, even if nobody opens the app again.
alter table public.users
  add column if not exists location_updated_at timestamptz;

update public.users
set location_updated_at = last_seen
where location_updated_at is null
  and latitude is not null
  and longitude is not null;

create index if not exists users_location_updated_at_idx
  on public.users (location_updated_at desc)
  where latitude is not null and longitude is not null;

update public.sos_sessions
set status = 'ended',
    ended_at = started_at + interval '24 hours'
where status = 'active'
  and started_at <= now() - interval '24 hours';

select cron.unschedule(jobid)
from cron.job
where jobname = 'resqora-sos-expiry';

select cron.schedule('resqora-sos-expiry', '* * * * *', $$
  update public.sos_sessions
  set status = 'ended',
      ended_at = started_at + interval '24 hours'
  where status = 'active'
    and started_at <= now() - interval '24 hours';
$$);

-- Safety-timer SOS delivery follows the same recent-location policy as the
-- online API, so stale coordinates do not trigger misleading responder alerts.
select cron.unschedule(jobid)
from cron.job
where jobname = 'resqora-timer-expiry';

select cron.schedule('resqora-timer-expiry', '* * * * *', $$
  with expired as (
    update public.safety_timers t
    set status = 'expired'
    from public.users u
    where t.user_id = u.id
      and t.status = 'running'
      and t.expires_at <= now()
      and u.latitude is not null
      and u.longitude is not null
    returning t.id, t.user_id, t.note
  ), raised as (
    insert into public.sos_sessions (victim_id, victim_lat, victim_lon, message, range_km, status)
    select e.user_id, u.latitude, u.longitude,
           coalesce(nullif(e.note, ''), 'My safety timer expired. Please check on me.'), 2, 'active'
    from expired e
    join public.users u on u.id = e.user_id
    returning id, victim_id, victim_lat, victim_lon, range_km
  )
  insert into public.sos_responders (sos_id, responder_id, status)
  select r.id, u.id, 'alerted'
  from raised r
  join public.users u on u.id <> r.victim_id
    and u.latitude is not null and u.longitude is not null
    and u.location_updated_at >= now() - interval '15 minutes'
    and 6371 * acos(least(1, greatest(-1,
      cos(radians(r.victim_lat)) * cos(radians(u.latitude))
      * cos(radians(u.longitude) - radians(r.victim_lon))
      + sin(radians(r.victim_lat)) * sin(radians(u.latitude))
    ))) <= r.range_km
  on conflict (sos_id, responder_id) do nothing;
$$);
