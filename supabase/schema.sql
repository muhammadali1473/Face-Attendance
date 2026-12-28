-- Face Attendance schema (idempotent). The old Crowd Radar tables are left untouched.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'student',
  created_at timestamptz not null default now()
);
alter table public.profiles add column if not exists roll_no text;
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('student','teacher','admin'));

-- new users get a profile (always a student; an admin promotes teachers)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email,'@',1)))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Admin rights need the second step: once an admin has a verified authenticator app, a session that only used the
-- password (aal1) is NOT an admin, even if it calls the database API directly. An admin who has not enrolled yet is
-- not locked out; the app sends them to /mfa to enroll.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.profiles where id = auth.uid() and role = 'admin')
    and (coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (select 1 from auth.mfa_factors where user_id = auth.uid() and factor_type = 'totp' and status = 'verified'));
$$;

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  teacher_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- course category (theory or lab) and room, shown on every course card
alter table public.courses add column if not exists kind text not null default 'theory';
alter table public.courses drop constraint if exists courses_kind_check;
alter table public.courses add constraint courses_kind_check check (kind in ('theory','lab'));
alter table public.courses add column if not exists room text;
update public.courses set kind = 'lab' where name ilike '%lab%' and kind = 'theory';

-- department settings: one row per setting, everyone signed in can read, only an admin can change
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.app_settings(key, value) values
  ('late_after_minutes', '15'::jsonb), ('pass_mark', '75'::jsonb), ('require_blink', 'false'::jsonb)
on conflict (key) do nothing;
alter table public.app_settings enable row level security;
drop policy if exists "settings read" on public.app_settings;
create policy "settings read" on public.app_settings for select using (auth.uid() is not null);
drop policy if exists "settings admin write" on public.app_settings;
create policy "settings admin write" on public.app_settings for all using (public.is_admin()) with check (public.is_admin());
create or replace function public.setting_int(p_key text, p_default int) returns int
language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::int from public.app_settings where key = p_key), p_default);
$$;

create table if not exists public.enrollments (
  course_id uuid not null references public.courses(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  primary key (course_id, student_id)
);
create index if not exists enrollments_student_idx on public.enrollments(student_id);

-- 3 face descriptors (128 numbers each). Never a photo.
create table if not exists public.face_templates (
  student_id uuid primary key references public.profiles(id) on delete cascade,
  descriptors jsonb not null,
  consent_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.class_sessions (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null default now() + interval '60 minutes',
  status text not null default 'open' check (status in ('open','closed')),
  closed_at timestamptz
);
create index if not exists class_sessions_course_idx on public.class_sessions(course_id, starts_at desc);

create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.class_sessions(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  status text not null check (status in ('present','late','absent')),
  marked_at timestamptz not null default now(),
  method text not null default 'face' check (method in ('face','manual','auto')),
  confidence numeric,
  note text,
  unique (session_id, student_id)
);
create index if not exists attendance_student_idx on public.attendance(student_id);

-- helpers (security definer so policies never recurse)
create or replace function public.teaches(p_course uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.courses where id = p_course and teacher_id = auth.uid());
$$;
create or replace function public.enrolled_in(p_course uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.enrollments where course_id = p_course and student_id = auth.uid());
$$;
create or replace function public.teacher_sees_student(p_student uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(
    select 1 from public.enrollments e join public.courses c on c.id = e.course_id
    where e.student_id = p_student and c.teacher_id = auth.uid());
$$;
create or replace function public.session_course(p_session uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select course_id from public.class_sessions where id = p_session;
$$;

-- RLS
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.enrollments enable row level security;
alter table public.face_templates enable row level security;
alter table public.class_sessions enable row level security;
alter table public.attendance enable row level security;

drop policy if exists "profiles self read" on public.profiles;
create policy "profiles self read" on public.profiles for select
  using (id = auth.uid() or public.is_admin() or public.teacher_sees_student(id));

drop policy if exists "courses read" on public.courses;
create policy "courses read" on public.courses for select
  using (public.is_admin() or teacher_id = auth.uid() or public.enrolled_in(id));
drop policy if exists "courses admin write" on public.courses;
create policy "courses admin write" on public.courses for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "enrollments read" on public.enrollments;
create policy "enrollments read" on public.enrollments for select
  using (public.is_admin() or student_id = auth.uid() or public.teaches(course_id));
drop policy if exists "enrollments admin write" on public.enrollments;
create policy "enrollments admin write" on public.enrollments for all using (public.is_admin()) with check (public.is_admin());

-- a student manages only their own face data; nobody else can read descriptors directly
drop policy if exists "face own read" on public.face_templates;
create policy "face own read" on public.face_templates for select using (student_id = auth.uid());
drop policy if exists "face own insert" on public.face_templates;
create policy "face own insert" on public.face_templates for insert with check (student_id = auth.uid());
drop policy if exists "face own update" on public.face_templates;
create policy "face own update" on public.face_templates for update using (student_id = auth.uid()) with check (student_id = auth.uid());
drop policy if exists "face own delete" on public.face_templates;
create policy "face own delete" on public.face_templates for delete using (student_id = auth.uid() or public.is_admin());

drop policy if exists "sessions read" on public.class_sessions;
create policy "sessions read" on public.class_sessions for select
  using (public.is_admin() or public.teaches(course_id) or public.enrolled_in(course_id));
drop policy if exists "sessions teacher insert" on public.class_sessions;
create policy "sessions teacher insert" on public.class_sessions for insert with check (public.teaches(course_id) or public.is_admin());

drop policy if exists "attendance read" on public.attendance;
create policy "attendance read" on public.attendance for select
  using (student_id = auth.uid() or public.is_admin() or public.teaches(public.session_course(session_id)));
-- no insert/update/delete policies: everything goes through the functions below

-- Face gallery for one course: only its teacher (or an admin) can fetch it.
create or replace function public.course_face_gallery(p_course uuid)
returns table(student_id uuid, full_name text, descriptors jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.teaches(p_course) or public.is_admin()) then raise exception 'not allowed'; end if;
  return query
    select e.student_id, p.full_name, f.descriptors
    from public.enrollments e
    join public.profiles p on p.id = e.student_id
    join public.face_templates f on f.student_id = e.student_id
    where e.course_id = p_course;
end $$;

-- Mark one student. Face marks need an open class; manual marks (teacher override) work any time.
create or replace function public.mark_attendance(
  p_session uuid, p_student uuid, p_method text default 'face',
  p_status text default null, p_confidence numeric default null, p_note text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare s record; v_status text; v_rows int;
begin
  select * into s from public.class_sessions where id = p_session;
  if not found then raise exception 'no such class'; end if;
  if not (public.teaches(s.course_id) or public.is_admin()) then raise exception 'not allowed'; end if;
  if not exists(select 1 from public.enrollments where course_id = s.course_id and student_id = p_student) then
    raise exception 'student is not enrolled in this course';
  end if;

  if p_method = 'manual' then
    if p_status not in ('present','late','absent') then raise exception 'bad status'; end if;
    insert into public.attendance(session_id, student_id, status, method, note)
    values (p_session, p_student, p_status, 'manual', p_note)
    on conflict (session_id, student_id)
    do update set status = excluded.status, method = 'manual', note = excluded.note, marked_at = now();
    return p_status;
  end if;

  if s.status <> 'open' then raise exception 'class is closed'; end if;
  v_status := case when now() > s.starts_at + make_interval(mins => public.setting_int('late_after_minutes', 15)) then 'late' else 'present' end;
  insert into public.attendance(session_id, student_id, status, method, confidence)
  values (p_session, p_student, v_status, 'face', p_confidence)
  on conflict (session_id, student_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return 'already'; end if;
  return v_status;
end $$;

-- Close a class: every enrolled student who was not scanned becomes absent.
create or replace function public.close_session(p_session uuid) returns int
language plpgsql security definer set search_path = public as $$
declare s record; n int;
begin
  select * into s from public.class_sessions where id = p_session;
  if not found then raise exception 'no such class'; end if;
  if not (public.teaches(s.course_id) or public.is_admin()) then raise exception 'not allowed'; end if;
  insert into public.attendance(session_id, student_id, status, method)
  select p_session, e.student_id, 'absent', 'auto'
  from public.enrollments e where e.course_id = s.course_id
  on conflict (session_id, student_id) do nothing;
  get diagnostics n = row_count;
  update public.class_sessions set status = 'closed', closed_at = coalesce(closed_at, now()) where id = p_session;
  return n;
end $$;

-- Classes nobody closed: once past their end time, close them and mark the rest absent.
create or replace function public.close_overdue_sessions() returns int
language plpgsql security definer set search_path = public as $$
declare r record; total int := 0; n int;
begin
  for r in select id, course_id from public.class_sessions where status = 'open' and ends_at < now() loop
    insert into public.attendance(session_id, student_id, status, method)
    select r.id, e.student_id, 'absent', 'auto' from public.enrollments e where e.course_id = r.course_id
    on conflict (session_id, student_id) do nothing;
    get diagnostics n = row_count;
    total := total + n;
    update public.class_sessions set status = 'closed', closed_at = now() where id = r.id;
  end loop;
  return total;
end $$;

revoke execute on function public.course_face_gallery(uuid) from public, anon;
revoke execute on function public.mark_attendance(uuid, uuid, text, text, numeric, text) from public, anon;
revoke execute on function public.close_session(uuid) from public, anon;
grant execute on function public.course_face_gallery(uuid) to authenticated;
grant execute on function public.mark_attendance(uuid, uuid, text, text, numeric, text) to authenticated;
grant execute on function public.close_session(uuid) to authenticated;
grant execute on function public.close_overdue_sessions() to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.attendance;
exception when duplicate_object then null; end $$;

-- Who has enrolled a face (ids only, never the descriptors). Admins only.
create or replace function public.enrolled_faces() returns setof uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  return query select student_id from public.face_templates;
end $$;
revoke execute on function public.enrolled_faces() from public, anon;
grant execute on function public.enrolled_faces() to authenticated;

-- ---------------------------------------------------------------------------
-- Phase 2: weekly timetable and hands-free classes
-- ---------------------------------------------------------------------------
create table if not exists public.course_slots (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  weekday int not null check (weekday between 0 and 6), -- 0 = Sunday
  start_time time not null,
  minutes int not null default 60 check (minutes between 10 and 300)
);
create index if not exists course_slots_course_idx on public.course_slots(course_id);
alter table public.course_slots enable row level security;
drop policy if exists "slots read" on public.course_slots;
create policy "slots read" on public.course_slots for select using (public.is_admin() or public.teaches(course_id));
drop policy if exists "slots admin write" on public.course_slots;
create policy "slots admin write" on public.course_slots for all using (public.is_admin()) with check (public.is_admin());

alter table public.class_sessions add column if not exists slot_id uuid references public.course_slots(id) on delete set null;
alter table public.class_sessions add column if not exists auto boolean not null default false;
alter table public.class_sessions add column if not exists day date;
create unique index if not exists class_sessions_slot_day_key on public.class_sessions(slot_id, day) where slot_id is not null;

create unique index if not exists profiles_roll_no_key on public.profiles(roll_no) where roll_no is not null;

-- Every person gets a short unique ID code (FA-00001, FA-00002, ...), shown on the welcome screen and in reports.
create sequence if not exists public.student_code_seq start 1;
alter table public.profiles add column if not exists student_code text;
create unique index if not exists profiles_student_code_key on public.profiles(student_code);
create or replace function public.assign_student_code() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.student_code is null then new.student_code := 'FA-' || lpad(nextval('public.student_code_seq')::text, 5, '0'); end if;
  return new;
end $$;
drop trigger if exists profiles_student_code on public.profiles;
create trigger profiles_student_code before insert on public.profiles
  for each row execute function public.assign_student_code();
update public.profiles set student_code = 'FA-' || lpad(nextval('public.student_code_seq')::text, 5, '0') where student_code is null;

-- Every face the classroom camera should know: students on any course the caller teaches (all students for an admin).
-- Recognition must work even when no class is running, so this is not tied to one class.
create or replace function public.my_face_gallery()
returns table(student_id uuid, full_name text, descriptors jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  return query
    select f.student_id, p.full_name, f.descriptors
    from public.face_templates f join public.profiles p on p.id = f.student_id
    where public.is_admin() or exists (
      select 1 from public.enrollments e join public.courses c on c.id = e.course_id
      where e.student_id = f.student_id and c.teacher_id = auth.uid());
end $$;
revoke execute on function public.my_face_gallery() from public, anon;
grant execute on function public.my_face_gallery() to authenticated;

-- When each of the caller's students registered their face and agreed to it (no face data).
create or replace function public.my_face_info() returns table(student_id uuid, consent_at timestamptz, updated_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  return query
    select f.student_id, f.consent_at, f.updated_at from public.face_templates f
    where public.is_admin() or exists (
      select 1 from public.enrollments e join public.courses c on c.id = e.course_id
      where e.student_id = f.student_id and c.teacher_id = auth.uid());
end $$;
revoke execute on function public.my_face_info() from public, anon;
grant execute on function public.my_face_info() to authenticated;

-- Which of the caller's students have a registered face (ids only, never the face data).
create or replace function public.my_face_ids() returns setof uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  return query
    select f.student_id from public.face_templates f
    where public.is_admin() or exists (
      select 1 from public.enrollments e join public.courses c on c.id = e.course_id
      where e.student_id = f.student_id and c.teacher_id = auth.uid());
end $$;
revoke execute on function public.my_face_ids() from public, anon;
grant execute on function public.my_face_ids() to authenticated;

-- Called by the classroom screen every minute. Closes finished classes (absent for the rest) and opens
-- the class whose timetable slot is running now (from 10 minutes before the start). Only for courses the caller teaches.
create or replace function public.sync_sessions() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record; n int := 0;
  local_now timestamp := now() at time zone 'Asia/Karachi';
  v_day date := (now() at time zone 'Asia/Karachi')::date;
  v_start timestamptz;
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  perform public.close_overdue_sessions();
  for r in
    select s.id, s.course_id, s.start_time, s.minutes
    from public.course_slots s join public.courses c on c.id = s.course_id
    where s.weekday = extract(dow from local_now)::int and (public.is_admin() or c.teacher_id = auth.uid())
  loop
    v_start := (v_day + r.start_time) at time zone 'Asia/Karachi';
    if now() >= v_start - interval '10 minutes' and now() < v_start + make_interval(mins => r.minutes) then
      insert into public.class_sessions(course_id, starts_at, ends_at, slot_id, auto, day)
      values (r.course_id, v_start, v_start + make_interval(mins => r.minutes), r.id, true, v_day)
      on conflict (slot_id, day) where slot_id is not null do nothing;
      if found then n := n + 1; end if;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.sync_sessions() from public, anon;
grant execute on function public.sync_sessions() to authenticated;

-- Teachers can create and manage their own courses (and their timetable), so a new teacher account can start
-- registering students straight away. They still cannot touch anyone else's course.
drop policy if exists "courses teacher insert" on public.courses;
create policy "courses teacher insert" on public.courses for insert
  with check (teacher_id = auth.uid() and exists (select 1 from public.profiles where id = auth.uid() and role in ('teacher','admin')));
drop policy if exists "courses teacher update" on public.courses;
create policy "courses teacher update" on public.courses for update
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());
drop policy if exists "slots teacher write" on public.course_slots;
create policy "slots teacher write" on public.course_slots for all
  using (public.teaches(course_id)) with check (public.teaches(course_id));

-- Semesters / terms: a named period (e.g. "Fall 2026") with start and end dates. A course can belong to one term.
create table if not exists public.terms (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  created_at timestamptz not null default now()
);
alter table public.terms enable row level security;
drop policy if exists "terms read" on public.terms;
create policy "terms read" on public.terms for select using (auth.uid() is not null);
drop policy if exists "terms admin write" on public.terms;
create policy "terms admin write" on public.terms for all using (public.is_admin()) with check (public.is_admin());
alter table public.courses add column if not exists term_id uuid references public.terms(id) on delete set null;

-- ---------------------------------------------------------------------------
-- Security: tamper-evident audit log and login-attempt tracking
-- ---------------------------------------------------------------------------
-- Only database triggers and the server write to audit_log. There is no insert, update or delete policy
-- and the grants are removed, so nobody can edit or erase an entry through the API, not even an admin.
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  subject text,
  detail jsonb not null default '{}'
);
create index if not exists audit_log_at_idx on public.audit_log(at desc);
alter table public.audit_log enable row level security;
drop policy if exists "audit admin read" on public.audit_log;
create policy "audit admin read" on public.audit_log for select using (public.is_admin());
revoke insert, update, delete, truncate on public.audit_log from anon, authenticated;

create or replace function public.audit_attendance() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.method = 'manual' then
      insert into public.audit_log(actor, action, subject, detail)
      values (auth.uid(), 'attendance.manual', new.student_id::text, jsonb_build_object('session', new.session_id, 'status', new.status, 'note', new.note));
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status is distinct from new.status then
      insert into public.audit_log(actor, action, subject, detail)
      values (auth.uid(), 'attendance.change', new.student_id::text, jsonb_build_object('session', new.session_id, 'from', old.status, 'to', new.status, 'method', new.method));
    end if;
  else
    insert into public.audit_log(actor, action, subject, detail)
    values (auth.uid(), 'attendance.delete', old.student_id::text, jsonb_build_object('session', old.session_id, 'status', old.status));
  end if;
  return null;
end $$;
drop trigger if exists audit_attendance on public.attendance;
create trigger audit_attendance after insert or update or delete on public.attendance
  for each row execute function public.audit_attendance();

create or replace function public.audit_course() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log(actor, action, subject, detail) values (auth.uid(), 'course.create', new.id::text, jsonb_build_object('code', new.code, 'name', new.name));
  elsif tg_op = 'UPDATE' then
    if old.teacher_id is distinct from new.teacher_id then
      insert into public.audit_log(actor, action, subject, detail) values (auth.uid(), 'course.teacher', new.id::text, jsonb_build_object('code', new.code, 'from', old.teacher_id, 'to', new.teacher_id));
    end if;
  else
    insert into public.audit_log(actor, action, subject, detail) values (auth.uid(), 'course.delete', old.id::text, jsonb_build_object('code', old.code, 'name', old.name));
  end if;
  return null;
end $$;
drop trigger if exists audit_course on public.courses;
create trigger audit_course after insert or update or delete on public.courses
  for each row execute function public.audit_course();

-- Every sign-in attempt, used to lock an account or address out for 15 minutes after repeated failures.
create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  email text not null,
  ip text,
  ok boolean not null
);
create index if not exists login_attempts_email_idx on public.login_attempts(email, at desc);
create index if not exists login_attempts_ip_idx on public.login_attempts(ip, at desc);
create index if not exists login_attempts_at_idx on public.login_attempts(at desc);
alter table public.login_attempts enable row level security;
drop policy if exists "login attempts admin read" on public.login_attempts;
create policy "login attempts admin read" on public.login_attempts for select using (public.is_admin());
revoke insert, update, delete, truncate on public.login_attempts from anon, authenticated;

-- ---------------------------------------------------------------------------
-- One class per course per day, and a face scan can fix a wrong "absent"
-- ---------------------------------------------------------------------------
-- Classes started by hand had no day, so the timetable class and a hand-started class (or two hand-started ones)
-- could both exist for the same day. Give every class its day, merge the existing duplicates into one, then forbid more.
update public.class_sessions set day = (starts_at at time zone 'Asia/Karachi')::date where day is null;

do $$
declare r record;
begin
  for r in
    select course_id, day,
      (array_agg(id order by (status = 'open') desc, (select count(*) from public.attendance a where a.session_id = cs.id) desc, starts_at))[1] as keep
    from public.class_sessions cs group by course_id, day having count(*) > 1
  loop
    -- the best mark of each student across the duplicates (present/late beat absent) goes into the class we keep
    insert into public.attendance(session_id, student_id, status, marked_at, method, confidence, note)
    select distinct on (a.student_id) r.keep, a.student_id, a.status, a.marked_at, a.method, a.confidence, a.note
    from public.attendance a join public.class_sessions s on s.id = a.session_id
    where s.course_id = r.course_id and s.day = r.day and s.id <> r.keep
    order by a.student_id, (a.status = 'absent'), a.marked_at
    on conflict (session_id, student_id) do update
      set status = excluded.status, marked_at = excluded.marked_at, method = excluded.method, confidence = excluded.confidence, note = excluded.note
      where public.attendance.status = 'absent' and excluded.status <> 'absent';
    delete from public.class_sessions where course_id = r.course_id and day = r.day and id <> r.keep;
  end loop;
end $$;

create or replace function public.set_session_day() returns trigger
language plpgsql as $$
begin
  if new.day is null then new.day := (new.starts_at at time zone 'Asia/Karachi')::date; end if;
  return new;
end $$;
drop trigger if exists class_sessions_day on public.class_sessions;
create trigger class_sessions_day before insert on public.class_sessions
  for each row execute function public.set_session_day();
create unique index if not exists class_sessions_course_day_key on public.class_sessions(course_id, day);

-- Start (or resume) today's class for a course. There is only ever one per day: if it exists it is returned, and if it was
-- closed by mistake before its end time it is opened again. Teachers no longer insert classes directly.
create or replace function public.start_session(p_course uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_day date := (now() at time zone 'Asia/Karachi')::date; s record; v_id uuid;
begin
  if auth.uid() is null or not (public.teaches(p_course) or public.is_admin()) then raise exception 'not allowed'; end if;
  select * into s from public.class_sessions where course_id = p_course and day = v_day;
  if found then
    if s.status = 'closed' and s.ends_at > now() then
      delete from public.attendance where session_id = s.id and method = 'auto' and status = 'absent';
      update public.class_sessions set status = 'open', closed_at = null where id = s.id;
    end if;
    return s.id;
  end if;
  insert into public.class_sessions(course_id, day) values (p_course, v_day)
    on conflict (course_id, day) do nothing returning id into v_id;
  if v_id is null then select id into v_id from public.class_sessions where course_id = p_course and day = v_day; end if;
  return v_id;
end $$;
revoke execute on function public.start_session(uuid) from public, anon;
grant execute on function public.start_session(uuid) to authenticated;
drop policy if exists "sessions teacher insert" on public.class_sessions;

-- The timetable opens a class only if the course has none today (a hand-started one counts).
create or replace function public.sync_sessions() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record; n int := 0;
  local_now timestamp := now() at time zone 'Asia/Karachi';
  v_day date := (now() at time zone 'Asia/Karachi')::date;
  v_start timestamptz;
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  perform public.close_overdue_sessions();
  for r in
    select s.id, s.course_id, s.start_time, s.minutes
    from public.course_slots s join public.courses c on c.id = s.course_id
    where s.weekday = extract(dow from local_now)::int and (public.is_admin() or c.teacher_id = auth.uid())
    order by s.start_time
  loop
    v_start := (v_day + r.start_time) at time zone 'Asia/Karachi';
    if now() >= v_start - interval '10 minutes' and now() < v_start + make_interval(mins => r.minutes) then
      insert into public.class_sessions(course_id, starts_at, ends_at, slot_id, auto, day)
      values (r.course_id, v_start, v_start + make_interval(mins => r.minutes), r.id, true, v_day)
      on conflict do nothing;
      if found then n := n + 1; end if;
    end if;
  end loop;
  return n;
end $$;

-- A face scan may turn an "absent" into present or late (the person is standing in front of the camera). It never
-- overwrites a present or late mark. Manual marks still win any time.
create or replace function public.mark_attendance(
  p_session uuid, p_student uuid, p_method text default 'face',
  p_status text default null, p_confidence numeric default null, p_note text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare s record; v_status text; v_rows int;
begin
  select * into s from public.class_sessions where id = p_session;
  if not found then raise exception 'no such class'; end if;
  if not (public.teaches(s.course_id) or public.is_admin()) then raise exception 'not allowed'; end if;
  if not exists(select 1 from public.enrollments where course_id = s.course_id and student_id = p_student) then
    raise exception 'student is not enrolled in this course';
  end if;

  if p_method = 'manual' then
    if p_status not in ('present','late','absent') then raise exception 'bad status'; end if;
    insert into public.attendance(session_id, student_id, status, method, note)
    values (p_session, p_student, p_status, 'manual', p_note)
    on conflict (session_id, student_id)
    do update set status = excluded.status, method = 'manual', note = excluded.note, marked_at = now();
    return p_status;
  end if;

  if s.status <> 'open' then raise exception 'class is closed'; end if;
  v_status := case when now() > s.starts_at + make_interval(mins => public.setting_int('late_after_minutes', 15)) then 'late' else 'present' end;
  insert into public.attendance(session_id, student_id, status, method, confidence)
  values (p_session, p_student, v_status, 'face', p_confidence)
  on conflict (session_id, student_id) do update
    set status = excluded.status, method = 'face', confidence = excluded.confidence, note = null, marked_at = now()
    where public.attendance.status = 'absent';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return 'already'; end if;
  return v_status;
end $$;
