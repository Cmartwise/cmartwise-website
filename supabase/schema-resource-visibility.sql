-- Per-student visibility for resources.  Applied 2026-08-19.
--
-- Before this, the resources_read policy was simply
--   auth.role() = 'authenticated'
-- so every student saw every document — including material written for one
-- named student (all 8 resources in the portal at the time were Jan's IELTS
-- and GRE guides, visible to everyone).
--
-- student_ids is the audience list:
--   NULL or empty  -> shared with every student
--   {uuid, ...}    -> visible only to those students (admin always sees all)
--
-- An array rather than a single student_id column on purpose: sharing one
-- document with two students (a couple studying together, an exam cohort)
-- would otherwise mean duplicating the row.

alter table public.resources
  add column if not exists student_ids uuid[] default null;

comment on column public.resources.student_ids is
  'Audience. NULL/empty = all students. Otherwise only these profile ids (admin always sees everything).';

-- GIN index so the "is this student in the audience" test stays cheap as the
-- resource list grows.
create index if not exists resources_student_ids_idx
  on public.resources using gin (student_ids);

drop policy if exists resources_read on public.resources;

create policy resources_read on public.resources
  for select
  using (
    is_admin()
    or (
      auth.role() = 'authenticated'
      and (
        student_ids is null
        or cardinality(student_ids) = 0
        or auth.uid() = any (student_ids)
      )
    )
  );

-- One-time backfill: every resource that existed at the time was IELTS/GRE
-- material for Jan.  Safe to re-run; it only touches rows with no audience,
-- so anything deliberately shared later is left alone.
--
--   update public.resources
--   set student_ids = array[(select id from public.profiles where email = 'honza.rousek@gmail.com')]
--   where student_ids is null;
