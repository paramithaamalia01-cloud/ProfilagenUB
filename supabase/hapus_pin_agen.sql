-- Sistem PIN agen dihapus. Dijalankan setelah ganti_foto_agen.sql dan setelah situs utama tidak memakai PIN lagi
drop function public.masuk_agen(text, text);
drop function public.siapkan_foto_agen(text, text, uuid);
drop function public.pasang_foto_agen(text, text);
drop function public.buat_pin_agen(uuid);
-- Halaman lama yang masih terbuka tetap bisa mendaftar; PIN yang dikirimnya diabaikan
create or replace function public.daftar_agen_akun(p_nama text, p_no_wa text, p_kota text, p_perwakilan text, p_jabatan text, p_template text, p_pin text)
returns text language sql security definer set search_path to '' as $$
  select public.daftar_agen(p_nama, p_no_wa, p_kota, p_perwakilan, p_jabatan, p_template) $$;
drop function private.cek_pin(text, text);
drop function private.simpan_pin(uuid, text);
create or replace function private.foto_boleh_diunggah(p_path text) returns boolean
language sql stable security definer set search_path to '' as $$
  select p_path like 'pendaftar/%' and (
    exists (select 1 from public.agen where foto_path = p_path and dibuat_pada > now() - interval '1 hour')
    or exists (select 1 from private.foto_tunggu where path = p_path and dipesan_pada > now() - interval '10 minutes')) $$;
drop table private.akun_agen;
