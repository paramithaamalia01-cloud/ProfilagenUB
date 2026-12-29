-- Agen membuka lagi kartunya: nomor WhatsApp dan nama (atau nomor ID) harus sama-sama cocok
create function public.cari_kartu_agen(p_nama text, p_no_wa text)
returns table(kode text, nama_lengkap text, no_wa text, kota text, perwakilan text, jabatan text, template text, foto_path text)
language sql stable security definer set search_path to '' as $$
  select a.kode, a.nama_lengkap, a.no_wa, a.kota, a.perwakilan, a.jabatan, a.template, a.foto_path
  from public.agen a
  where a.status <> 'nonaktif'
    and private.wa_baku(a.no_wa) = private.wa_baku(p_no_wa)
    and private.nama_baku(p_nama) in (private.nama_baku(a.nama_lengkap), private.nama_baku(a.kode))
  limit 1 $$;
revoke all on function public.cari_kartu_agen(text, text) from public;
grant execute on function public.cari_kartu_agen(text, text) to anon, authenticated;
