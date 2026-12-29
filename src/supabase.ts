import { createClient } from '@supabase/supabase-js';

// URL dan publishable key memang aman berada di browser: hak akses diatur oleh RLS di database.
const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

export const supabase = createClient(
  env.VITE_SUPABASE_URL || 'https://dybhyzrqohvpabtygmqh.supabase.co',
  env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_yPSiqK_PzdcLfBklsuD_pQ_hnyBJfMT'
);

/** Ubah error Supabase menjadi pesan yang bisa dipahami staf. */
export function pesanError(error: unknown): string {
  const e = (error ?? {}) as { code?: string; message?: string };
  const msg = e.message || String(error);
  if (e.code === '23514') return 'Data belum sesuai: nama dan kota minimal 2 huruf, nomor WhatsApp 8 sampai 25 angka.';
  if (e.code === '42501') return 'Akun ini tidak punya izin untuk tindakan tersebut.';
  if (/invalid login credentials/i.test(msg)) return 'Email atau kata sandi salah.';
  if (/email not confirmed/i.test(msg)) return 'Email akun ini belum dikonfirmasi.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return 'Tidak bisa terhubung ke database. Periksa koneksi internet.';
  return msg;
}
