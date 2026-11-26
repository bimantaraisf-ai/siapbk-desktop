import {
  RIASEC_CAREER_MAP,
  RIASEC_QUESTIONS,
  VAK_QUESTIONS,
  VAK_RECOMMENDATIONS,
  type ServiceComponent,
  type ServiceDomain,
} from '../data/bkInstruments';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  BehaviorLog,
  CounselingRecord,
  EarlyWarningItem,
  GuestBookEntry,
  HomeVisit,
  LetterContentPayload,
  OfficialLetterType,
  RplDocument,
  RplEvaluation,
  RplSteps,
  SchoolSettings,
  SociometryChoice,
  SociometrySession,
  Student,
} from '../types/models';

export interface AkpdDomainScores {
  pribadi: number;
  sosial: number;
  belajar: number;
  karier: number;
}

export interface AkpdTopicRank {
  questionId: string;
  itemNumber: number;
  domain: ServiceDomain;
  statement: string;
  skkpdAspect: string;
  topic: string;
  recommendedComponent: ServiceComponent;
  isCritical: boolean;
  count: number;
  percentage: number;
}

export interface AkpdClassAnalysis {
  respondentCount: number;
  domainStats: { domain: ServiceDomain; totalChecked: number; maxPossible: number; percentage: number }[];
  rankedTopics: AkpdTopicRank[];
}

export type SociometryCategory = 'Star' | 'Average' | 'Neglected' | 'Isolated' | 'Rejected';

export interface SociometryNodeResult {
  student: Student;
  chosenCount: number;
  rejectedCount: number;
  outgoingCount: number;
  netScore: number;
  category: SociometryCategory;
  chosenByNames: string[];
  x: number;
  y: number;
}

export interface SociometryAnalysis {
  nodes: SociometryNodeResult[];
  edges: { fromId: number; toId: number; kind: 'positive' | 'negative' }[];
  summary: Record<SociometryCategory, number>;
}

export interface DcmQuestionItem {
  id: string;
  domain: string;
  statement: string;
}

export interface ProtaPromesEntry {
  id: string;
  component: ServiceComponent;
  domain: ServiceDomain;
  topic: string;
  skkpdAspect: string;
  semester: 'Ganjil' | 'Genap';
  month: string;
  targetGroup: string;
  priorityPercentage: number;
  isCritical: boolean;
}

export const DCM_ITEMS: DcmQuestionItem[] = [
  { id: 'DCM-KES-1', domain: '1. Kesehatan', statement: 'Sering pusing, lelah, atau kurang tidur sehingga sulit berkonsentrasi di kelas' },
  { id: 'DCM-KES-2', domain: '1. Kesehatan', statement: 'Memiliki keluhan kesehatan fisik yang mengganggu aktivitas belajar harian' },
  { id: 'DCM-KES-3', domain: '1. Kesehatan', statement: 'Pola makan dan istirahat tidak teratur' },
  { id: 'DCM-EKO-1', domain: '2. Ekonomi Keluarga', statement: 'Kesulitan memenuhi perlengkapan belajar atau kebutuhan sekolah karena biaya' },
  { id: 'DCM-EKO-2', domain: '2. Ekonomi Keluarga', statement: 'Merasa terbebani membantu ekonomi keluarga setelah jam sekolah' },
  { id: 'DCM-EKO-3', domain: '2. Ekonomi Keluarga', statement: 'Khawatir tidak dapat melanjutkan sekolah/kuliah karena keterbatasan biaya' },
  { id: 'DCM-KEL-1', domain: '3. Kehidupan Keluarga', statement: 'Sering terjadi perselisihan atau kurang komunikasi hangat di rumah' },
  { id: 'DCM-KEL-2', domain: '3. Kehidupan Keluarga', statement: 'Merasa orang tua terlalu menuntut atau membandingkan dengan orang lain' },
  { id: 'DCM-KEL-3', domain: '3. Kehidupan Keluarga', statement: 'Suasana rumah kurang tenang untuk belajar dengan nyaman' },
  { id: 'DCM-AGM-1', domain: '4. Agama & Moral', statement: 'Sering lalai menjalankan ibadah dan merasa bersalah setelahnya' },
  { id: 'DCM-AGM-2', domain: '4. Agama & Moral', statement: 'Kesulitan menjaga ucapan atau perilaku jujur dalam pergaulan sehari-hari' },
  { id: 'DCM-AGM-3', domain: '4. Agama & Moral', statement: 'Mudah terbawa arus konten negatif di media sosial' },
  { id: 'DCM-SOS-1', domain: '5. Hubungan Pribadi & Sosial', statement: 'Merasa minder, pemalu, atau canggung memulai percakapan dengan teman baru' },
  { id: 'DCM-SOS-2', domain: '5. Hubungan Pribadi & Sosial', statement: 'Sering mengalami konflik atau salah paham dengan teman sekelas' },
  { id: 'DCM-SOS-3', domain: '5. Hubungan Pribadi & Sosial', statement: 'Merasa tidak dianggap atau dikucilkan dalam kelompok pertemanan' },
  { id: 'DCM-MUD-1', domain: '6. Hubungan Muda-Mudi', statement: 'Sedang mengalami masalah ketertarikan/pacaran yang mengganggu fokus belajar' },
  { id: 'DCM-MUD-2', domain: '6. Hubungan Muda-Mudi', statement: 'Bingung menetapkan batasan pergaulan yang sehat dan saling menghormati' },
  { id: 'DCM-MUD-3', domain: '6. Hubungan Muda-Mudi', statement: 'Merasa cemas atau sedih berkepanjangan akibat hubungan interpersonal' },
  { id: 'DCM-BLJ-1', domain: '7. Kebiasaan Belajar', statement: 'Belum punya jadwal belajar rutin di rumah dan baru belajar saat ada ulangan' },
  { id: 'DCM-BLJ-2', domain: '7. Kebiasaan Belajar', statement: 'Sulit memahami catatan pelajaran sendiri atau cepat lupa materi yang dibaca' },
  { id: 'DCM-BLJ-3', domain: '7. Kebiasaan Belajar', statement: 'Sering menunda tugas rumah dan menyalin pekerjaan teman' },
  { id: 'DCM-SKL-1', domain: '8. Penyesuaian Sekolah', statement: 'Kesulitan mengikuti pelajaran tertentu atau merasa canggung dengan guru mapel' },
  { id: 'DCM-SKL-2', domain: '8. Penyesuaian Sekolah', statement: 'Merasa tata tertib sekolah terlalu menekan atau sering terlambat hadir' },
  { id: 'DCM-SKL-3', domain: '8. Penyesuaian Sekolah', statement: 'Kurang nyaman dengan suasana kelas sehingga malas berangkat sekolah' },
  { id: 'DCM-KAR-1', domain: '9. Masa Depan & Karier', statement: 'Belum mengetahui potensi bakat dan minat untuk pilihan studi/karier' },
  { id: 'DCM-KAR-2', domain: '9. Masa Depan & Karier', statement: 'Ragu memilih jurusan kuliah, pekerjaan, atau jalur pelatihan setelah lulus' },
  { id: 'DCM-KAR-3', domain: '9. Masa Depan & Karier', statement: 'Kurang informasi tentang peluang beasiswa, SNBP/SNBT, atau dunia kerja' },
  { id: 'DCM-WKT-1', domain: '10. Waktu Luang & Hobi', statement: 'Waktu luang habis untuk bermain gawai/game tanpa aktivitas produktif' },
  { id: 'DCM-WKT-2', domain: '10. Waktu Luang & Hobi', statement: 'Belum mengikuti ekstrakurikuler atau kegiatan pengembangan bakat yang cocok' },
  { id: 'DCM-WKT-3', domain: '10. Waktu Luang & Hobi', statement: 'Sulit membagi waktu antara hobi, organisasi, istirahat, dan tugas sekolah' },
];

export function normalizePhoneToId(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('62')) return digits;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function fillWhatsAppTemplate(
  template: string,
  vars: {
    nama_ortu: string;
    nama_siswa: string;
    kelas: string;
    nama_sekolah: string;
    hari_tanggal?: string;
    jam?: string;
  },
): string {
  return template
    .replace(/\{nama_ortu\}/g, vars.nama_ortu || 'Bapak/Ibu Orang Tua/Wali')
    .replace(/\{nama_siswa\}/g, vars.nama_siswa)
    .replace(/\{kelas\}/g, vars.kelas)
    .replace(/\{nama_sekolah\}/g, vars.nama_sekolah || 'Sekolah')
    .replace(/\{hari_tanggal\}/g, vars.hari_tanggal || 'Senin mendatang')
    .replace(/\{jam\}/g, vars.jam || '09.00');
}

export function buildWhatsAppUrl(rawPhone: string, message: string): string {
  const phone = normalizePhoneToId(rawPhone);
  const text = encodeURIComponent(message);
  return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function computeAkpdScores(answerIds: string[], questions: AkpdQuestionRow[]): AkpdDomainScores {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const scores: AkpdDomainScores = { pribadi: 0, sosial: 0, belajar: 0, karier: 0 };
  for (const id of new Set(answerIds)) {
    const q = byId.get(id);
    if (!q) continue;
    if (q.domain === 'Pribadi') scores.pribadi += 1;
    else if (q.domain === 'Sosial') scores.sosial += 1;
    else if (q.domain === 'Belajar') scores.belajar += 1;
    else if (q.domain === 'Karier') scores.karier += 1;
  }
  return scores;
}

export function analyzeAkpdClass(
  questions: AkpdQuestionRow[],
  responses: AkpdResponse[],
): AkpdClassAnalysis {
  const respondentCount = responses.length;
  const counts = new Map<string, number>();
  for (const resp of responses) {
    let ids: string[] = [];
    try {
      ids = JSON.parse(resp.answers_json) as string[];
    } catch {
      ids = [];
    }
    for (const qId of new Set(ids)) {
      counts.set(qId, (counts.get(qId) ?? 0) + 1);
    }
  }

  const domains: ServiceDomain[] = ['Pribadi', 'Sosial', 'Belajar', 'Karier'];
  const domainStats = domains.map((domain) => {
    const domainQs = questions.filter((q) => q.domain === domain);
    const totalChecked = domainQs.reduce((sum, q) => sum + (counts.get(q.id) ?? 0), 0);
    const maxPossible = domainQs.length * respondentCount;
    const percentage = maxPossible > 0 ? Math.round((totalChecked / maxPossible) * 1000) / 10 : 0;
    return { domain, totalChecked, maxPossible, percentage };
  });

  const rankedTopics: AkpdTopicRank[] = questions
    .map((q) => {
      const count = counts.get(q.id) ?? 0;
      const percentage = respondentCount > 0 ? Math.round((count / respondentCount) * 1000) / 10 : 0;
      return {
        questionId: q.id,
        itemNumber: q.item_number,
        domain: q.domain,
        statement: q.statement,
        skkpdAspect: q.skkpd_aspect,
        topic: q.default_rpl_topic,
        recommendedComponent: q.recommended_component,
        isCritical: q.is_critical === 1,
        count,
        percentage,
      };
    })
    .sort((a, b) => b.count - a.count || Number(b.isCritical) - Number(a.isCritical) || a.itemNumber - b.itemNumber);

  return { respondentCount, domainStats, rankedTopics };
}

export function analyzeSociometry(
  classStudents: Student[],
  choices: SociometryChoice[],
): SociometryAnalysis {
  const studentMap = new Map(classStudents.map((s) => [s.id, s]));
  const chosenCount = new Map<number, number>();
  const rejectedCount = new Map<number, number>();
  const outgoingCount = new Map<number, number>();
  const chosenBy = new Map<number, string[]>();
  const edges: { fromId: number; toId: number; kind: 'positive' | 'negative' }[] = [];

  for (const row of choices) {
    if (!studentMap.has(row.studentId)) continue;
    const uniquePos = Array.from(new Set(row.chosenIds)).filter((id) => id !== row.studentId && studentMap.has(id));
    const uniqueNeg = Array.from(new Set(row.rejectedIds ?? [])).filter((id) => id !== row.studentId && studentMap.has(id));
    outgoingCount.set(row.studentId, uniquePos.length);

    const chooserName = studentMap.get(row.studentId)?.full_name ?? '';
    for (const targetId of uniquePos) {
      chosenCount.set(targetId, (chosenCount.get(targetId) ?? 0) + 1);
      chosenBy.set(targetId, [...(chosenBy.get(targetId) ?? []), chooserName]);
      edges.push({ fromId: row.studentId, toId: targetId, kind: 'positive' });
    }
    for (const targetId of uniqueNeg) {
      rejectedCount.set(targetId, (rejectedCount.get(targetId) ?? 0) + 1);
      edges.push({ fromId: row.studentId, toId: targetId, kind: 'negative' });
    }
  }

  const starThreshold = Math.max(3, Math.ceil(classStudents.length * 0.25));
  const summary: Record<SociometryCategory, number> = {
    Star: 0,
    Average: 0,
    Neglected: 0,
    Isolated: 0,
    Rejected: 0,
  };

  const classified = classStudents.map((student) => {
    const pos = chosenCount.get(student.id) ?? 0;
    const neg = rejectedCount.get(student.id) ?? 0;
    const out = outgoingCount.get(student.id) ?? 0;

    let category: SociometryCategory = 'Average';
    if ((neg >= 2 && neg > pos) || (neg >= 1 && pos === 0)) {
      category = 'Rejected';
    } else if (pos === 0 && neg === 0) {
      category = 'Isolated';
    } else if (pos >= starThreshold && neg <= 1) {
      category = 'Star';
    } else if (pos === 1 && neg === 0 && classStudents.length >= 4) {
      category = 'Neglected';
    }

    summary[category] += 1;
    return {
      student,
      chosenCount: pos,
      rejectedCount: neg,
      outgoingCount: out,
      netScore: pos - neg,
      category,
      chosenByNames: chosenBy.get(student.id) ?? [],
    };
  });

  // Susun koordinat SVG konsentris: Star di tengah, Average di cincin tengah, lainnya di cincin luar.
  const center = { x: 300, y: 230 };
  const rings: Record<SociometryCategory, typeof classified> = {
    Star: classified.filter((c) => c.category === 'Star'),
    Average: classified.filter((c) => c.category === 'Average'),
    Neglected: classified.filter((c) => c.category === 'Neglected'),
    Isolated: classified.filter((c) => c.category === 'Isolated'),
    Rejected: classified.filter((c) => c.category === 'Rejected'),
  };

  const outer = [...rings.Neglected, ...rings.Isolated, ...rings.Rejected];
  const positioned = new Map<number, { x: number; y: number }>();

  const placeRing = (items: typeof classified, rx: number, ry: number, angleOffset = 0) => {
    if (items.length === 0) return;
    if (items.length === 1 && rx < 90) {
      positioned.set(items[0].student.id, { x: center.x, y: center.y });
      return;
    }
    items.forEach((item, idx) => {
      const angle = angleOffset + (2 * Math.PI * idx) / items.length;
      positioned.set(item.student.id, {
        x: Math.round(center.x + rx * Math.cos(angle)),
        y: Math.round(center.y + ry * Math.sin(angle)),
      });
    });
  };

  placeRing(rings.Star, 58, 48, -Math.PI / 2);
  placeRing(rings.Average, 145, 118, -Math.PI / 2 + 0.3);
  placeRing(outer, 235, 178, -Math.PI / 2 + 0.15);

  const nodes: SociometryNodeResult[] = classified.map((item) => {
    const coords = positioned.get(item.student.id) ?? center;
    return { ...item, x: coords.x, y: coords.y };
  });

  return { nodes, edges, summary };
}

export function scoreVakAssessment(answers: Record<string, number>) {
  const scores: Record<'Visual' | 'Auditori' | 'Kinestetik', number> = {
    Visual: 0,
    Auditori: 0,
    Kinestetik: 0,
  };
  for (const q of VAK_QUESTIONS) {
    scores[q.style] += answers[q.id] ?? 0;
  }
  const sorted = (Object.entries(scores) as ['Visual' | 'Auditori' | 'Kinestetik', number][]).sort(
    (a, b) => b[1] - a[1],
  );
  const topScore = sorted[0][1];
  const dominants = sorted.filter(([, s]) => s === topScore).map(([style]) => style);
  const summary =
    topScore === 0
      ? 'Belum ada preferensi menonjol'
      : dominants.length > 1
        ? `Kombinasi ${dominants.join(' & ')}`
        : `Dominan ${dominants[0]}`;

  return {
    scores,
    dominants,
    summary,
    recommendation: dominants.map((d) => `${d}: ${VAK_RECOMMENDATIONS[d]}`).join(' '),
  };
}

export function scoreRiasecAssessment(answers: Record<string, number>) {
  const scores: Record<'R' | 'I' | 'A' | 'S' | 'E' | 'C', number> = {
    R: 0,
    I: 0,
    A: 0,
    S: 0,
    E: 0,
    C: 0,
  };
  for (const q of RIASEC_QUESTIONS) {
    scores[q.code] += answers[q.id] ?? 0;
  }
  const ranked = (Object.entries(scores) as ['R' | 'I' | 'A' | 'S' | 'E' | 'C', number][])
    .sort((a, b) => b[1] - a[1])
    .map(([code, score]) => ({
      code,
      score,
      ...RIASEC_CAREER_MAP[code],
    }));

  const hollandCode = ranked
    .slice(0, 3)
    .map((r) => r.code)
    .join('');

  return {
    scores,
    ranked,
    hollandCode,
    summary: `Kode Holland ${hollandCode} (${ranked[0].title})`,
  };
}

export function scoreDcmAssessment(checkedIds: string[]) {
  const checkedSet = new Set(checkedIds);
  const domainGroups = new Map<string, { total: number; checked: number }>();
  for (const item of DCM_ITEMS) {
    const prev = domainGroups.get(item.domain) ?? { total: 0, checked: 0 };
    prev.total += 1;
    if (checkedSet.has(item.id)) prev.checked += 1;
    domainGroups.set(item.domain, prev);
  }
  const breakdown = Array.from(domainGroups.entries())
    .map(([domain, stat]) => ({
      domain,
      checked: stat.checked,
      total: stat.total,
      percentage: Math.round((stat.checked / stat.total) * 100),
    }))
    .sort((a, b) => b.percentage - a.percentage || b.checked - a.checked);

  const top = breakdown.filter((b) => b.checked > 0).slice(0, 2);
  const summary =
    top.length === 0
      ? `0/${DCM_ITEMS.length} butir masalah (Kondisi stabil)`
      : `${checkedSet.size}/${DCM_ITEMS.length} butir — Fokus: ${top.map((t) => t.domain).join(', ')}`;

  return {
    totalChecked: checkedSet.size,
    totalItems: DCM_ITEMS.length,
    breakdown,
    summary,
  };
}

export function computeEarlyWarnings(input: {
  students: Student[];
  akpdResponses: AkpdResponse[];
  akpdQuestions: AkpdQuestionRow[];
  sociometrySessions: SociometrySession[];
  behaviorLogs?: { student_id: number; category: string; description: string; points: number }[];
}): EarlyWarningItem[] {
  const criticalMap = new Map(
    input.akpdQuestions.filter((q) => q.is_critical === 1).map((q) => [q.id, q]),
  );

  // Ambil respons AKPD terbaru per siswa
  const latestAkpdByStudent = new Map<number, AkpdResponse>();
  for (const r of input.akpdResponses) {
    const prev = latestAkpdByStudent.get(r.student_id);
    if (!prev || r.submitted_at >= prev.submitted_at) {
      latestAkpdByStudent.set(r.student_id, r);
    }
  }

  // Ambil sesi sosiometri terbaru per kelas
  const latestSocByClass = new Map<string, SociometrySession>();
  for (const s of input.sociometrySessions) {
    const prev = latestSocByClass.get(s.class_name);
    if (!prev || s.created_at >= prev.created_at) {
      latestSocByClass.set(s.class_name, s);
    }
  }

  const socStatusByStudent = new Map<number, SociometryCategory>();
  for (const [className, session] of latestSocByClass.entries()) {
    const classStudents = input.students.filter((st) => st.class_name === className && st.status === 'Aktif');
    if (classStudents.length === 0) continue;
    let parsed: SociometryChoice[] = [];
    try {
      parsed = JSON.parse(session.choices_json) as SociometryChoice[];
    } catch {
      parsed = [];
    }
    if (parsed.length === 0) continue;
    const analysis = analyzeSociometry(classStudents, parsed);
    for (const node of analysis.nodes) {
      socStatusByStudent.set(node.student.id, node.category);
    }
  }

  const behaviorStats = new Map<number, { points: number; alpaCount: number }>();
  for (const log of input.behaviorLogs ?? []) {
    if (log.category !== 'Pelanggaran') continue;
    const prev = behaviorStats.get(log.student_id) ?? { points: 0, alpaCount: 0 };
    // Poin pelanggaran dapat disimpan sebagai angka negatif maupun besaran positif.
    prev.points += Math.abs(log.points);
    if (/\balpa\b|tanpa keterangan|bolos/i.test(log.description)) prev.alpaCount += 1;
    behaviorStats.set(log.student_id, prev);
  }

  const warnings: EarlyWarningItem[] = [];
  for (const student of input.students) {
    if (student.status !== 'Aktif') continue;
    const reasons: string[] = [];
    let severity: 'high' | 'medium' = 'medium';

    if (student.risk_flag === 1) {
      reasons.push('Ditandai prioritas pendampingan oleh Guru BK');
    }

    const akpd = latestAkpdByStudent.get(student.id);
    if (akpd) {
      let ids: string[] = [];
      try {
        ids = JSON.parse(akpd.answers_json) as string[];
      } catch {
        ids = [];
      }
      const critHits = ids.map((id) => criticalMap.get(id)).filter((q): q is AkpdQuestionRow => Boolean(q));
      if (critHits.length > 0) {
        severity = 'high';
        reasons.push(`Butir krisis AKPD (${critHits.map((c) => c.id).join(', ')})`);
      }
    }

    const socCat = socStatusByStudent.get(student.id);
    if (socCat === 'Rejected' || socCat === 'Isolated') {
      severity = 'high';
      reasons.push(`Sosiometri kelas: ${socCat === 'Rejected' ? 'Ditolak (Rejected)' : 'Terisolir (Isolated)'}`);
    }

    const beh = behaviorStats.get(student.id);
    if (beh) {
      if (beh.alpaCount >= 3) {
        severity = 'high';
        reasons.push(`Ketidakhadiran tanpa keterangan (${beh.alpaCount} kali)`);
      }
      if (beh.points >= 50) {
        severity = 'high';
        reasons.push(`Akumulasi poin pelanggaran (${beh.points} poin)`);
      }
    }

    if (reasons.length > 0) {
      warnings.push({ student, reasons, severity });
    }
  }

  return warnings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    return b.reasons.length - a.reasons.length || a.student.full_name.localeCompare(b.student.full_name);
  });
}

const GANJIL_MONTHS = ['Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const GENAP_MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni'];

export function generateProtaPromes(rankedTopics: AkpdTopicRank[], targetClass: string): ProtaPromesEntry[] {
  const active = rankedTopics.filter((t) => t.count > 0);
  const source = active.length > 0 ? active.slice(0, 12) : rankedTopics.slice(0, 8);

  const entries: ProtaPromesEntry[] = source.map((item, idx) => {
    const semester: 'Ganjil' | 'Genap' = idx % 2 === 0 ? 'Ganjil' : 'Genap';
    const months = semester === 'Ganjil' ? GANJIL_MONTHS : GENAP_MONTHS;
    const month = months[Math.floor(idx / 2) % months.length];
    return {
      id: `PROTA-${item.questionId}`,
      component: item.recommendedComponent,
      domain: item.domain,
      topic: item.topic,
      skkpdAspect: item.skkpdAspect,
      semester,
      month,
      targetGroup: item.recommendedComponent === 'Layanan Responsif' ? `Siswa Prioritas (${targetClass})` : targetClass,
      priorityPercentage: item.percentage,
      isCritical: item.isCritical,
    };
  });

  // Pastikan komponen Dukungan Sistem selalu terwakili pada siklus administrasi & kolaborasi wali kelas.
  if (!entries.some((e) => e.component === 'Dukungan Sistem')) {
    entries.push({
      id: 'PROTA-DUKUNGAN-1',
      component: 'Dukungan Sistem',
      domain: 'Belajar',
      topic: 'Kolaborasi Guru BK, Wali Kelas, dan Orang Tua dalam Evaluasi Perkembangan Siswa',
      skkpdAspect: '7. Pengembangan Diri',
      semester: 'Genap',
      month: 'Juni',
      targetGroup: `Wali Kelas & Ortu (${targetClass})`,
      priorityPercentage: 0,
      isCritical: false,
    });
  }

  return entries;
}

export function generateRplDraft(params: {
  topic: string;
  domain: ServiceDomain;
  component: ServiceComponent;
  skkpdGoal: string;
  targetClass: string;
  academicYear: string;
  semester: 'Ganjil' | 'Genap';
}): {
  purpose: string;
  method: string;
  media: string;
  steps: RplSteps;
  lkpdText: string;
  evaluation: RplEvaluation;
} {
  const isResponsif = params.component === 'Layanan Responsif';
  const method = isResponsif
    ? 'Konseling / Diskusi Reflektif Kelompok Kecil, Role-Play, dan Kontrak Perilaku'
    : 'Bimbingan Klasikal Interaktif (Curah Pendapat, Diskusi Kelompok, Studi Kasus)';
  const media = 'Salindia (Slide) Interaktif, Lembar Kerja Peserta Didik (LKPD), Kartu Kasus, Alat Tulis';
  const purpose = `Peserta didik kelas ${params.targetClass} mampu memahami, merefleksikan, dan menerapkan strategi praktis terkait "${params.topic}" selaras dengan capaian ${params.skkpdGoal}.`;

  const steps: RplSteps = {
    durasi: '1 × 45 Menit',
    apersepsi:
      '1. Guru BK membuka layanan dengan salam, doa, dan membangun suasana hangat.\n' +
      '2. Apersepsi: Mengaitkan topik "' +
      params.topic +
      '" dengan situasi nyata yang sering dialami peserta didik di kelas.\n' +
      '3. Menyampaikan tujuan layanan dan kontrak kesepakatan bersama.',
    inti:
      '1. Guru BK menayangkan pemantik kasus terkait topik dan mengajak siswa mengidentifikasi penyebab serta dampaknya.\n' +
      '2. Peserta didik dibagi ke dalam kelompok kecil untuk mendiskusikan studi kasus pada LKPD.\n' +
      '3. Setiap kelompok mempresentasikan solusi konkret dan langkah pencegahan yang dapat diterapkan mulai minggu ini.\n' +
      '4. Guru BK memberikan penguatan konsep, klarifikasi nilai, dan strategi tindak lanjut.',
    penutup:
      '1. Peserta didik bersama Guru BK menyimpulkan poin kunci pembelajaran layanan.\n' +
      '2. Siswa menuliskan satu komitmen aksi pribadi pada lembar refleksi.\n' +
      '3. Guru BK menginformasikan layanan konseling lanjutan bagi siswa yang membutuhkan pendampingan khusus, lalu menutup dengan doa.',
  };

  const lkpdText =
    `LEMBAR KERJA PESERTA DIDIK (LKPD)\n` +
    `Topik Layanan: ${params.topic}\n` +
    `Bidang / Kelas: ${params.domain} / ${params.targetClass}\n\n` +
    `Petunjuk: Diskusikan bersama kelompok atau isi secara mandiri berdasarkan pengalamanmu.\n` +
    `1. Apa tantangan utama yang paling sering kamu temui terkait "${params.topic}"?\n` +
    `2. Apa dampak positif jika tantangan tersebut berhasil kamu kelola dengan baik?\n` +
    `3. Tuliskan 2 langkah nyata yang akan kamu lakukan dalam 7 hari ke depan:\n` +
    `   a. ......................................................................................\n` +
    `   b. ......................................................................................`;

  const evaluation: RplEvaluation = {
    proses:
      'Observasi keaktifan peserta didik selama diskusi, kesesuaian pelaksanaan dengan langkah RPL, serta antusiasme dalam menjawab pertanyaan pemantik (Skala 1–4).',
    hasil:
      'Pemahaman baru yang diperoleh peserta didik (Understanding), perasaan positif setelah mengikuti layanan (Comfortable), dan rencana tindakan nyata yang ditulis pada LKPD (Action).',
  };

  return { purpose, method, media, steps, lkpdText, evaluation };
}

// ==================== MODUL 6: TATA PERSURATAN RESMI ====================

export const LETTER_TYPE_OPTIONS: Array<{
  type: OfficialLetterType;
  label: string;
  code: string;
  description: string;
}> = [
  {
    type: 'PANGGILAN_ORTU',
    label: 'Surat Panggilan Orang Tua / Wali Siswa',
    code: 'BK-PGL',
    description: 'Undangan resmi konsultasi perkembangan belajar, kehadiran, atau perilaku siswa.',
  },
  {
    type: 'INFORMED_CONSENT',
    label: 'Lembar Persetujuan Konseling (Informed Consent)',
    code: 'BK-IC',
    description: 'Persetujuan tertulis konseli/orang tua sebelum layanan konseling intensif.',
  },
  {
    type: 'HOME_VISIT',
    label: 'Surat Tugas & Berita Acara Kunjungan Rumah',
    code: 'BK-HV',
    description: 'Penugasan Guru BK serta catatan pelaksanaan kunjungan rumah (Home Visit).',
  },
  {
    type: 'KONFERENSI_KASUS',
    label: 'Surat Undangan Konferensi Kasus',
    code: 'BK-KK',
    description: 'Undangan rapat tertutup Wali Kelas, Waka Kesiswaan, dan Guru Mapel terkait kasus siswa.',
  },
  {
    type: 'ALIH_TANGAN',
    label: 'Surat Pengantar Alih Tangan Kasus (Referral)',
    code: 'BK-RFL',
    description: 'Rujukan resmi ke Psikolog Klinis, Puskesmas, atau Instansi Perlindungan Anak.',
  },
  {
    type: 'REKOMENDASI',
    label: 'Surat Keterangan / Rekomendasi Siswa',
    code: 'BK-REK',
    description: 'Surat rekomendasi resmi untuk keperluan Beasiswa, SNBP, atau Seleksi Kerja.',
  },
];

const ROMAN_MONTHS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

export function formatOfficialLetterNumber(
  counter: number,
  letterType: OfficialLetterType,
  issueDate: string,
): string {
  const num = String(Math.max(1, counter)).padStart(3, '0');
  const code = LETTER_TYPE_OPTIONS.find((t) => t.type === letterType)?.code ?? 'BK';
  const parsed = new Date(`${issueDate}T00:00:00`);
  const monthIdx = Number.isNaN(parsed.getTime()) ? new Date().getMonth() : parsed.getMonth();
  const year = Number.isNaN(parsed.getTime()) ? new Date().getFullYear() : parsed.getFullYear();
  return `421.4/${num}/${code}/${ROMAN_MONTHS[monthIdx]}/${year}`;
}

export function formatDateId(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function generateLetterDefaults(params: {
  type: OfficialLetterType;
  student: Student | null;
  settings: SchoolSettings;
  issueDate: string;
}): LetterContentPayload {
  const sName = params.student?.full_name || '....................................';
  const sClass = params.student?.class_name || '............';
  const sNisn = params.student?.nisn || '-';
  const sParent = params.student?.parent_name || 'Bapak/Ibu Orang Tua/Wali Siswa';
  const sAddr = params.student?.address || 'Alamat belum tercatat';
  const counselor = params.settings.counselor_name || 'Guru BK / Konselor';

  switch (params.type) {
    case 'PANGGILAN_ORTU':
      return {
        title: 'SURAT PANGGILAN ORANG TUA / WALI SISWA',
        subject: 'Undangan Konsultasi Perkembangan Peserta Didik',
        recipientLine: `Kepada Yth.\n${sParent} (Orang Tua/Wali dari ${sName})\ndi Tempat`,
        opening:
          `Dengan hormat, dalam rangka menjalin sinergi pendampingan perkembangan belajar, sosial, dan kedisiplinan peserta didik di ${params.settings.school_name}, kami mengharapkan kehadiran Bapak/Ibu pada:`,
        details: [
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass}) — NISN ${sNisn}` },
          { label: 'Hari / Tanggal', value: formatDateId(params.issueDate) },
          { label: 'Waktu', value: '09.00 WIB s.d. Selesai' },
          { label: 'Tempat', value: `Ruang Bimbingan dan Konseling ${params.settings.school_name}` },
          { label: 'Agenda / Keperluan', value: 'Konsultasi bersama Guru BK & Wali Kelas' },
        ],
        bodyParagraphs: [
          'Mengingat pentingnya komunikasi dan kerja sama antara pihak sekolah dan keluarga demi kebaikan ananda, kehadiran Bapak/Ibu tepat pada waktunya sangat kami harapkan.',
        ],
        closing: 'Demikian surat panggilan ini kami sampaikan. Atas perhatian dan kerja sama Bapak/Ibu, kami ucapkan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'INFORMED_CONSENT':
      return {
        title: 'LEMBAR PERSETUJUAN KONSELING (INFORMED CONSENT)',
        subject: 'Persetujuan Mengikuti Layanan Konseling',
        recipientLine: `Yang bertanda tangan di bawah ini menyatakan persetujuan mengikuti layanan Bimbingan dan Konseling di ${params.settings.school_name}.`,
        opening:
          'Berdasarkan asas kerahasiaan, kesukarelaan, dan Kode Etik Profesi Bimbingan dan Konseling Indonesia, layanan konseling dilaksanakan dengan rincian sebagai berikut:',
        details: [
          { label: 'Nama Konseli / Siswa', value: `${sName} (Kelas ${sClass})` },
          { label: 'NISN', value: sNisn },
          { label: 'Orang Tua / Wali', value: sParent },
          { label: 'Konselor Pendamping', value: counselor },
          { label: 'Tanggal Persetujuan', value: formatDateId(params.issueDate) },
        ],
        bodyParagraphs: [
          '1. Konseli bersedia mengikuti proses layanan konseling secara aktif, jujur, dan terbuka demi penyelesaian masalah atau pengembangan diri.',
          '2. Guru BK/Konselor menjamin kerahasiaan seluruh informasi konseli dan tidak akan membukanya kepada pihak lain tanpa izin tertulis, kecuali terdapat ancaman keselamatan jiwa atau ketentuan hukum yang berlaku.',
          '3. Persetujuan ini berlaku selama rangkaian sesi pendampingan berlangsung dan dapat ditinjau kembali sewaktu-waktu bersama konseli/wali.',
        ],
        closing: 'Demikian lembar persetujuan ini dibuat dengan sadar dan tanpa paksaan dari pihak mana pun.',
        includeRecipientSignature: true,
        recipientSignatureLabel: 'Konseli / Orang Tua Wali',
      };
    case 'HOME_VISIT':
      return {
        title: 'SURAT TUGAS & BERITA ACARA KUNJUNGAN RUMAH (HOME VISIT)',
        subject: 'Pelaksanaan Kunjungan Rumah Peserta Didik',
        recipientLine: `Kepala ${params.settings.school_name} menugaskan tim Bimbingan dan Konseling untuk melaksanakan kunjungan rumah (Home Visit) kepada:`,
        opening:
          'Kunjungan rumah ini bertujuan mempererat silaturahmi sekolah dengan keluarga serta mengumpulkan data pendukung demi pemecahan masalah peserta didik:',
        details: [
          { label: 'Nama Petugas / Guru BK', value: counselor },
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass})` },
          { label: 'Orang Tua / Wali', value: sParent },
          { label: 'Alamat Kunjungan', value: sAddr },
          { label: 'Tanggal Pelaksanaan', value: formatDateId(params.issueDate) },
          { label: 'Ringkasan Temuan & Kesepakatan', value: '(Diisi/dilampirkan pada berita acara kunjungan)' },
        ],
        bodyParagraphs: [
          'Tim pelaksana wajib menjaga etika, empati, serta asas kerahasiaan keluarga selama dan sesudah pelaksanaan kunjungan rumah.',
        ],
        closing: 'Demikian surat tugas dan berita acara ini dibuat untuk dipergunakan sebagaimana mestinya.',
        includePrincipalSignature: true,
        includeRecipientSignature: true,
        recipientSignatureLabel: 'Orang Tua / Wali yang Ditemui',
      };
    case 'KONFERENSI_KASUS':
      return {
        title: 'SURAT UNDANGAN KONFERENSI KASUS (RAHASIA)',
        subject: 'Undangan Rapat Terbatas Konferensi Kasus Peserta Didik',
        recipientLine: `Kepada Yth.\nWali Kelas ${sClass}, Waka Kesiswaan, dan Guru Mata Pelajaran Terkait\ndi ${params.settings.school_name}`,
        opening:
          'Dengan hormat, dalam rangka mencari solusi terpadu dan menyeluruh terhadap permasalahan peserta didik, kami mengundang Bapak/Ibu pada forum Konferensi Kasus tertutup:',
        details: [
          { label: 'Subjek Pembahasan', value: `${sName} (Kelas ${sClass})` },
          { label: 'Hari / Tanggal', value: formatDateId(params.issueDate) },
          { label: 'Waktu & Tempat', value: `10.00 WIB • Ruang BK ${params.settings.school_name}` },
          { label: 'Pemimpin Forum', value: counselor },
        ],
        bodyParagraphs: [
          'Seluruh peserta konferensi kasus diharapkan membawa catatan pengamatan akademik maupun perilaku siswa, serta wajib memegang teguh asas kerahasiaan data konseli sesuai Kode Etik BK.',
        ],
        closing: 'Atas kehadiran dan kolaborasi Bapak/Ibu demi kemaslahatan peserta didik, kami ucapkan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'ALIH_TANGAN':
      return {
        title: 'SURAT PENGANTAR ALIH TANGAN KASUS (REFERRAL)',
        subject: 'Pengantar Rujukan Penanganan Lanjutan Peserta Didik',
        recipientLine: 'Kepada Yth.\nPsikolog Klinis / Dokter Puskesmas / Layanan Perlindungan Anak\ndi Tempat',
        opening:
          `Dengan hormat, bersama surat ini Unit Bimbingan dan Konseling ${params.settings.school_name} bermaksud melakukan alih tangan kasus (referral) untuk penanganan ahli lebih lanjut bagi peserta didik berikut:`,
        details: [
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass})` },
          { label: 'NISN / TTL', value: `${sNisn} / ${params.student?.birth_place_date || '-'}` },
          { label: 'Orang Tua / Wali', value: `${sParent} (${params.student?.parent_phone || '-'})` },
          { label: 'Ringkasan Keluhan Awal', value: 'Memerlukan asesmen klinis / medis lebih mendalam di luar kewenangan konselor sekolah.' },
          { label: 'Layanan yang Sudah Dilakukan', value: 'Konseling individu awal dan komunikasi dengan orang tua/wali.' },
        ],
        bodyParagraphs: [
          'Alih tangan kasus ini telah diketahui dan disetujui oleh orang tua/wali siswa yang bersangkutan. Kami sangat berterima kasih apabila instansi tujuan berkenan memberikan umpan balik singkat untuk keperluan pendampingan lanjutan di sekolah.',
        ],
        closing: 'Atas perhatian dan kerja sama profesional Bapak/Ibu, kami sampaikan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'REKOMENDASI':
      return {
        title: 'SURAT KETERANGAN / REKOMENDASI PESERTA DIDIK',
        subject: 'Rekomendasi Kelakuan Baik, Minat Bakat, dan Kesiapan Siswa',
        recipientLine: 'Yang bertanda tangan di bawah ini, Kepala Sekolah bersama Guru Bimbingan dan Konseling menerangkan bahwa:',
        opening: `Berdasarkan rekam jejak akademik, kepribadian, hasil asesmen minat karier, dan catatan perilaku di ${params.settings.school_name}, peserta didik di bawah ini:`,
        details: [
          { label: 'Nama Lengkap', value: sName },
          { label: 'NISN / Kelas', value: `${sNisn} / ${sClass}` },
          { label: 'Tempat, Tanggal Lahir', value: params.student?.birth_place_date || '-' },
          { label: 'Peruntukan Rekomendasi', value: 'Pendaftaran Beasiswa / Seleksi SNBP / Melamar Kerja' },
        ],
        bodyParagraphs: [
          'Adalah benar peserta didik aktif dengan catatan perilaku baik, memiliki motivasi pengembangan diri yang positif, serta dinilai layak untuk mengikuti proses seleksi dimaksud.',
        ],
        closing: 'Demikian surat keterangan dan rekomendasi ini dibuat dengan sebenarnya untuk dapat dipergunakan sebagaimana mestinya.',
        includePrincipalSignature: true,
      };
  }
}

// ==================== MODUL 7: E-KINERJA 24 JP & LAPELPROG ====================

export interface Workload24JpResult {
  activeStudentsCount: number;
  standardRatioStudents: number;
  equivalentJp: number;
  fulfillmentPercent: number;
  status: 'Memenuhi' | 'Kurang' | 'Melebihi';
  statusNote: string;
}

export function calculateWorkload24Jp(activeStudentsCount: number): Workload24JpResult {
  const safeCount = Math.max(0, Math.round(activeStudentsCount));
  const equivalentJp = Math.round(((safeCount / 150) * 24) * 10) / 10;
  const fulfillmentPercent = Math.min(150, Math.round((safeCount / 150) * 100));

  let status: Workload24JpResult['status'] = 'Kurang';
  let statusNote = `Masih kurang ${Math.max(0, 150 - safeCount)} siswa dari rasio ideal 150 siswa (24 JP); dapat dilengkapi tugas tambahan ekuivalen.`;
  if (safeCount >= 150 && safeCount <= 180) {
    status = 'Memenuhi';
    statusNote = 'Memenuhi standar ekuivalensi beban kerja 24 JP (rasio 1:150 siswa binaan).';
  } else if (safeCount > 180) {
    status = 'Melebihi';
    statusNote = `Beban binaan melampaui rasio ideal 150 siswa (+${safeCount - 150} siswa); disarankan pembagian ke Guru BK pendamping.`;
  }

  return {
    activeStudentsCount: safeCount,
    standardRatioStudents: 150,
    equivalentJp,
    fulfillmentPercent,
    status,
    statusNote,
  };
}

export interface LapelprogCategoryStat {
  serviceName: string;
  count: number;
  sourceModule: string;
}

export interface LapelprogReport {
  periodLabel: string;
  totalActivities: number;
  categories: LapelprogCategoryStat[];
  rplCount: number;
  counselingCount: number;
  homeVisitCount: number;
  behaviorCount: number;
  guestBookCount: number;
}

function isDateInAcademicSemester(dateStr: string, academicYear: string, semester: 'Ganjil' | 'Genap'): boolean {
  const parts = academicYear.split('/').map((p) => Number(p.trim()));
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return true;
  const [startYear, endYear] = parts;
  const ym = dateStr.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) return true;
  const [y, m] = ym.split('-').map(Number);
  if (semester === 'Ganjil') return y === startYear && m >= 7 && m <= 12;
  return y === endYear && m >= 1 && m <= 6;
}

export function aggregateLapelprog(input: {
  mode: 'Bulanan' | 'Semesteran';
  monthKey: string; // YYYY-MM
  academicYear: string;
  semester: 'Ganjil' | 'Genap';
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  homeVisits: HomeVisit[];
  behaviorLogs: BehaviorLog[];
  guestBook: GuestBookEntry[];
}): LapelprogReport {
  const matchDate = (dateStr: string) =>
    input.mode === 'Bulanan'
      ? dateStr.startsWith(input.monthKey)
      : isDateInAcademicSemester(dateStr, input.academicYear, input.semester);

  const filteredRpl = input.rplDocuments.filter((doc) =>
    input.mode === 'Bulanan'
      ? doc.created_at.startsWith(input.monthKey)
      : doc.academic_year === input.academicYear && doc.semester === input.semester,
  );
  const filteredCounseling = input.counselingRecords.filter((c) => matchDate(c.session_date));
  const filteredVisits = input.homeVisits.filter((h) => matchDate(h.visit_date));
  const filteredBehavior = input.behaviorLogs.filter((b) => matchDate(b.log_date));
  const filteredGuests = input.guestBook.filter((g) => matchDate(g.visit_date));

  const klasikalRpl = filteredRpl.filter(
    (r) => r.service_component === 'Layanan Dasar' || r.service_component === 'Perencanaan Individual',
  ).length;
  const responsifDukunganRpl = filteredRpl.length - klasikalRpl;

  const countCounseling = (type: CounselingRecord['service_type']) =>
    filteredCounseling.filter((c) => c.service_type === type).length;

  const categories: LapelprogCategoryStat[] = [
    { serviceName: 'Bimbingan Klasikal / Perencanaan Individual', count: klasikalRpl, sourceModule: 'RPL Modul 4' },
    { serviceName: 'Layanan Responsif / Dukungan Sistem (RPL)', count: responsifDukunganRpl, sourceModule: 'RPL Modul 4' },
    { serviceName: 'Konseling Individu', count: countCounseling('Individu'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Konseling Kelompok', count: countCounseling('Kelompok'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Konsultasi (Sesi & Buku Tamu)', count: countCounseling('Konsultasi') + filteredGuests.length, sourceModule: 'Layanan & Buku Tamu' },
    { serviceName: 'Mediasi', count: countCounseling('Mediasi'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Advokasi', count: countCounseling('Advokasi'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Kunjungan Rumah (Home Visit)', count: filteredVisits.length, sourceModule: 'Home Visit Modul 5' },
    { serviceName: 'Pembinaan Perilaku & Apresiasi', count: filteredBehavior.length, sourceModule: 'Kendali Perilaku' },
  ];

  const totalActivities = categories.reduce((sum, c) => sum + c.count, 0);
  const periodLabel =
    input.mode === 'Bulanan'
      ? `Bulan ${input.monthKey}`
      : `Semester ${input.semester} Tahun Ajaran ${input.academicYear}`;

  return {
    periodLabel,
    totalActivities,
    categories,
    rplCount: filteredRpl.length,
    counselingCount: filteredCounseling.length,
    homeVisitCount: filteredVisits.length,
    behaviorCount: filteredBehavior.length,
    guestBookCount: filteredGuests.length,
  };
}
