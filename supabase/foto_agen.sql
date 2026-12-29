-- Foto pendaftar umum: path acak dicatat saat mendaftar, lalu hanya path itu yang boleh diisi, sekali, dalam 1 jam
create function public.daftar_agen_berfoto(p_nama text, p_no_wa text, p_kota text, p_perwakilan text, p_jabatan text, p_template text, p_foto uuid)
returns text language plpgsql security definer set search_path to '' as $$
declare v_kode text;
begin
  v_kode := public.daftar_agen(p_nama, p_no_wa, p_kota, p_perwakilan, p_jabatan, p_template);
  if p_foto is not null then
    update public.agen set foto_path = 'pendaftar/' || p_foto || '.jpg' where kode = v_kode;
  end if;
  return v_kode;
end $$;
create function private.foto_boleh_diunggah(p_path text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.agen where foto_path = p_path and p_path like 'pendaftar/%' and dibuat_pada > now() - interval '1 hour') $$;
create function private.foto_agen_aktif(p_path text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.agen where foto_path = p_path and status = 'aktif') $$;
revoke all on function public.daftar_agen_berfoto(text,text,text,text,text,text,uuid), private.foto_boleh_diunggah(text), private.foto_agen_aktif(text) from public;
grant execute on function public.daftar_agen_berfoto(text,text,text,text,text,text,uuid), private.foto_boleh_diunggah(text), private.foto_agen_aktif(text) to anon, authenticated;
grant usage on schema private to anon;
create index agen_foto_path on public.agen (foto_path);
create policy "pendaftar unggah fotonya" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'foto-agen' and private.foto_boleh_diunggah(name));
create policy "umum lihat foto agen aktif" on storage.objects for select to anon, authenticated
  using (bucket_id = 'foto-agen' and private.foto_agen_aktif(name));
drop function public.direktori_agen();
create function public.direktori_agen()
returns table(kode text, nama_lengkap text, no_wa text, kota text, perwakilan text, jabatan text, tagline text, dibuat_pada timestamptz, foto_path text)
language sql stable security definer set search_path to '' as $$
  select a.kode, a.nama_lengkap, a.no_wa, a.kota, a.perwakilan, a.jabatan, a.tagline, a.dibuat_pada, a.foto_path
  from public.agen a where a.status = 'aktif' $$;
revoke all on function public.direktori_agen() from public;
grant execute on function public.direktori_agen() to anon, authenticated;
