-- شغّل هذا الكود مرة واحدة فقط في Supabase -> SQL Editor
-- لحفظ جلسة الواتساب وقائمة العملاء والمحادثات والإشعارات بشكل دائم على السيرفر المجاني

create table if not exists public.outreach_kv (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- السماح بالوصول عبر مفتاح API الخاص بمشروعك
alter table public.outreach_kv disable row level security;
