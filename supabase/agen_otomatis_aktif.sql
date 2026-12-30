-- Pendaftar baru langsung aktif dan tampil di Direktori Agen. Staf menonaktifkan lewat Database Admin.
alter table public.agen alter column status set default 'aktif';

-- Catatan agen yang diaktifkan sekaligus, supaya bisa dikembalikan ke menunggu
create table private.agen_diaktifkan_massal (
  id uuid primary key references public.agen (id) on delete cascade,
  status_lama text not null,
  pada timestamptz not null default now()
);
alter table private.agen_diaktifkan_massal enable row level security;
revoke all on private.agen_diaktifkan_massal from public, anon, authenticated;

with catatan as (
  insert into private.agen_diaktifkan_massal (id, status_lama)
  select id, status from public.agen where status = 'menunggu'
  returning id
)
update public.agen a set status = 'aktif' from catatan c where a.id = c.id;
