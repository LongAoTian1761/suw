-- 保存草稿与发布批语分开。可重复执行，不改变现有公开批语。
create table if not exists public.teacher_feedback_drafts (
  submission_id uuid primary key references public.submissions(id) on delete cascade,
  body text not null default '',
  attachments jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 6)
);
alter table public.teacher_feedback_drafts enable row level security;
revoke all on public.teacher_feedback_drafts from anon, authenticated;
grant select, insert, update, delete on public.teacher_feedback_drafts to authenticated;
drop policy if exists "teachers manage feedback drafts" on public.teacher_feedback_drafts;
create policy "teachers manage feedback drafts" on public.teacher_feedback_drafts
  for all to authenticated using (public.is_teacher()) with check (public.is_teacher());
notify pgrst, 'reload schema';
