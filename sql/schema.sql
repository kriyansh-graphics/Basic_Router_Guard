-- Router Guard - database setup for Supabase.
-- Same tables / view / function the project has always used - nothing new.
-- Run once in: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to run again (it only creates what is missing).

create table if not exists public.setting_data (
  mac_address             text not null,
  max_allowed_time        integer  default 90,        -- minutes allowed per day
  scan_frequency_time     integer  default 1,         -- kept for compatibility
  is_enabled_for_scanning smallint default '-1'::smallint,  -- 1 = monitored, -1 = ignored
  nick_name               text,
  constraint setting_data_pkey primary key (mac_address)
);

create table if not exists public.activity_data (
  mac_address   text not null,
  on_time       timestamp without time zone,
  off_time      timestamp without time zone,
  duration      integer,                               -- minutes
  activity_date date,
  id            bigint generated always as identity not null unique,
  constraint activity_data_pkey primary key (id)
);

-- Today's usage per monitored device (read by the monitor and by the Dashboard)
create or replace view public.mac_usage_summary as
select
  s.mac_address,
  s.nick_name,
  s.max_allowed_time,
  coalesce(sum(a.duration), 0::bigint) as on_time_today
from setting_data s
left join activity_data a
  on trim(both from lower(s.mac_address)) = trim(both from lower(a.mac_address))
 and a.activity_date = current_date
where s.is_enabled_for_scanning = 1
group by s.mac_address, s.nick_name, s.max_allowed_time;

-- Called by the monitor on start-up: closes sessions left open by a crash / restart
create or replace function public.close_open_sessions_with_duration() returns void
  language plpgsql as $$
begin
  update activity_data
  set off_time = on_time + (duration * interval '1 minute')
  where off_time is null
    and duration is not null
    and activity_date = current_date;
end;
$$;

-- Optional example devices (remove the leading -- to use, or just add devices on the Settings page)
-- insert into public.setting_data (mac_address, max_allowed_time, scan_frequency_time, is_enabled_for_scanning, nick_name)
-- values ('a0:d0:5b:92:83:31', 50, 1, 1, 'Samsung TV')
-- on conflict (mac_address) do nothing;
