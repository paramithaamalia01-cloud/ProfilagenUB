-- Akun agen: masuk dengan nomor WhatsApp dan PIN 6 angka. Agen hanya bisa mengganti fotonya sendiri.
create table private.akun_agen (
  agen_id uuid primary key references public.agen(id) on delete cascade,
  pin_hash text not null,
  gagal int not null default 0,
  terkunci_sampai timestamptz,
  foto_tunggu text,
  foto_tunggu_pada timestamptz
);
alter table private.akun_agen enable row level security;
revoke all on private.akun_agen from public, anon, authenticated;

create function private.simpan_pin(p_agen uuid, p_pin text) returns void
language plpgsql security definer set search_path to '' as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then
    raise exception 'PIN harus 6 angka.';
  end if;
  insert into private.akun_agen (agen_id, pin_hash)
  values (p_agen, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)))
  on conflict (agen_id) do update set pin_hash = excluded.pin_hash, gagal = 0, terkunci_sampai = null;
end $$;

-- Hasilnya dikembalikan sebagai status, bukan error, supaya hitungan gagal tidak ikut batal
create function private.cek_pin(p_no_wa text, p_pin text, out agen_id uuid, out hasil text)
language plpgsql security definer set search_path to '' as $$
declare r private.akun_agen;
begin
  select k.* into r from private.akun_agen k join public.agen a on a.id = k.agen_id
  where private.wa_baku(a.no_wa) = private.wa_baku(p_no_wa) and a.status <> 'nonaktif'
  for update of k;
  if not found then hasil := 'salah'; return; end if;
  if r.terkunci_sampai > now() then hasil := 'terkunci'; return; end if;
  if r.pin_hash = extensions.crypt(coalesce(p_pin, ''), r.pin_hash) then
    update private.akun_agen k set gagal = 0, terkunci_sampai = null where k.agen_id = r.agen_id;
    agen_id := r.agen_id; hasil := 'ok';
  elsif r.gagal >= 4 then
    update private.akun_agen k set gagal = 0, terkunci_sampai = now() + interval '15 minutes' where k.agen_id = r.agen_id;
    hasil := 'terkunci';
  else
    update private.akun_agen k set gagal = r.gagal + 1 where k.agen_id = r.agen_id;
    hasil := 'salah';
  end if;
end $$;

create function public.daftar_agen_akun(p_nama text, p_no_wa text, p_kota text, p_perwakilan text, p_jabatan text, p_template text, p_pin text)
returns text language plpgsql security definer set search_path to '' as $$
declare v_kode text;
begin
  v_kode := public.daftar_agen(p_nama, p_no_wa, p_kota, p_perwakilan, p_jabatan, p_template);
  perform private.simpan_pin((select id from public.agen where kode = v_kode), p_pin);
  return v_kode;
end $$;

create function public.masuk_agen(p_no_wa text, p_pin text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare c record;
begin
  select * into c from private.cek_pin(p_no_wa, p_pin);
  if c.hasil <> 'ok' then return jsonb_build_object('hasil', c.hasil); end if;
  return (select jsonb_build_object('hasil', 'ok', 'agen', jsonb_build_object(
    'kode', kode, 'nama_lengkap', nama_lengkap, 'no_wa', no_wa, 'kota', kota, 'perwakilan', perwakilan,
    'jabatan', jabatan, 'template', template, 'foto_path', foto_path)) from public.agen where id = c.agen_id);
end $$;

-- Ganti foto dua langkah: pesan path acak, unggah, lalu pasang setelah berkasnya benar-benar ada
create function public.siapkan_foto_agen(p_no_wa text, p_pin text, p_foto uuid) returns text
language plpgsql security definer set search_path to '' as $$
declare c record;
begin
  select * into c from private.cek_pin(p_no_wa, p_pin);
  if c.hasil = 'ok' then
    update private.akun_agen k set foto_tunggu = 'pendaftar/' || p_foto || '.jpg', foto_tunggu_pada = now() where k.agen_id = c.agen_id;
  end if;
  return c.hasil;
end $$;

create function public.pasang_foto_agen(p_no_wa text, p_pin text) returns text
language plpgsql security definer set search_path to '' as $$
declare c record; v_path text;
begin
  select * into c from private.cek_pin(p_no_wa, p_pin);
  if c.hasil <> 'ok' then return c.hasil; end if;
  select foto_tunggu into v_path from private.akun_agen k where k.agen_id = c.agen_id;
  if not exists (select 1 from storage.objects where bucket_id = 'foto-agen' and name = v_path) then return 'belum_ada'; end if;
  update public.agen set foto_path = v_path where id = c.agen_id;
  update private.akun_agen k set foto_tunggu = null, foto_tunggu_pada = null where k.agen_id = c.agen_id;
  return 'ok';
end $$;

-- PIN baru dari staf, untuk agen lama atau yang lupa PIN. PIN hanya terlihat sekali, saat dibuat.
create function public.buat_pin_agen(p_id uuid) returns text
language plpgsql security definer set search_path to '' as $$
declare v_pin text;
begin
  if private.is_staf() is not true then raise exception 'Hanya staf yang bisa membuat PIN.' using errcode = '42501'; end if;
  v_pin := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
  perform private.simpan_pin(p_id, v_pin);
  return v_pin;
end $$;

create or replace function private.foto_boleh_diunggah(p_path text) returns boolean
language sql stable security definer set search_path to '' as $$
  select p_path like 'pendaftar/%' and (
    exists (select 1 from public.agen where foto_path = p_path and dibuat_pada > now() - interval '1 hour')
    or exists (select 1 from private.akun_agen where foto_tunggu = p_path and foto_tunggu_pada > now() - interval '10 minutes')) $$;

-- Foto agen yang belum aktif hanya bisa dibuka dengan path acaknya, dan tidak bisa didaftar
create policy "agen buka foto lewat path acak" on storage.objects for select to anon, authenticated
  using (bucket_id = 'foto-agen' and name like 'pendaftar/%'
         and storage.allow_any_operation(array['object.sign', 'object.sign_many']));

-- Path foto agen yang belum aktif hanya diberikan setelah masuk dengan PIN
create or replace function public.cari_kartu_agen(p_nama text, p_no_wa text)
returns table(kode text, nama_lengkap text, no_wa text, kota text, perwakilan text, jabatan text, template text, foto_path text)
language sql stable security definer set search_path to '' as $$
  select a.kode, a.nama_lengkap, a.no_wa, a.kota, a.perwakilan, a.jabatan, a.template,
         case when a.status = 'aktif' then a.foto_path end
  from public.agen a
  where a.status <> 'nonaktif'
    and private.wa_baku(a.no_wa) = private.wa_baku(p_no_wa)
    and private.nama_baku(p_nama) in (private.nama_baku(a.nama_lengkap), private.nama_baku(a.kode))
  limit 1 $$;

revoke all on function private.simpan_pin(uuid, text), private.cek_pin(text, text),
  public.daftar_agen_akun(text, text, text, text, text, text, text), public.masuk_agen(text, text),
  public.siapkan_foto_agen(text, text, uuid), public.pasang_foto_agen(text, text), public.buat_pin_agen(uuid)
  from public, anon, authenticated;
grant execute on function public.daftar_agen_akun(text, text, text, text, text, text, text), public.masuk_agen(text, text),
  public.siapkan_foto_agen(text, text, uuid), public.pasang_foto_agen(text, text) to anon, authenticated;
grant execute on function public.buat_pin_agen(uuid) to authenticated;
