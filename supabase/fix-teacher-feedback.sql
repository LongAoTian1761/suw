-- 修复“批改台提示已保存，但公开答案没有批语”。
-- 可在 Supabase SQL Editor 中重复执行。
alter table public.submissions drop constraint if exists submissions_feedback_len;

alter table public.submissions
  add column if not exists feedback_attachments jsonb not null default '[]'::jsonb;

alter table public.submissions drop constraint if exists submissions_feedback_attachments_array;
alter table public.submissions add constraint submissions_feedback_attachments_array
  check (jsonb_typeof(feedback_attachments) = 'array' and jsonb_array_length(feedback_attachments) <= 6);

create or replace function public.protect_submission_fields()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin')
     or (auth.role() = 'authenticated' and public.is_teacher()) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.grade      := '';
    new.feedback   := '';
    new.feedback_attachments := '[]'::jsonb;
    new.graded_at  := null;
    new.helpful    := 0;
    new.revision   := 1;
  else
    new.grade      := old.grade;
    new.feedback   := old.feedback;
    new.feedback_attachments := old.feedback_attachments;
    new.graded_at  := old.graded_at;
    new.helpful    := old.helpful;
    new.edit_token := old.edit_token;
    new.created_at := old.created_at;
    if new.revision is null or new.revision <= old.revision then
      new.revision := old.revision + 1;
    end if;
  end if;
  return new;
end $$;

grant execute on function public.protect_submission_fields() to anon, authenticated;

-- 确保老师仍具备列级更新权限和对应 RLS 策略。
grant select (
  id, created_at, updated_at, exercise, author, title, body, tags,
  attachments, status, helpful, feedback, feedback_attachments, revision
) on public.submissions to anon;

grant select (
  id, created_at, updated_at, exercise, author, author_note, title, body, tags,
  attachments, status, helpful, feedback, feedback_attachments, grade, graded_at, revision
) on public.submissions to authenticated;

grant update (status, grade, feedback, feedback_attachments, graded_at)
  on public.submissions to authenticated;

drop policy if exists "teachers can grade" on public.submissions;
create policy "teachers can grade"
  on public.submissions
  for update
  to authenticated
  using (public.is_teacher())
  with check (public.is_teacher());

drop policy if exists "teachers can upload feedback files" on storage.objects;
create policy "teachers can upload feedback files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'answer-uploads'
    and (storage.foldername(name))[1] = 'teacher-feedback'
    and public.is_teacher()
  );
