/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Shield,
  Download,
  UserCheck,
  Database,
  Lock,
  Unlock,
  Search,
  CheckCircle2,
  Camera,
  Phone,
  MapPin,
  Building2,
  Sparkles,
  Trash2,
  FileSpreadsheet,
  Award,
  Share2,
  User,
  ExternalLink,
  Info,
  KeyRound,
  Eye,
  Pencil
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import confetti from 'canvas-confetti';
import { supabase, pesanError } from './supabase';

interface AgentRecord {
  id: string;
  uniqueCode: string;
  fullName: string;
  phone: string;
  city: string;
  branch: string;
  role: string;
  tagline: string;
  photoUrl: string;
  templateType: 'idcard' | 'twibbon' | 'square' | 'banner';
  createdAt: string;
  photoPath?: string | null;
  oldPhotos?: string[];
  status?: 'menunggu' | 'aktif' | 'nonaktif';
}

const PLACEHOLDER_PHOTO =
  'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150" viewBox="0 0 24 24" fill="none" stroke="%23047857" stroke-width="1.5"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 4-6 8-6s8 2 8 6"/></svg>';
const PHOTO_BUCKET = 'foto-agen';
const PAGE_SIZE = 500;
const OLD_AGENTS_KEY = 'umrahbisa_agents_db';
const UPLOADED_KEY = 'umrahbisa_agents_uploaded';

/** Data agen versi lama di browser ini yang belum diunggah (dua contoh bawaan tidak dihitung). */
function readOldLocalAgents(): AgentRecord[] {
  try {
    const saved = JSON.parse(localStorage.getItem(OLD_AGENTS_KEY) || '[]') as AgentRecord[];
    const uploaded = JSON.parse(localStorage.getItem(UPLOADED_KEY) || '[]') as string[];
    return saved.filter((a) => a.id !== '1' && a.id !== '2' && !uploaded.includes(a.id));
  } catch {
    return [];
  }
}

/** Bucket foto bersifat privat, jadi foto dibuka lewat tautan sementara. */
async function signPhotos(rows: { foto_path: string | null }[]): Promise<Map<string | null, string>> {
  const paths = rows.flatMap((row) => (row.foto_path ? [row.foto_path] : []));
  const urls = new Map<string | null, string>();
  if (paths.length > 0) {
    const { data: signed } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600);
    signed?.forEach((item) => {
      if (item.path && item.signedUrl) urls.set(item.path, item.signedUrl);
    });
  }
  return urls;
}

const isValidPhoto = (file: File) =>
  ['image/jpeg', 'image/png'].includes(file.type) && file.size <= 5 * 1024 * 1024;

/** Perkecil foto supaya direktori ringan; data lokasi dari kamera ikut terbuang. */
async function shrinkPhoto(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 800 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Foto tidak bisa diproses di browser ini.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Foto tidak bisa diproses.'))), 'image/jpeg', 0.85)
  );
}

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

type AgentIdentity = { name: string; phone: string };

function checkPhotoResult(result: string) {
  if (result === 'ok') return;
  if (result === 'terlalu_sering') throw new Error('Foto sudah diganti beberapa kali. Coba lagi satu jam lagi.');
  if (result === 'tidak_ditemukan') throw new Error('Data agen tidak ditemukan.');
  throw new Error('Unggahan foto belum selesai.');
}

/** Agen mengganti fotonya sendiri: pesan path acak, unggah, lalu pasang. Data lain tidak bisa diubah dari sini. */
async function saveOwnPhoto(agent: AgentIdentity, file: Blob) {
  const photo = await shrinkPhoto(file);
  const photoId = crypto.randomUUID();
  const params = { p_nama: agent.name, p_no_wa: agent.phone, p_foto: photoId };
  const reserved = await supabase.rpc('pesan_foto_agen', params);
  if (reserved.error) throw reserved.error;
  checkPhotoResult(reserved.data);
  const { error } = await supabase.storage
    .from(PHOTO_BUCKET)
    .upload(`pendaftar/${photoId}.jpg`, photo, { contentType: 'image/jpeg' });
  if (error) throw error;
  const saved = await supabase.rpc('simpan_foto_agen', params);
  if (saved.error) throw saved.error;
  checkPhotoResult(saved.data);
}

async function fetchAgents(): Promise<AgentRecord[]> {
  const agents: AgentRecord[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('agen')
      .select('id, kode, nama_lengkap, no_wa, kota, perwakilan, jabatan, tagline, template, foto_path, foto_lama, status, dibuat_pada')
      .order('dibuat_pada', { ascending: false })
      .order('id')
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;

    const urls = await signPhotos(data);
    for (const row of data) {
      agents.push({
        id: row.id,
        uniqueCode: row.kode,
        fullName: row.nama_lengkap,
        phone: row.no_wa,
        city: row.kota,
        branch: row.perwakilan || '-',
        role: row.jabatan,
        tagline: row.tagline,
        photoUrl: urls.get(row.foto_path) || PLACEHOLDER_PHOTO,
        photoPath: row.foto_path,
        oldPhotos: row.foto_lama,
        templateType: row.template,
        status: row.status,
        createdAt: row.dibuat_pada,
      });
    }
    if (data.length < PAGE_SIZE) return agents;
  }
}

/** Direktori untuk umum: database hanya mengirim agen aktif, tanpa status. */
async function fetchPublicAgents(): Promise<AgentRecord[]> {
  const agents: AgentRecord[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .rpc('direktori_agen')
      .order('nama_lengkap')
      .order('kode')
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = data as {
      kode: string;
      nama_lengkap: string;
      no_wa: string;
      kota: string;
      perwakilan: string | null;
      jabatan: string;
      tagline: string;
      dibuat_pada: string;
      foto_path: string | null;
    }[];
    const urls = await signPhotos(rows);
    for (const row of rows) {
      agents.push({
        id: row.kode,
        uniqueCode: row.kode,
        fullName: row.nama_lengkap,
        phone: row.no_wa,
        city: row.kota,
        branch: row.perwakilan || '-',
        role: row.jabatan,
        tagline: row.tagline,
        photoUrl: urls.get(row.foto_path) || PLACEHOLDER_PHOTO,
        templateType: 'idcard',
        createdAt: row.dibuat_pada,
      });
    }
    if (rows.length < PAGE_SIZE) return agents;
  }
}

export default function App() {
  // Alamat /direktori langsung membuka direktori agen, supaya tautannya bisa dibagikan
  const [activeTab, setActiveTab] = useState<'generator' | 'directory' | 'admin' | 'guide'>(() =>
    /^\/direktori\/?$/.test(window.location.pathname) ? 'directory' : 'generator'
  );
  useEffect(() => {
    const path = activeTab === 'directory' ? '/direktori' : '/';
    if (window.location.pathname !== path) window.history.replaceState(null, '', path);
  }, [activeTab]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [publicAgents, setPublicAgents] = useState<AgentRecord[]>([]);
  const [directoryState, setDirectoryState] = useState<'memuat' | 'siap' | 'gagal'>('memuat');
  const [oldLocalAgents, setOldLocalAgents] = useState(readOldLocalAgents);
  const [isUploadingOld, setIsUploadingOld] = useState(false);

  // Form state
  const [fullName, setFullName] = useState('');
  const [uniqueCode, setUniqueCode] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [branch, setBranch] = useState('');
  const [role, setRole] = useState('Agen');
  const [tagline] = useState('Umrah BISA, Semua BISA Umrah');
  const [photoUrl, setPhotoUrl] = useState(PLACEHOLDER_PHOTO);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // Setelah terdaftar atau kartu dibuka lagi, data terkunci
  const [isLocked, setIsLocked] = useState(false);
  // Terisi bila nama dan nomor WhatsApp sudah dicocokkan, sehingga foto baru ikut tersimpan
  const [identity, setIdentity] = useState<AgentIdentity | null>(null);
  const [isSavingPhoto, setIsSavingPhoto] = useState(false);
  const [templateType, setTemplateType] = useState<'idcard' | 'twibbon' | 'square' | 'banner'>('idcard');
  const [isCardGenerated, setIsCardGenerated] = useState(false);

  // Admin state
  const [staffId, setStaffId] = useState<string | null>(null);
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAgentForView, setSelectedAgentForView] = useState<AgentRecord | null>(null);

  // Download loading state
  const [isDownloading, setIsDownloading] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setStaffId(session?.user.id ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // Data agen hanya dimuat untuk akun staf yang sudah diaktifkan admin
  useEffect(() => {
    if (!staffId) {
      setIsAdminLoggedIn(false);
      setAgents([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data: profile, error } = await supabase
          .from('profil_pengguna')
          .select('aktif')
          .eq('id', staffId)
          .maybeSingle();
        if (error) throw error;
        if (!profile?.aktif) {
          if (cancelled) return;
          setAdminError('Akun ini belum diaktifkan oleh admin.');
          await supabase.auth.signOut({ scope: 'local' });
          return;
        }
        const loaded = await fetchAgents();
        if (cancelled) return;
        setAgents(loaded);
        setAdminError(null);
        setPasswordInput('');
        setIsAdminLoggedIn(true);
      } catch (err) {
        if (!cancelled) setAdminError(pesanError(err));
      } finally {
        if (!cancelled) setIsLoggingIn(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [staffId]);

  // Pengunjung tanpa login melihat direktori publik; dimuat ulang setiap kali tab dibuka
  useEffect(() => {
    if (activeTab !== 'directory' || isAdminLoggedIn) return;
    let cancelled = false;
    fetchPublicAgents()
      .then((list) => {
        if (cancelled) return;
        setPublicAgents(list);
        setDirectoryState('siap');
      })
      .catch(() => {
        if (!cancelled) setDirectoryState('gagal');
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, isAdminLoggedIn]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    if (!isValidPhoto(file)) {
      alert('Foto harus JPG atau PNG dengan ukuran maksimal 5MB.');
      input.value = '';
      return;
    }
    if (identity) {
      setIsSavingPhoto(true);
      setCardNote(null);
      try {
        await saveOwnPhoto(identity, file);
        setPhotoUrl(await toDataUrl(file));
        setCardNote('Foto baru tersimpan. Unduh lagi kartu Anda supaya memakai foto ini.');
      } catch (err) {
        setCardNote(`Foto belum tersimpan, silakan pilih lagi. ${pesanError(err)}`);
      } finally {
        input.value = '';
        setIsSavingPhoto(false);
      }
      return;
    }
    setPhotoFile(file);
    setPhotoUrl(await toDataUrl(file));
    if (isLocked) setCardNote('Foto ini hanya dipakai di kartu yang Anda unduh. Untuk mengganti foto di direktori, tekan "Selesai", lalu buka kartu Anda lewat "Sudah terdaftar?".');
  };

  // Ganti foto agen yang sudah terdaftar, khusus staf
  const uploadPhoto = async (kode: string, file: File) => {
    const path = `pendaftar/${crypto.randomUUID()}.jpg`;
    const { error: uploadError } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(path, await shrinkPhoto(file), { contentType: 'image/jpeg' });
    if (uploadError) throw uploadError;
    const { error } = await supabase.from('agen').update({ foto_path: path }).eq('kode', kode);
    if (error) throw error;
  };

  const [photoBusyId, setPhotoBusyId] = useState<string | null>(null);
  const changePhoto = async (agent: AgentRecord, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isValidPhoto(file)) {
      alert('Foto harus JPG atau PNG dengan ukuran maksimal 5MB.');
      return;
    }
    setPhotoBusyId(agent.id);
    try {
      await uploadPhoto(agent.uniqueCode, file);
      if (agent.photoPath) await supabase.storage.from(PHOTO_BUCKET).remove([agent.photoPath]);
      setAgents(await fetchAgents());
    } catch (err) {
      alert(`Foto ${agent.fullName} belum tersimpan. ${pesanError(err)}`);
    } finally {
      setPhotoBusyId(null);
    }
  };

  // Batalkan foto yang keliru: pasang lagi foto sebelumnya
  const restorePhoto = async (agent: AgentRecord) => {
    const previous = agent.oldPhotos?.at(-1);
    if (!previous) return;
    setPhotoBusyId(agent.id);
    try {
      const { error } = await supabase
        .from('agen')
        .update({ foto_path: previous, foto_lama: agent.oldPhotos!.slice(0, -1) })
        .eq('id', agent.id);
      if (error) throw error;
      if (agent.photoPath) await supabase.storage.from(PHOTO_BUCKET).remove([agent.photoPath]);
      setAgents(await fetchAgents());
    } catch (err) {
      alert(`Foto ${agent.fullName} belum dikembalikan. ${pesanError(err)}`);
    } finally {
      setPhotoBusyId(null);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) return;
    if (!fullName || !phone || !city) {
      alert('Mohon lengkapi Nama Lengkap, No. WhatsApp, dan Kota/Domisili!');
      return;
    }
    setIsSaving(true);
    try {
      let photoNote = '';
      const register = () =>
        supabase.rpc('daftar_agen_berfoto', {
          p_nama: fullName,
          p_no_wa: phone,
          p_kota: city,
          p_perwakilan: branch || null,
          p_jabatan: role,
          p_template: templateType,
          p_foto: null,
        });
      let { data, error } = await register();
      // Nomor acak bisa sudah dipakai; percobaan berikutnya mendapat nomor baru
      for (let i = 0; i < 20 && error?.code === '23505'; i++) ({ data, error } = await register());
      if (error) throw error;
      const kode = data as string;
      // Mulai dari sini data terkunci, jadi klik ulang tidak mendaftar dua kali
      const registered = { name: kode, phone };
      setIdentity(registered);
      setIsLocked(true);
      setCardNote(null);
      if (photoFile) {
        try {
          await saveOwnPhoto(registered, photoFile);
        } catch (err) {
          photoNote = ` Namun fotonya belum tersimpan, silakan pilih fotonya lagi. ${pesanError(err)}`;
        }
      }
      if (isAdminLoggedIn) {
        try {
          setAgents(await fetchAgents());
        } catch (err) {
          photoNote += ` Daftar agen gagal diperbarui: ${pesanError(err)}`;
        }
      }
      setUniqueCode(kode);
      setIsCardGenerated(true);
      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 }
      });
      alert(`Berhasil! Data agen tersimpan di database dengan nomor ID ${kode}. Kartu bisa diunduh lagi dan fotonya bisa diganti lewat "Sudah terdaftar?".${photoNote}`);
    } catch (err) {
      alert(`Data agen belum tersimpan. ${pesanError(err)}`);
    } finally {
      setIsSaving(false);
    }
  };

  // Tampilkan lagi kartu agen yang sudah terdaftar, dengan nomor ID yang sama
  const openCard = async (agent: {
    kode: string;
    fullName: string;
    phone: string;
    city: string;
    branch: string;
    role: string;
    templateType: AgentRecord['templateType'];
    photo: string | null;
  }, verified: AgentIdentity | null) => {
    let photo = PLACEHOLDER_PHOTO;
    if (agent.photo) {
      try {
        const response = await fetch(agent.photo);
        if (response.ok) {
          photo = await toDataUrl(await response.blob());
        }
      } catch {
        // Kartu tetap dibuka; foto bisa dipilih lagi di formulir
      }
    }
    setFullName(agent.fullName);
    setPhone(agent.phone);
    setCity(agent.city);
    setBranch(agent.branch);
    setRole(agent.role);
    setTemplateType(agent.templateType);
    setPhotoFile(null);
    setPhotoUrl(photo);
    setUniqueCode(agent.kode);
    setIdentity(verified);
    setIsLocked(true);
    setIsCardGenerated(true);
    setActiveTab('generator');
    setCardNote(
      `Kartu ${agent.kode} sudah terbuka. Pilih desain, lalu unduh PNG atau PDF, dan ulangi untuk desain lain.` +
        (verified
          ? ' Untuk mengganti foto, pilih foto baru di bawah.'
          : photo === PLACEHOLDER_PHOTO
          ? ' Fotonya belum tersedia, jadi pilih lagi di bawah. Foto itu hanya dipakai di kartu dan tidak disimpan.'
          : '')
    );
  };

  // Hanya membuka kartu untuk diunduh, tidak bisa mengubah data tersimpan
  const openAgentCard = async (a: AgentRecord) => {
    setOpeningId(a.id);
    try {
      await openCard({
        kode: a.uniqueCode,
        fullName: a.fullName,
        phone: a.phone,
        city: a.city,
        branch: a.branch === '-' ? '' : a.branch,
        role: a.role,
        templateType: a.templateType,
        photo: a.photoUrl === PLACEHOLDER_PHOTO ? null : a.photoUrl,
      }, null);
      window.scrollTo({ top: 0 });
    } finally {
      setOpeningId(null);
    }
  };

  const [openingId, setOpeningId] = useState<string | null>(null);
  const closeCard = () => {
    setFullName('');
    setPhone('');
    setCity('');
    setBranch('');
    setRole('Agen');
    setPhotoFile(null);
    setPhotoUrl(PLACEHOLDER_PHOTO);
    setUniqueCode('');
    setIdentity(null);
    setIsLocked(false);
    setIsCardGenerated(false);
    setCardNote(null);
  };

  const [showReopen, setShowReopen] = useState(false);
  const [cardNote, setCardNote] = useState<string | null>(null);
  const [reopenName, setReopenName] = useState('');
  const [reopenPhone, setReopenPhone] = useState('');
  const [reopenNote, setReopenNote] = useState<string | null>(null);
  const [isReopening, setIsReopening] = useState(false);

  const handleReopen = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsReopening(true);
    setReopenNote(null);
    try {
      const { data, error } = await supabase.rpc('cari_kartu_agen', { p_nama: reopenName, p_no_wa: reopenPhone });
      if (error) throw error;
      const row = data[0];
      if (!row) {
        setReopenNote('Kartu tidak ditemukan. Tulis nama lengkap persis seperti saat mendaftar, atau nomor ID, dan nomor WhatsApp yang didaftarkan.');
        return;
      }
      const urls = await signPhotos([row]);
      await openCard({
        kode: row.kode,
        fullName: row.nama_lengkap,
        phone: row.no_wa,
        city: row.kota,
        branch: row.perwakilan || '',
        role: row.jabatan,
        templateType: row.template,
        photo: urls.get(row.foto_path) || null,
      }, { name: row.kode, phone: row.no_wa });
    } catch (err) {
      setReopenNote(pesanError(err));
    } finally {
      setIsReopening(false);
    }
  };

  const generateCardCanvas = async (): Promise<HTMLCanvasElement> => {
    const canvas = document.createElement('canvas');
    const isIdCard = templateType === 'idcard';
    const isTwibbon = templateType === 'twibbon';
    const isSquare = templateType === 'square';

    canvas.width = isIdCard ? 760 : isTwibbon ? 840 : isSquare ? 800 : 1000;
    canvas.height = isIdCard ? 1200 : isTwibbon ? 840 : isSquare ? 800 : 600;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context not available');

    // Background Gradient
    const bgGrad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    bgGrad.addColorStop(0, '#065f46');
    bgGrad.addColorStop(0.5, '#022c22');
    bgGrad.addColorStop(1, '#020617');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Gold Border
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = isIdCard ? 14 : 12;
    ctx.strokeRect(6, 6, canvas.width - 12, canvas.height - 12);

    const loadImage = (src: string): Promise<HTMLImageElement> => {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = (e) => reject(e);
        img.src = src;
      });
    };

    const drawContain = (img: HTMLImageElement, x: number, y: number, maxW: number, maxH: number) => {
      const hRatio = maxW / img.width;
      const vRatio = maxH / img.height;
      const ratio = Math.min(hRatio, vRatio);
      const w = img.width * ratio;
      const h = img.height * ratio;
      const dx = x + (maxW - w) / 2;
      const dy = y + (maxH - h) / 2;
      ctx.drawImage(img, dx, dy, w, h);
    };

    try {
      const [logo1, logo2, agentImg, wmLogo] = await Promise.all([
        loadImage('/assets/aistudio/Logo_UmrahBISA_98b467bf.png'),
        loadImage('/assets/aistudio/Logo_Alzam_f3f29718.png'),
        loadImage(photoUrl || 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><circle cx="75" cy="75" r="75" fill="%23047857"/></svg>'),
        loadImage('/assets/aistudio/Logo_Alzam_f3f29718.png')
      ]);

      // Background Watermark Logo (30% opacity / transparency)
      ctx.save();
      ctx.globalAlpha = 0.3;
      const wmSize = Math.min(canvas.width, canvas.height) * 0.65;
      const wmX = (canvas.width - wmSize) / 2;
      const wmY = (canvas.height - wmSize) / 2;
      ctx.drawImage(wmLogo, wmX, wmY, wmSize, wmSize);
      ctx.restore();

      // Top Header Row matching live preview:
      // Left Logo Container (White rounded box)
      const leftBoxX = 40;
      const leftBoxY = 40;
      const leftBoxW = 280;
      const leftBoxH = 95;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.beginPath();
      ctx.roundRect(leftBoxX, leftBoxY, leftBoxW, leftBoxH, 16);
      ctx.fill();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.stroke();

      drawContain(logo1, leftBoxX + 15, leftBoxY + 12, 115, 70);
      drawContain(logo2, leftBoxX + 140, leftBoxY + 12, 115, 70);

      // Right Accreditation & PPIU/PIHK info
      const rightX = canvas.width - 45;
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.roundRect(canvas.width - 320, leftBoxY, 275, 32, 16);
      ctx.fill();

      ctx.fillStyle = '#022c22';
      ctx.font = 'bold 14px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('AKREDITASI "A" (2024)', rightX - 15, leftBoxY + 22);

      ctx.font = 'bold 12px monospace';
      ctx.fillStyle = '#d1fae5';
      ctx.fillText('PPIU: 29042200007580001', rightX, leftBoxY + 60);
      ctx.fillText('PIHK: 29042200007580005', rightX, leftBoxY + 82);

      // Top Header Divider Line matching live preview
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.3)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(40, 160);
      ctx.lineTo(canvas.width - 40, 160);
      ctx.stroke();

      // Agent Photo
      const centerX = canvas.width / 2;
      const centerY = isIdCard ? 390 : isTwibbon ? 330 : isSquare ? 330 : 260;
      const photoSize = 180;

      ctx.save();
      ctx.beginPath();
      ctx.arc(centerX, centerY, photoSize / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      drawContain(agentImg, centerX - photoSize / 2, centerY - photoSize / 2, photoSize, photoSize);
      ctx.restore();

      // Photo border
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(centerX, centerY, photoSize / 2, 0, Math.PI * 2);
      ctx.stroke();

      // Name
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 32px sans-serif';
      ctx.textAlign = 'center';
      const nameY = centerY + photoSize / 2 + 50;
      ctx.fillText(fullName || 'Nama Agen Resmi', centerX, nameY);

      // Role Badge
      ctx.fillStyle = '#047857';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      const roleText = role || 'Agen';
      ctx.font = 'bold 16px sans-serif';
      const roleWidth = ctx.measureText(roleText).width + 40;
      ctx.beginPath();
      ctx.roundRect(centerX - roleWidth / 2, nameY + 20, roleWidth, 36, 18);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fde047';
      ctx.fillText(roleText, centerX, nameY + 44);

      // ID Code
      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 22px monospace';
      ctx.fillText(uniqueCode || '00001', centerX, nameY + 90);

      // City / Branch
      ctx.fillStyle = '#d1fae5';
      ctx.font = '16px sans-serif';
      ctx.fillText(`${city || 'Jakarta'} - ${branch || 'Kantor Pusat'}`, centerX, nameY + 125);

      // Phone Number
      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(`WA: ${phone || '0812xxxxxxx'}`, centerX, nameY + 155);

      // Footer
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.4)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(40, canvas.height - 70);
      ctx.lineTo(canvas.width - 40, canvas.height - 70);
      ctx.stroke();

      ctx.fillStyle = '#d1fae5';
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('www.umrahbisa.com', 50, canvas.height - 35);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#fde047';
      ctx.fillText('#SemuaBISAUmrah', canvas.width - 50, canvas.height - 35);

    } catch (err) {
      console.error('Canvas generation error:', err);
    }

    return canvas;
  };

  const downloadCardImage = async () => {
    setIsDownloading(true);
    try {
      const canvas = await generateCardCanvas();
      const fileName = `UmrahBISA-Agen-${(fullName || 'Profile').replace(/\s+/g, '_')}.png`;
      const dataUrl = canvas.toDataURL('image/png');

      const link = document.createElement('a');
      link.download = fileName;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      setIsDownloading(false);
      confetti({ particleCount: 50, spread: 60 });
    } catch (err: any) {
      console.error('Download error:', err);
      alert('Gagal mendownload gambar: ' + (err?.message || 'Terjadi kesalahan sistem'));
      setIsDownloading(false);
    }
  };

  const downloadCardPDF = async () => {
    setIsDownloading(true);
    try {
      const canvas = await generateCardCanvas();
      const imgData = canvas.toDataURL('image/png');
      
      const pdf = new jsPDF({
        orientation: canvas.width > canvas.height ? 'landscape' : 'portrait',
        unit: 'mm',
        format: 'a4'
      });

      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      
      const imgWidth = 100; // mm
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      
      const x = (pageWidth - imgWidth) / 2;
      const y = (pageHeight - imgHeight) / 2;

      pdf.addImage(imgData, 'PNG', x, y, imgWidth, imgHeight);
      pdf.save(`UmrahBISA-Agen-${(fullName || 'Profile').replace(/\s+/g, '_')}.pdf`);

      confetti({ particleCount: 50, spread: 60 });
    } catch (err: any) {
      console.error('PDF Download error:', err);
      alert('Gagal mendownload PDF: ' + (err?.message || 'Terjadi kesalahan sistem'));
    } finally {
      setIsDownloading(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    setAdminError(null);
    if (staffId) await supabase.auth.signOut({ scope: 'local' });
    const { error } = await supabase.auth.signInWithPassword({ email: emailInput.trim(), password: passwordInput });
    if (error) {
      setAdminError(pesanError(error));
      setIsLoggingIn(false);
    }
  };

  // Pindahkan data agen lama dari browser ini ke database. Data di browser tidak dihapus, hanya ditandai.
  const uploadOldAgents = async () => {
    setIsUploadingOld(true);
    const problems: string[] = [];
    let saved = 0;
    for (const old of oldLocalAgents) {
      try {
        const row = {
          nama_lengkap: old.fullName.trim(),
          no_wa: old.phone.replace(/[^0-9]/g, '').replace(/^62/, '0'),
          kota: old.city.trim(),
          perwakilan: old.branch?.trim() || null,
          jabatan: old.role === 'Kantor Perwakilan Agen' ? old.role : 'Agen',
          template: old.templateType,
          dibuat_pada: old.createdAt,
        };
        // Nomor ID lama dipertahankan supaya cocok dengan kartu yang sudah dibagikan
        let result = await supabase.from('agen').insert({ ...row, kode: old.uniqueCode }).select('kode').single();
        for (let i = 0; i < 20 && result.error?.code === '23505'; i++) {
          result = await supabase.from('agen').insert(row).select('kode').single();
        }
        if (result.error) throw result.error;
        const kode = result.data.kode as string;
        saved += 1;
        const uploaded = JSON.parse(localStorage.getItem(UPLOADED_KEY) || '[]') as string[];
        localStorage.setItem(UPLOADED_KEY, JSON.stringify([...uploaded, old.id]));
        if (kode !== old.uniqueCode) {
          problems.push(`${old.fullName}: nomor ${old.uniqueCode} sudah dipakai, nomor barunya ${kode}.`);
        }
        const type = old.photoUrl.match(/^data:(image\/(?:jpeg|png));base64,/)?.[1];
        if (type) {
          try {
            const blob = await (await fetch(old.photoUrl)).blob();
            await uploadPhoto(kode, new File([blob], kode, { type }));
          } catch (err) {
            problems.push(`${old.fullName}: data masuk, tetapi foto gagal diunggah. ${pesanError(err)}`);
          }
        }
      } catch (err) {
        problems.push(`${old.fullName}: belum masuk. ${pesanError(err)}`);
      }
    }
    setOldLocalAgents(readOldLocalAgents());
    try {
      setAgents(await fetchAgents());
    } catch (err) {
      problems.push(`Daftar agen gagal dimuat ulang. ${pesanError(err)}`);
    }
    setIsUploadingOld(false);
    alert([`${saved} data agen masuk ke database.`, ...problems].join('\n'));
  };

  const changeStatus = async (id: string, status: AgentRecord['status']) => {
    const { error } = await supabase.from('agen').update({ status }).eq('id', id);
    if (error) {
      alert(`Status belum berubah. ${pesanError(error)}`);
      return;
    }
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
  };

  // Staf mengubah data agen; aturan nama, nomor, dan kantor kembar dijaga database
  const [agentToEdit, setAgentToEdit] = useState<AgentRecord | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const openEdit = (agent: AgentRecord) => {
    setEditError(null);
    setAgentToEdit(agent);
  };

  const saveEdit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!agentToEdit) return;
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    setEditError(null);
    setIsSavingEdit(true);
    try {
      const { data, error } = await supabase
        .from('agen')
        .update({
          nama_lengkap: value('nama'),
          no_wa: value('no_wa'),
          kota: value('kota'),
          perwakilan: value('perwakilan') || null,
          jabatan: value('jabatan'),
        })
        .eq('id', agentToEdit.id)
        .select('nama_lengkap, no_wa, kota, perwakilan, jabatan');
      if (error) throw error;
      // RLS tidak memberi error saat ditolak, hanya tidak mengubah baris apa pun
      if (data.length === 0) throw new Error('Agen ini sudah dihapus atau akun Anda tidak punya izin.');
      const row = data[0];
      setAgents((prev) =>
        prev.map((a) =>
          a.id === agentToEdit.id
            ? { ...a, fullName: row.nama_lengkap, phone: row.no_wa, city: row.kota, branch: row.perwakilan || '-', role: row.jabatan }
            : a
        )
      );
      setAgentToEdit(null);
    } catch (err) {
      setEditError(`Perubahan belum tersimpan. ${pesanError(err)}`);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const exportToCSV = () => {
    const headers = ['ID,Kode Agen,Nama Lengkap,No WhatsApp,Kota,Perwakilan,Jabatan,Tagline,Tanggal Terdaftar\n'];
    const rows = agents.map(a => 
      `"${a.id}","${a.uniqueCode}","${a.fullName}","${a.phone}","${a.city}","${a.branch}","${a.role}","${a.tagline}","${new Date(a.createdAt).toLocaleDateString('id-ID')}"`
    );
    const csvContent = 'data:text/csv;charset=utf-8,' + headers.concat(rows).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Database_Agen_UmrahBISA_${new Date().toISOString().slice(0,10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const [agentToDelete, setAgentToDelete] = useState<string | null>(null);
  const confirmDeleteAgent = (id: string) => {
    setAgentToDelete(id);
  };

  const executeDelete = async () => {
    if (!agentToDelete) return;
    const { data, error } = await supabase.from('agen').delete().eq('id', agentToDelete).select('foto_path, foto_lama');
    // RLS tidak memberi error saat ditolak, hanya tidak menghapus baris apa pun
    if (error || data.length === 0) {
      alert(error ? pesanError(error) : 'Data tidak terhapus. Hanya admin yang bisa menghapus agen.');
      setAgentToDelete(null);
      return;
    }
    const photos = [data[0].foto_path, ...data[0].foto_lama].filter(Boolean);
    if (photos.length > 0) await supabase.storage.from(PHOTO_BUCKET).remove(photos);
    setAgents((prev) => prev.filter(a => a.id !== agentToDelete));
    if (selectedAgentForView?.id === agentToDelete) {
      setSelectedAgentForView(null);
    }
    setAgentToDelete(null);
  };

  const filteredAgents = (isAdminLoggedIn ? agents : publicAgents).filter(a => 
    a.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
    a.uniqueCode.toLowerCase().includes(searchTerm.toLowerCase()) ||
    a.phone.includes(searchTerm) ||
    a.city.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const isOffice = (a: AgentRecord) => a.role === 'Kantor Perwakilan Agen';
  const directoryGroups = [
    {
      id: 'kantor-perwakilan',
      title: 'Kantor Perwakilan',
      note: 'Kantor resmi yang mewakili UmrahBISA di daerahnya.',
      isOffice: true,
      agents: filteredAgents.filter(isOffice),
    },
    {
      id: 'agen',
      title: 'Agen',
      note: 'Agen perorangan resmi UmrahBISA.',
      isOffice: false,
      agents: filteredAgents.filter((a) => !isOffice(a)),
    },
  ];

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 flex flex-col font-sans">
      {/* Top Banner / Header */}
      <header className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-900 border-b border-emerald-700/50 shadow-xl sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col md:flex-row justify-between items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-amber-400 to-yellow-200 flex items-center justify-center shadow-lg border border-amber-300">
              <Sparkles className="w-7 h-7 text-emerald-950" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-black tracking-wider text-white">Umrah<span className="text-amber-400">BISA</span></h1>
                <span className="bg-amber-400/20 text-amber-300 border border-amber-400/30 text-xs px-2 py-0.5 rounded-full font-semibold">PPIU & PIHK Resmi</span>
              </div>
              <p className="text-xs text-emerald-200/80">PT. ALZAM MANDIRI WISATA • Akreditasi A (2024)</p>
              <p className="text-[10px] text-amber-300 font-mono">PPIU: 29042200007580001 | PIHK: 29042200007580005</p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="flex items-center bg-emerald-950/60 p-1.5 rounded-2xl border border-emerald-700/50 shadow-inner overflow-x-auto max-w-full">
            <button
              onClick={() => setActiveTab('generator')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'generator'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                  : 'text-emerald-100 hover:text-white hover:bg-emerald-800/50'
              }`}
            >
              <Camera className="w-4 h-4" />
              Buat Kartu & Profil
            </button>
            <button
              onClick={() => setActiveTab('directory')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'directory'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                  : 'text-emerald-100 hover:text-white hover:bg-emerald-800/50'
              }`}
            >
              <UserCheck className="w-4 h-4" />
              Direktori Agen{isAdminLoggedIn && ` (${agents.length})`}
            </button>
            <button
              onClick={() => setActiveTab('admin')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'admin'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                  : 'text-emerald-100 hover:text-white hover:bg-emerald-800/50'
              }`}
            >
              <Database className="w-4 h-4" />
              Database Admin {isAdminLoggedIn && <span className="w-2 h-2 rounded-full bg-green-300 animate-pulse"></span>}
            </button>
            <button
              onClick={() => setActiveTab('guide')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'guide'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                  : 'text-emerald-100 hover:text-white hover:bg-emerald-800/50'
              }`}
            >
              <Info className="w-4 h-4" />
              Info & Legalitas
            </button>
          </nav>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        
        {/* TAB 1: GENERATOR */}
        {activeTab === 'generator' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            
            {/* Form Column */}
            <div className="lg:col-span-6 bg-slate-800/90 border border-slate-700/80 rounded-3xl p-6 sm:p-8 shadow-2xl backdrop-blur-md">
              <div className="flex items-center gap-3 mb-6 pb-4 border-b border-slate-700">
                <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-2xl">
                  <Award className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white">Formulir Profil & ID Agen</h2>
                  <p className="text-xs text-slate-400">Isi data diri Anda untuk membuat kartu resmi & twibbon instan</p>
                </div>
              </div>

              <div className="mb-6 bg-slate-900/60 border border-slate-700 rounded-2xl p-4 space-y-3">
                {isLocked ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
                      <Lock className="w-4 h-4 shrink-0" />
                      Data terkunci
                    </span>
                    <button
                      type="button"
                      onClick={closeCard}
                      disabled={isSavingPhoto || isSaving}
                      className="px-3 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Selesai
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-expanded={showReopen}
                    onClick={() => setShowReopen((v) => !v)}
                    className="w-full flex items-center gap-2 text-left text-sm font-semibold text-amber-400 cursor-pointer"
                  >
                    <KeyRound className="w-4 h-4 shrink-0" />
                    Sudah terdaftar? Ganti foto atau unduh ulang kartu
                  </button>
                )}
                {!isLocked && showReopen && (
                  <form onSubmit={handleReopen} className="space-y-3">
                    <input
                      type="text"
                      required
                      aria-label="Nama terdaftar atau nomor ID"
                      placeholder="Nama terdaftar atau nomor ID"
                      value={reopenName}
                      onChange={(e) => setReopenName(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 text-sm"
                    />
                    <input
                      type="tel"
                      required
                      aria-label="Nomor WhatsApp terdaftar"
                      placeholder="Nomor WhatsApp terdaftar"
                      value={reopenPhone}
                      onChange={(e) => setReopenPhone(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 text-sm"
                    />
                    <button
                      type="submit"
                      disabled={isReopening}
                      className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-sm cursor-pointer disabled:opacity-50"
                    >
                      {isReopening ? 'Mencari...' : 'Buka Kartu Saya'}
                    </button>
                  </form>
                )}
                {(isLocked ? cardNote : reopenNote) && (
                  <p role="status" className="text-xs text-slate-300 leading-relaxed">{isLocked ? cardNote : reopenNote}</p>
                )}
              </div>

              <form onSubmit={handleGenerate} className="space-y-5">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                    Nama Lengkap & Gelar *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Cth: H. Ahmad Fauzi, Lc."
                    readOnly={isLocked}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full read-only:opacity-60 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                      Nomor ID Agen / Referensi
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={uniqueCode}
                      placeholder="Otomatis setelah disimpan"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-amber-400 font-mono font-bold placeholder-slate-500 placeholder:font-normal focus:outline-none text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                      No. WhatsApp / HP *
                    </label>
                    <input
                      type="tel"
                      required
                      placeholder="Cth: 08123456789"
                      readOnly={isLocked}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full read-only:opacity-60 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                      Kota / Domisili *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Cth: Jakarta Selatan"
                      readOnly={isLocked}
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full read-only:opacity-60 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                      Perwakilan/Agen Daerah Mana
                    </label>
                    <input
                      type="text"
                      placeholder={isLocked ? '-' : 'Cth: Agen Bogor'}
                      readOnly={isLocked}
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      className="w-full read-only:opacity-60 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                    Jabatan / Posisi *
                  </label>
                  <select
                    disabled={isLocked}
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:border-emerald-500 text-sm font-bold"
                  >
                    <option value="Agen">Agen</option>
                    <option value="Kantor Perwakilan Agen">Kantor Perwakilan Agen</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                    Tagline Resmi (Terkunci)
                  </label>
                  <div className="w-full bg-slate-900/80 border border-emerald-500/40 rounded-xl px-4 py-3 text-amber-400 font-bold text-sm flex items-center justify-between">
                    <span>Umrah BISA, Semua BISA Umrah</span>
                    <span className="text-[10px] bg-emerald-600/30 text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-500/30">Terkunci</span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                    Pilih Desain / Template
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { id: 'idcard', label: 'ID Card Resmi' },
                      { id: 'twibbon', label: 'Twibbon Feed' },
                      { id: 'square', label: 'Foto Profil WA' },
                      { id: 'banner', label: 'Banner Story' }
                    ].map((t) => (
                      <button
                        type="button"
                        key={t.id}
                        onClick={() => setTemplateType(t.id as any)}
                        className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition text-center ${
                          templateType === t.id
                            ? 'bg-emerald-600 border-amber-400 text-white shadow-lg shadow-emerald-900/50'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5">
                    Foto Agen (Upload / Ganti)
                  </label>
                  <div className="flex items-center gap-4">
                    <img
                      src={photoUrl}
                      alt="Preview"
                      className="w-16 h-16 rounded-2xl object-cover border-2 border-amber-400 shadow-md"
                    />
                    <div className="flex-1">
                      <input
                        type="file"
                        accept="image/jpeg,image/png"
                        aria-label="Foto agen"
                        disabled={isSavingPhoto || isSaving}
                        onChange={handleImageUpload}
                        className="w-full text-xs text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-emerald-600 file:text-white hover:file:bg-emerald-500 cursor-pointer"
                      />
                      <p className="text-[10px] text-slate-400 mt-1">{isSavingPhoto ? 'Menyimpan foto...' : 'Format JPG/PNG maks 5MB. Gunakan foto formal/semi-formal.'}</p>
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-slate-400">
                  Selain foto, data tidak bisa diubah setelah disimpan. Setelah disimpan, nama, foto, nomor WhatsApp, dan kota Anda langsung tampil di Direktori Agen yang bisa dilihat semua orang.
                </p>

                {!isLocked && (
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="w-full py-4 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-400 hover:from-amber-400 hover:to-yellow-300 text-slate-950 font-black rounded-2xl shadow-xl hover:shadow-amber-500/20 transition-all flex items-center justify-center gap-2 text-base cursor-pointer mt-4"
                  >
                    <Sparkles className="w-5 h-5" />
                    {isSaving ? 'Menyimpan...' : 'Simpan & Buat Kartu Agen Sekarang'}
                  </button>
                )}
              </form>
            </div>

            {/* Preview Column */}
            <div className="lg:col-span-6 sticky top-24 flex flex-col items-center">
              {!isCardGenerated ? (
                <div className="w-full bg-slate-800/80 border border-slate-700/80 rounded-3xl p-12 text-center shadow-xl space-y-4 my-auto">
                  <div className="w-16 h-16 bg-amber-400/20 border border-amber-400 text-amber-400 rounded-2xl flex items-center justify-center mx-auto shadow">
                    <Sparkles className="w-8 h-8" />
                  </div>
                  <h3 className="text-lg font-bold text-white">Live Preview Kartu Agen</h3>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                    Silakan isi formulir data diri di sebelah kiri, lalu klik tombol <strong className="text-amber-400">"Simpan & Buat Kartu Agen Sekarang"</strong> untuk memunculkan pratinjau kartu dan tombol unduh.
                  </p>
                </div>
              ) : (
                <div className="w-full flex flex-col items-center">
                  <div className="w-full flex flex-wrap justify-between items-center gap-2 mb-3">
                    <span className="text-sm font-bold text-slate-300 flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping"></span>
                      Live Preview Kartu & Profil
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={downloadCardImage}
                        disabled={isDownloading}
                        className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-lg transition disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {isDownloading ? 'Memproses...' : 'PNG'}
                      </button>
                      <button
                        onClick={downloadCardPDF}
                        disabled={isDownloading}
                        className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-lg transition disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {isDownloading ? 'Memproses...' : 'PDF'}
                      </button>
                    </div>
                  </div>

                  {/* THE CARD RENDER CONTAINER */}
                  <div 
                    ref={cardRef} 
                    style={{
                      background: 'linear-gradient(to bottom, #065f46, #022c22, #020617)',
                      borderColor: '#f59e0b',
                      color: '#ffffff',
                    }}
                    className={`relative overflow-hidden shadow-2xl transition-all ${
                      templateType === 'idcard' 
                        ? 'w-[380px] h-[600px] rounded-3xl border-4 flex flex-col justify-between p-6'
                        : templateType === 'twibbon'
                        ? 'w-[420px] h-[420px] rounded-3xl border-4 flex flex-col justify-between p-5'
                        : templateType === 'square'
                        ? 'w-[400px] h-[400px] rounded-full border-8 flex flex-col items-center justify-center p-6 text-center relative'
                        : 'w-[500px] h-[300px] rounded-2xl border-4 p-6 flex flex-col justify-between'
                    }`}
                  >
                    {/* Background Watermark Logo (30% transparency) */}
                    <div className="absolute inset-0 flex items-center justify-center opacity-30 pointer-events-none overflow-hidden">
                      <img 
                        src="/assets/aistudio/Logo_Alzam_f3f29718.png" 
                        alt="Watermark Logo" 
                        crossOrigin="anonymous"
                        className="w-3/4 h-3/4 object-contain filter blur-[0.5px]" 
                      />
                    </div>

                    {/* Background Islamic Geometric Pattern Watermark */}
                    <div className="absolute inset-0 opacity-10 pointer-events-none bg-[radial-gradient(#f59e0b_1px,transparent_1px)] [background-size:16px_16px]"></div>

                    {/* Top Branding Header with Both Official Logos */}
                    <div style={{ borderColor: 'rgba(245, 158, 11, 0.3)' }} className="relative z-10 flex items-center justify-between border-b pb-3">
                      <div className="flex items-center gap-2">
                        <div style={{ backgroundColor: 'rgba(255, 255, 255, 0.95)', borderColor: '#f59e0b' }} className="p-1.5 rounded-2xl shadow-lg border-2 flex items-center gap-2">
                          <img 
                            src="/assets/aistudio/Logo_UmrahBISA_98b467bf.png" 
                            alt="Logo UmrahBISA" 
                            crossOrigin="anonymous"
                            className="w-12 h-12 object-contain" 
                          />
                          <img 
                            src="/assets/aistudio/Logo_Alzam_f3f29718.png" 
                            alt="Logo PT Alzam" 
                            crossOrigin="anonymous"
                            className="w-12 h-12 object-contain" 
                          />
                        </div>
                      </div>
                      <div className="text-right">
                        <span style={{ backgroundColor: '#f59e0b', color: '#022c22' }} className="text-[10px] px-2.5 py-0.5 rounded-full font-extrabold uppercase shadow">
                          Akreditasi "A" (2024)
                        </span>
                        <p style={{ color: '#d1fae5' }} className="text-[9px] mt-1 leading-tight font-mono font-bold">PPIU: 29042200007580001</p>
                        <p style={{ color: '#d1fae5' }} className="text-[9px] leading-tight font-mono font-bold">PIHK: 29042200007580005</p>
                      </div>
                    </div>

                    {/* Center Content based on template */}
                    {templateType === 'idcard' && (
                      <div className="relative z-10 flex flex-col items-center text-center my-auto">
                        <div className="relative mb-3">
                          <div className="absolute -inset-1.5 rounded-full blur opacity-70" style={{ background: 'linear-gradient(to right, #f59e0b, #fef08a)' }}></div>
                          <img
                            src={photoUrl}
                            alt="Agent"
                            crossOrigin="anonymous"
                            className="relative w-28 h-28 rounded-full object-cover border-4 shadow-xl"
                            style={{ borderColor: '#022c22' }}
                          />
                          <span className="absolute bottom-0 right-0 p-1 rounded-full border-2 shadow" style={{ backgroundColor: '#047857', color: '#fde047', borderColor: '#022c22' }}>
                            <CheckCircle2 className="w-4 h-4" />
                          </span>
                        </div>

                        <h2 className="text-xl font-black text-white tracking-wide">{fullName || 'Nama Agen Resmi'}</h2>
                        <span style={{ backgroundColor: 'rgba(245, 158, 11, 0.2)', borderColor: 'rgba(245, 158, 11, 0.5)', color: '#fde047' }} className="inline-block px-3 py-1 border rounded-full text-xs font-mono font-bold mt-1">
                          {uniqueCode}
                        </span>
                        <p style={{ color: '#a7f3d0' }} className="text-sm font-bold mt-1">{role}</p>

                        <div style={{ backgroundColor: 'rgba(6, 95, 70, 0.7)', borderColor: 'rgba(5, 150, 105, 0.6)' }} className="mt-3 border rounded-xl px-3.5 py-2.5 w-full text-left space-y-1.5 text-xs text-emerald-100">
                          <div className="flex items-center gap-2">
                            <MapPin style={{ color: '#f59e0b' }} className="w-4 h-4 shrink-0" />
                            <span>Domisili: <strong style={{ color: '#ffffff' }}>{city || 'Jakarta'}</strong> ({branch})</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Phone style={{ color: '#f59e0b' }} className="w-4 h-4 shrink-0" />
                            <span>WA: <strong style={{ color: '#ffffff' }}>{phone || '0812xxxxxxx'}</strong></span>
                          </div>
                        </div>
                      </div>
                    )}

                    {templateType === 'twibbon' && (
                      <div className="relative z-10 flex flex-col items-center text-center my-auto">
                        <div className="relative mb-2">
                          <div className="absolute -inset-1 rounded-full blur-sm opacity-80" style={{ backgroundColor: '#f59e0b' }}></div>
                          <img
                            src={photoUrl}
                            alt="Agent"
                            className="relative w-24 h-24 rounded-full object-cover border-3 shadow-lg"
                            style={{ borderColor: '#022c22' }}
                          />
                        </div>
                        <h3 className="text-lg font-black text-white">{fullName || 'Nama Agen'}</h3>
                        <span style={{ backgroundColor: 'rgba(4, 120, 87, 0.7)', borderColor: 'rgba(16, 185, 129, 0.6)', color: '#fde047' }} className="inline-block px-3 py-0.5 border font-bold text-xs rounded-full mt-1">
                          {role}
                        </span>
                        <p style={{ color: '#fde047' }} className="text-xs font-mono font-bold mt-1">{uniqueCode} | {city}</p>
                        <p style={{ color: '#d1fae5' }} className="text-xs font-bold mt-0.5">WA: {phone || '0812xxxxxxx'}</p>
                        <div style={{ backgroundColor: 'rgba(2, 44, 34, 0.9)', borderColor: 'rgba(245, 158, 11, 0.5)' }} className="border rounded-xl px-4 py-1.5 mt-2 text-xs text-emerald-100 font-semibold">
                          ✨ Mitra Resmi UmrahBISA
                        </div>
                      </div>
                    )}

                    {templateType === 'square' && (
                      <div className="relative z-10 flex flex-col items-center text-center justify-center h-full">
                        <img
                          src={photoUrl}
                          alt="Agent"
                          className="w-24 h-24 rounded-full object-cover border-4 shadow-2xl mb-2"
                          style={{ borderColor: '#f59e0b' }}
                        />
                        <h3 className="text-base font-black text-white">{fullName || 'Nama Agen'}</h3>
                        <span style={{ backgroundColor: '#065f46', color: '#fde047' }} className="text-xs px-3 py-0.5 rounded-full font-bold mt-1">
                          {role}
                        </span>
                        <span style={{ color: '#fde047' }} className="text-xs font-mono font-bold mt-1">{uniqueCode}</span>
                        <p style={{ color: '#a7f3d0' }} className="text-xs mt-1">{city} - {branch}</p>
                        <p style={{ color: '#fde047' }} className="text-xs font-bold mt-0.5">WA: {phone || '0812xxxxxxx'}</p>
                      </div>
                    )}

                    {templateType === 'banner' && (
                      <div className="relative z-10 flex items-center gap-4 my-auto">
                        <img
                          src={photoUrl}
                          alt="Agent"
                          className="w-24 h-24 rounded-2xl object-cover border-2 shadow-xl shrink-0"
                          style={{ borderColor: '#f59e0b' }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span style={{ backgroundColor: '#f59e0b', color: '#022c22' }} className="text-[10px] px-2 py-0.5 rounded font-bold">AGEN RESMI</span>
                            <span style={{ backgroundColor: '#047857', color: '#fde047' }} className="text-[10px] px-2 py-0.5 rounded font-bold">{role}</span>
                          </div>
                          <h3 className="text-lg font-black text-white truncate">{fullName || 'Nama Agen Resmi'}</h3>
                          <p style={{ color: '#fde047' }} className="text-sm font-mono font-bold">{uniqueCode}</p>
                          <p style={{ color: '#a7f3d0' }} className="text-xs mt-0.5">{city} | {phone} ({branch})</p>
                        </div>
                      </div>
                    )}

                    {/* Bottom Footer Stamp */}
                    <div style={{ borderColor: 'rgba(245, 158, 11, 0.3)' }} className="relative z-10 pt-2 border-t flex justify-between items-center text-[10px] text-emerald-200 font-semibold">
                      <span>www.umrahbisa.com</span>
                      <span style={{ color: '#fde047' }} className="font-bold">#SemuaBISAUmrah</span>
                    </div>
                  </div>

                  <p className="text-xs text-slate-400 text-center mt-4">
                    💡 Data Anda tersimpan di database perusahaan. Nama, foto, nomor WhatsApp, dan kota Anda tampil di Direktori Agen untuk umum.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
        {activeTab === 'directory' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-center gap-4 bg-slate-800/80 p-6 rounded-3xl border border-slate-700">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <UserCheck className="w-6 h-6 text-emerald-400" />
                  Direktori Agen Resmi UmrahBISA
                </h2>
                <p className="text-xs text-slate-400">Daftar agen yang telah terdaftar dan memiliki kartu resmi</p>
              </div>

              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3.5 top-3 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="Cari nama, kode agen, kota..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-10 pr-4 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Kantor perwakilan dan agen ditampilkan terpisah */}
            {filteredAgents.length > 0 && (
              <nav aria-label="Bagian direktori" className="grid grid-cols-2 gap-3">
                {directoryGroups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => document.getElementById(group.id)?.scrollIntoView({ behavior: 'smooth' })}
                    disabled={group.agents.length === 0}
                    className={`rounded-2xl border px-3 py-3 text-sm font-bold flex flex-wrap items-center justify-center gap-x-2 cursor-pointer transition disabled:opacity-40 disabled:cursor-default ${
                      group.isOffice
                        ? 'bg-amber-400 border-amber-300 text-slate-950 hover:bg-amber-300'
                        : 'bg-emerald-700 border-emerald-500 text-white hover:bg-emerald-600'
                    }`}
                  >
                    {group.isOffice ? <Building2 className="w-4 h-4" /> : <User className="w-4 h-4" />}
                    {group.title}
                    <span>({group.agents.length})</span>
                  </button>
                ))}
              </nav>
            )}

            {directoryGroups
              .filter((group) => group.agents.length > 0)
              .map((group) => (
                <section key={group.id} id={group.id} aria-labelledby={`${group.id}-judul`} className="scroll-mt-56 md:scroll-mt-44 lg:scroll-mt-28 space-y-4">
                  <div className={`border-l-4 pl-4 ${group.isOffice ? 'border-amber-400' : 'border-emerald-500'}`}>
                    <h3 id={`${group.id}-judul`} className={`text-lg font-bold ${group.isOffice ? 'text-amber-400' : 'text-emerald-400'}`}>
                      {group.title} <span className="text-sm font-semibold text-slate-400">({group.agents.length})</span>
                    </h3>
                    <p className="text-xs text-slate-400">{group.note}</p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {group.agents.map((agent) => (
                      <div
                        key={agent.id}
                        className={`border rounded-3xl p-6 shadow-xl flex flex-col justify-between transition ${
                          group.isOffice
                            ? 'bg-amber-950/40 border-amber-400/70 hover:border-amber-300'
                            : 'bg-slate-800/90 border-slate-700 hover:border-emerald-500/50'
                        }`}
                      >
                        <div>
                          {group.isOffice && (
                            <span className="mb-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-slate-950">
                              <Building2 className="w-3.5 h-3.5" />
                              Kantor Perwakilan
                            </span>
                          )}
                          <div className="flex items-start justify-between gap-4 mb-4">
                            <div className="flex items-center gap-3">
                              <img
                                src={agent.photoUrl}
                                alt={agent.fullName}
                                className="w-14 h-14 rounded-2xl object-cover border-2 border-amber-400 shadow-md"
                              />
                              <div>
                                <h3 className="font-bold text-white text-base">{agent.fullName}</h3>
                                <span className="text-xs font-mono text-amber-400 font-semibold bg-amber-400/10 px-2 py-0.5 rounded-md inline-block mt-0.5">
                                  {agent.uniqueCode}
                                </span>
                              </div>
                            </div>
                            <span className="text-[10px] bg-emerald-900 text-emerald-200 border border-emerald-700 px-2 py-1 rounded-lg">
                              {agent.city}
                            </span>
                          </div>

                          <div className="space-y-1.5 text-xs text-slate-300 mb-4 bg-slate-900/60 p-3 rounded-xl border border-slate-800">
                            <p className="flex items-center gap-2">
                              <Building2 className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Cabang: <strong>{agent.branch}</strong></span>
                            </p>
                            <p className="flex items-center gap-2">
                              <Phone className="w-3.5 h-3.5 text-emerald-400" />
                              <span>WhatsApp: <strong className="text-amber-300">{agent.phone}</strong></span>
                            </p>
                            <p className="flex items-center gap-2">
                              <Award className="w-3.5 h-3.5 text-amber-400" />
                              <span>Jabatan: <strong>{agent.role}</strong></span>
                            </p>
                          </div>

                          {agent.tagline && (
                            <p className="text-xs italic text-slate-400 mb-4 bg-slate-900/40 p-2.5 rounded-lg border border-slate-800">
                              "{agent.tagline}"
                            </p>
                          )}
                        </div>

                        <div className="pt-4 border-t border-slate-700 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[10px] text-slate-500">
                            Terdaftar: {new Date(agent.createdAt).toLocaleDateString('id-ID')}
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => openAgentCard(agent)}
                              disabled={openingId !== null}
                              aria-label={`Unduh kartu ${agent.fullName}`}
                              className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-bold flex items-center gap-1 shadow cursor-pointer disabled:opacity-50"
                            >
                              <Download className="w-3.5 h-3.5" />
                              {openingId === agent.id ? 'Membuka...' : 'Unduh Kartu'}
                            </button>
                            <a
                              href={`https://wa.me/${agent.phone.replace(/^0/, '62')}`}
                              target="_blank"
                              rel="noreferrer"
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-medium flex items-center gap-1 shadow"
                            >
                              <Share2 className="w-3.5 h-3.5" />
                              Chat WA
                            </a>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}

            {filteredAgents.length === 0 && (
              <div className="py-12 text-center text-slate-400">
                <User className="w-12 h-12 mx-auto mb-3 opacity-40" />
                <p>{isAdminLoggedIn || directoryState === 'siap'
                  ? 'Tidak ada agen yang ditemukan.'
                  : directoryState === 'gagal'
                  ? 'Direktori gagal dimuat. Periksa koneksi internet, lalu buka tab ini lagi.'
                  : 'Memuat direktori...'}</p>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: ADMIN DATABASE (PRIVAT) */}
        {activeTab === 'admin' && (
          <div className="space-y-6">
            {!isAdminLoggedIn ? (
              <div className="max-w-md mx-auto bg-slate-800 border border-slate-700 rounded-3xl p-8 shadow-2xl text-center mt-12">
                <div className="w-16 h-16 bg-amber-400/20 border border-amber-400 text-amber-400 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <Lock className="w-8 h-8" />
                </div>
                <h2 className="text-xl font-bold text-white mb-2">Database Privat Manajemen (100% Terenkripsi)</h2>
                <p className="text-xs text-slate-300 mb-6 leading-relaxed">
                  Area khusus manajemen PT. Alzam Mandiri Wisata. <strong className="text-amber-400">Data lengkap agen hanya bisa dibuka dan diubah dengan akun staf</strong> yang sudah diaktifkan.
                </p>

                <form onSubmit={handleAdminLogin} className="space-y-4">
                  <input
                    type="email"
                    required
                    placeholder="Email staf"
                    aria-label="Email staf"
                    autoComplete="username"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-400"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Kata sandi"
                    aria-label="Kata sandi"
                    autoComplete="current-password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-400"
                  />
                  {adminError && (
                    <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl p-3">{adminError}</p>
                  )}
                  <button
                    type="submit"
                    disabled={isLoggingIn}
                    className="w-full py-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl shadow-lg transition text-sm flex items-center justify-center gap-2"
                  >
                    <KeyRound className="w-4 h-4" />
                    {isLoggingIn ? 'Memeriksa...' : 'Buka Database Privat'}
                  </button>
                </form>
              </div>
            ) : (
              <div className="space-y-6">
                {/* Admin Header Stats */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-lg flex items-center justify-between">
                    <div>
                      <p className="text-xs text-slate-400 font-semibold uppercase">Total Agen Terdaftar</p>
                      <h3 className="text-2xl font-black text-amber-400 mt-1">{agents.length} Orang</h3>
                    </div>
                    <div className="p-3 bg-emerald-500/10 text-emerald-400 rounded-xl">
                      <UserCheck className="w-6 h-6" />
                    </div>
                  </div>

                  <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-lg flex items-center justify-between">
                    <div>
                      <p className="text-xs text-slate-400 font-semibold uppercase">Status Database</p>
                      <h3 className="text-sm font-bold text-emerald-400 mt-1 flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
                        Aktif & Tersimpan Privat
                      </h3>
                    </div>
                    <div className="p-3 bg-teal-500/10 text-teal-400 rounded-xl">
                      <Database className="w-6 h-6" />
                    </div>
                  </div>

                  <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-lg flex items-center justify-between">
                    <div>
                      <p className="text-xs text-slate-400 font-semibold uppercase">Aksi Cepat</p>
                      <div className="flex gap-2 mt-2">
                        <button
                          onClick={exportToCSV}
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1 shadow"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          Export CSV
                        </button>
                        <button
                          onClick={() => supabase.auth.signOut({ scope: 'local' })}
                          className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-xl text-xs font-bold"
                        >
                          Keluar
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {oldLocalAgents.length > 0 && (
                  <div className="bg-amber-400/10 border border-amber-400/40 rounded-2xl p-4 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-3">
                    <span>Ada {oldLocalAgents.length} data agen versi lama yang hanya tersimpan di browser ini dan belum masuk database.</span>
                    <button
                      onClick={uploadOldAgents}
                      disabled={isUploadingOld}
                      className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl font-bold disabled:opacity-50"
                    >
                      {isUploadingOld ? 'Mengunggah...' : `Unggah ${oldLocalAgents.length} data ke database`}
                    </button>
                  </div>
                )}

                {/* Agents Table */}
                <div className="bg-slate-800 border border-slate-700 rounded-3xl shadow-xl overflow-hidden">
                  <div className="p-5 border-b border-slate-700 flex flex-col sm:flex-row justify-between items-center gap-4">
                    <h3 className="font-bold text-white text-base">Tabel Data Rekaman Agen Privat</h3>
                    <div className="relative w-full sm:w-64">
                      <Search className="absolute left-3.5 top-2.5 w-4 h-4 text-slate-400" />
                      <input
                        type="text"
                        placeholder="Cari agen..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-4 py-1.5 text-xs text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-900/80 text-slate-400 border-b border-slate-700">
                          <th className="p-4">Foto & Nama</th>
                          <th className="p-4">Kode Agen</th>
                          <th className="p-4">No. WhatsApp</th>
                          <th className="p-4">Kota / Perwakilan</th>
                          <th className="p-4">Jabatan</th>
                          <th className="p-4">Tanggal</th>
                          <th className="p-4">Status</th>
                          <th className="p-4 text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-700/60">
                        {filteredAgents.map((a) => (
                          <tr key={a.id} className="hover:bg-slate-700/30 transition">
                            <td className="p-4 flex items-center gap-3">
                              <label className="relative shrink-0 cursor-pointer" title="Ganti foto">
                                <img src={a.photoUrl} alt="" className={`w-10 h-10 rounded-xl object-cover border border-amber-400 ${photoBusyId === a.id ? 'opacity-40' : ''}`} />
                                <Camera className="absolute -bottom-1 -right-1 w-4 h-4 p-0.5 rounded-full bg-amber-400 text-slate-900" />
                                <input
                                  type="file"
                                  accept="image/jpeg,image/png"
                                  aria-label={`Ganti foto ${a.fullName}`}
                                  className="sr-only"
                                  disabled={photoBusyId !== null}
                                  onChange={(e) => changePhoto(a, e)}
                                />
                              </label>
                              <div>
                                <div className="font-bold text-white">{a.fullName}</div>
                                <div className="text-[10px] text-slate-400">{a.tagline}</div>
                                {!!a.oldPhotos?.length && (
                                  <button
                                    type="button"
                                    onClick={() => restorePhoto(a)}
                                    disabled={photoBusyId !== null}
                                    className="text-[11px] text-amber-400 underline cursor-pointer disabled:opacity-50"
                                  >
                                    Kembalikan foto sebelumnya
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="p-4 font-mono font-bold text-amber-400">{a.uniqueCode}</td>
                            <td className="p-4 text-slate-300">{a.phone}</td>
                            <td className="p-4 text-slate-300">{a.city} <span className="text-[10px] text-slate-500 block">{a.branch}</span></td>
                            <td className="p-4 text-slate-300">{a.role}</td>
                            <td className="p-4 text-slate-400">{new Date(a.createdAt).toLocaleDateString('id-ID')}</td>
                            <td className="p-4">
                              <select
                                aria-label={`Status ${a.fullName}`}
                                value={a.status}
                                onChange={(e) => changeStatus(a.id, e.target.value as AgentRecord['status'])}
                                className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white"
                              >
                                <option value="menunggu">Menunggu</option>
                                <option value="aktif">Aktif</option>
                                <option value="nonaktif">Nonaktif</option>
                              </select>
                            </td>
                            <td className="p-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openEdit(a)}
                                className="p-2.5 mr-2 bg-amber-500/20 hover:bg-amber-500/40 text-amber-300 rounded-xl transition cursor-pointer shadow-md active:scale-95"
                                title="Edit Data Agen"
                                aria-label={`Edit data ${a.fullName}`}
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openAgentCard(a)}
                                className="p-2.5 mr-2 bg-emerald-500/20 hover:bg-emerald-500/40 text-emerald-300 rounded-xl transition cursor-pointer shadow-md active:scale-95"
                                title="Buka Kartu Agen"
                              >
                                <Download className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  confirmDeleteAgent(a.id);
                                }}
                                className="p-2.5 bg-red-500/20 hover:bg-red-500/40 text-red-300 rounded-xl transition cursor-pointer shadow-md active:scale-95"
                                title="Hapus Data Agen"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: GUIDE & LEGALITAS */}
        {activeTab === 'guide' && (
          <div className="max-w-3xl mx-auto space-y-6">
            <div className="bg-slate-800 border border-slate-700 rounded-3xl p-8 shadow-xl space-y-6">
              <div className="flex items-center gap-3 pb-4 border-b border-slate-700">
                <div className="p-3 bg-amber-400/20 text-amber-400 rounded-2xl">
                  <Shield className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white">Panduan & Legalitas Resmi UmrahBISA</h2>
                  <p className="text-xs text-slate-400">PT. Alzam Mandiri Wisata - Penyelenggara Perjalanan Ibadah Umrah (PPIU)</p>
                </div>
              </div>

              <div className="space-y-4 text-sm text-slate-300 leading-relaxed">
                <div className="bg-emerald-950/60 border border-emerald-700/50 rounded-2xl p-5 space-y-3">
                  <h3 className="font-bold text-amber-400 text-base">📋 Legalitas & Akreditasi Resmi Kemenag RI</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-300">
                    <div className="bg-slate-900/60 p-3 rounded-xl border border-slate-800">
                      <p className="font-bold text-amber-300">PPIU (Penyelenggara Perjalanan Ibadah Umrah)</p>
                      <p className="font-mono mt-1 text-white">No. 29042200007580001</p>
                    </div>
                    <div className="bg-slate-900/60 p-3 rounded-xl border border-slate-800">
                      <p className="font-bold text-amber-300">PIHK (Penyelenggara Ibadah Haji Khusus)</p>
                      <p className="font-mono mt-1 text-white">No. 29042200007580005</p>
                    </div>
                  </div>
                  <div className="bg-amber-400/10 border border-amber-400/30 p-3 rounded-xl text-xs text-amber-200 font-medium">
                    🌟 Berkomitmen memberikan pelayanan terbaik dengan **Akreditasi Predikat "A" sejak tahun 2024**.
                  </div>
                </div>

                <div className="space-y-3">
                  <h3 className="font-bold text-white text-base">✨ Cara Menggunakan Kartu & Profil Agen:</h3>
                  <ol className="list-decimal list-inside space-y-2 text-xs text-slate-300 pl-2">
                    <li>Masuk ke menu <strong>Buat Kartu & Profil</strong>.</li>
                    <li>Isi nama lengkap beserta gelar, nomor WhatsApp aktif, kota asal, serta perwakilan atau agen daerah mana.</li>
                    <li>Upload foto formal terbaik Anda.</li>
                    <li>Pilih jenis template yang diinginkan (ID Card, Twibbon Feed, Foto Profil, atau Banner Story).</li>
                    <li>Klik <strong>Simpan & Buat Kartu Agen</strong>, lalu download hasilnya untuk dibagikan di WhatsApp, Instagram, atau Facebook Anda!</li>
                  </ol>
                </div>

                <div className="space-y-3">
                  <h3 className="font-bold text-white text-base">🔒 Keamanan & Database Privat</h3>
                  <p className="text-xs text-slate-300">
                    Seluruh data agen yang diinput melalui aplikasi ini tersimpan di database perusahaan. Setelah agen mendaftar, nama, foto, nomor ID, nomor WhatsApp, kota, perwakilan, dan jabatannya langsung tampil di Direktori Agen yang bisa dilihat semua orang. Data lainnya dan perubahan data hanya bisa diakses manajemen melalui akun staf.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

      </main>

      {/* Edit Modal */}
      {isAdminLoggedIn && agentToEdit && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={saveEdit}
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-judul"
            className="bg-slate-800 border border-slate-700 rounded-3xl p-6 max-w-md w-full max-h-full overflow-y-auto shadow-2xl space-y-4"
          >
            <h3 id="edit-judul" className="text-lg font-bold text-white">
              Edit Data Agen <span className="font-mono text-amber-400">{agentToEdit.uniqueCode}</span>
            </h3>
            <div>
              <label htmlFor="edit-nama" className="block text-xs font-semibold text-slate-300 mb-1.5">Nama Lengkap *</label>
              <input id="edit-nama" name="nama" defaultValue={agentToEdit.fullName} required minLength={2} maxLength={150} autoFocus className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-amber-400" />
            </div>
            <div>
              <label htmlFor="edit-no_wa" className="block text-xs font-semibold text-slate-300 mb-1.5">No. WhatsApp / HP *</label>
              <input id="edit-no_wa" name="no_wa" defaultValue={agentToEdit.phone} type="tel" required minLength={8} maxLength={25} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-amber-400" />
            </div>
            <div>
              <label htmlFor="edit-kota" className="block text-xs font-semibold text-slate-300 mb-1.5">Kota / Domisili *</label>
              <input id="edit-kota" name="kota" defaultValue={agentToEdit.city} required minLength={2} maxLength={100} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-amber-400" />
            </div>
            <div>
              <label htmlFor="edit-perwakilan" className="block text-xs font-semibold text-slate-300 mb-1.5">Perwakilan/Agen Daerah Mana</label>
              <input id="edit-perwakilan" name="perwakilan" defaultValue={agentToEdit.branch === '-' ? '' : agentToEdit.branch} maxLength={150} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-amber-400" />
            </div>
            <div>
              <label htmlFor="edit-jabatan" className="block text-xs font-semibold text-slate-300 mb-1.5">Jabatan / Posisi *</label>
              <select id="edit-jabatan" name="jabatan" defaultValue={agentToEdit.role} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-amber-400">
                <option value="Agen">Agen</option>
                <option value="Kantor Perwakilan Agen">Kantor Perwakilan Agen</option>
              </select>
            </div>
            {editError && (
              <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl p-3">{editError}</p>
            )}
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setAgentToEdit(null)}
                disabled={isSavingEdit}
                className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                {isSavingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {agentToDelete && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-800 border border-slate-700 rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 bg-red-500/20 text-red-400 rounded-2xl flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-white">Konfirmasi Hapus Data</h3>
            <p className="text-xs text-slate-300">
              Yakin ingin menghapus data agen ini dari database privat perusahaan? Tindakan ini tidak dapat dibatalkan.
            </p>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setAgentToDelete(null)}
                className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={executeDelete}
                className="flex-1 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold transition cursor-pointer shadow-lg shadow-red-900/50"
              >
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="bg-slate-950 border-t border-slate-800 py-6 text-center text-xs text-slate-500">
        <p>© 2026 PT. Alzam Mandiri Wisata (UmrahBISA). All rights reserved. Izin PPIU: 290422000758001</p>
      </footer>
    </div>
  );
}
