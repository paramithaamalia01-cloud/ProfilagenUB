-- Agen mengganti fotonya sendiri tanpa PIN: nama (atau nomor ID) dan nomor WhatsApp harus cocok.
-- Foto sebelumnya disimpan di foto_lama supaya staf bisa mengembalikannya.
alter table public.agen add column foto_lama text[] not null default '{}';

create table private.foto_tunggu (
  agen_id uuid primary key references public.agen(id) on delete cascade,
  path text not null,
  dipesan_pada timestamptz not null default now(),
  jam_mulai timestamptz not null default now(),
  jumlah int not null default 1
);
alter table private.foto_tunggu enable row level security;
revoke all on private.foto_tunggu from public, anon, authenticated;

create function private.cari_agen(p_nama text, p_no_wa text) returns uuid
language sql stable security definer set search_path to '' as $$
  select a.id from public.agen a
  where a.status <> 'nonaktif'
    and private.wa_baku(a.no_wa) = private.wa_baku(p_no_wa)
    and private.nama_baku(p_nama) in (private.nama_baku(a.nama_lengkap), private.nama_baku(a.kode))
  limit 1 $$;

-- Langkah 1: pesan path acak untuk diunggah dalam 10 menit, paling banyak 5 kali per jam
create function public.pesan_foto_agen(p_nama text, p_no_wa text, p_foto uuid) returns text
language plpgsql security definer set search_path to '' as $$
declare v_id uuid := private.cari_agen(p_nama, p_no_wa); v_path text := 'pendaftar/' || p_foto || '.jpg';
begin
  if v_id is null or p_foto is null then return 'tidak_ditemukan'; end if;
  insert into private.foto_tunggu as t (agen_id, path) values (v_id, v_path)
  on conflict (agen_id) do update set path = v_path, dipesan_pada = now(),
    jam_mulai = case when t.jam_mulai < now() - interval '1 hour' then now() else t.jam_mulai end,
    jumlah = case when t.jam_mulai < now() - interval '1 hour' then 1 else t.jumlah + 1 end
  where t.jam_mulai < now() - interval '1 hour' or t.jumlah < 5;
  return case when found then 'ok' else 'terlalu_sering' end;
end $$;

-- Langkah 2: pasang setelah berkasnya benar-benar ada
create function public.simpan_foto_agen(p_nama text, p_no_wa text, p_foto uuid) returns text
language plpgsql security definer set search_path to '' as $$
declare v_id uuid := private.cari_agen(p_nama, p_no_wa); v_path text := 'pendaftar/' || p_foto || '.jpg';
begin
  if v_id is null then return 'tidak_ditemukan'; end if;
  if not exists (select 1 from private.foto_tunggu where agen_id = v_id and path = v_path)
     or not exists (select 1 from storage.objects where bucket_id = 'foto-agen' and name = v_path) then
    return 'belum_ada';
  end if;
  update public.agen set foto_path = v_path,
    foto_lama = case when foto_path is null or foto_path = v_path then foto_lama else array_append(foto_lama, foto_path) end
  where id = v_id;
  return 'ok';
end $$;

create or replace function private.foto_boleh_diunggah(p_path text) returns boolean
language sql stable security definer set search_path to '' as $$
  select p_path like 'pendaftar/%' and (
    exists (select 1 from public.agen where foto_path = p_path and dibuat_pada > now() - interval '1 hour')
    or exists (select 1 from private.foto_tunggu where path = p_path and dipesan_pada > now() - interval '10 minutes')) $$;

create or replace function public.cari_kartu_agen(p_nama text, p_no_wa text)
returns table(kode text, nama_lengkap text, no_wa text, kota text, perwakilan text, jabatan text, template text, foto_path text)
language sql stable security definer set search_path to '' as $$
  select a.kode, a.nama_lengkap, a.no_wa, a.kota, a.perwakilan, a.jabatan, a.template, a.foto_path
  from public.agen a where a.id = private.cari_agen(p_nama, p_no_wa) $$;

-- Foto agen yang belum aktif hanya bisa dibuka dengan path acaknya, dan tidak bisa didaftar
drop policy if exists "agen buka foto lewat path acak" on storage.objects;
create policy "agen buka foto lewat path acak" on storage.objects for select to anon, authenticated
  using (bucket_id = 'foto-agen' and name like 'pendaftar/%'
         and storage.allow_any_operation(array['object.sign', 'object.sign_many']));

revoke all on function private.cari_agen(text, text), public.pesan_foto_agen(text, text, uuid), public.simpan_foto_agen(text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.pesan_foto_agen(text, text, uuid), public.simpan_foto_agen(text, text, uuid) to anon, authenticated;
