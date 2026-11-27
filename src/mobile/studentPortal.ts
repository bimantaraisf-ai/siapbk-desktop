import { encryptAssessmentSubmission, extractPublicKeyFromHash } from './portalCrypto';

interface SessionQuestion {
  id: string;
  domain: string;
  number: number;
  statement: string;
}

interface SessionStudent {
  id: number;
  name: string;
  className: string;
}

interface SessionInfo {
  schoolName: string;
  academicYear: string;
  assessmentType: 'AKPD' | 'VAK' | 'RIASEC' | 'DCM';
  title: string;
  targetClass: string;
  questions: SessionQuestion[];
  classes: string[];
  students: SessionStudent[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderMessageScreen(root: HTMLElement, title: string, desc: string, isError = false) {
  root.replaceChildren();
  const card = el('div', `card ${isError ? 'err-box' : ''}`);
  card.append(el('h2', 'card-title', title), el('p', 'muted', desc));
  root.appendChild(card);
}

async function bootPortal() {
  const root = document.getElementById('app');
  if (!root) return;

  let serverPk = '';
  try {
    serverPk = extractPublicKeyFromHash(window.location.hash);
  } catch {
    renderMessageScreen(
      root,
      'Kunci Enkripsi Tidak Valid',
      'Kunci sesi pada QR Code rusak atau terpotong. Silakan pindai ulang QR Code dari layar Guru BK.',
      true,
    );
    return;
  }

  if (!serverPk) {
    renderMessageScreen(
      root,
      'Tautan Tanpa Kunci Enkripsi',
      'Kunci sesi (#pk) tidak ditemukan pada alamat URL. Pindai ulang QR Code langsung dari layar Guru BK.',
      true,
    );
    return;
  }

  let session: SessionInfo;
  try {
    const res = await fetch('/api/session', { cache: 'no-store' });
    if (!res.ok) throw new Error('Sesi tidak aktif.');
    session = (await res.json()) as SessionInfo;
  } catch {
    renderMessageScreen(
      root,
      'Sesi Asesmen Tidak Aktif',
      'Tidak dapat terhubung ke laptop Guru BK. Pastikan HP terhubung ke Wi-Fi yang sama dan server asesmen masih menyala.',
      true,
    );
    return;
  }

  const isScale = session.assessmentType === 'VAK' || session.assessmentType === 'RIASEC';
  let selectedClass = session.targetClass || session.classes[0] || '';
  let nameFilter = '';
  let selectedStudentId = 0;
  const checkedSet = new Set<string>();
  const scaleMap: Record<string, number> = {};
  let busy = false;

  root.replaceChildren();

  const header = el('header', 'topbar');
  const titleWrap = el('div');
  titleWrap.append(
    el('div', 'badge', 'Enkripsi E2E Aktif (X25519 + ChaCha20-Poly1305)'),
    el('h1', 'hero-title', `${session.title} — ${session.schoolName || 'SI Guru BK'}`),
    el('p', 'hero-sub', `Tahun Ajaran ${session.academicYear} • Pengisian dari Perangkat Siswa`),
  );
  header.appendChild(titleWrap);

  const main = el('main', 'container');
  const statusBanner = el('div', 'notice hidden');
  const errorBanner = el('div', 'err-banner hidden');

  // Card 1: Pilih Kelas & Nama Siswa
  const idCard = el('section', 'card');
  idCard.appendChild(el('h2', 'card-title', '1. Identitas Siswa'));

  const grid = el('div', 'grid2');

  const classField = el('div', 'field');
  const classLabel = el('label', 'label', 'Kelas');
  classLabel.htmlFor = 'cls-select';
  const classSelect = el('select', 'input');
  classSelect.id = 'cls-select';
  if (session.classes.length === 0) {
    const opt = el('option', undefined, 'Belum ada data kelas');
    opt.value = '';
    classSelect.appendChild(opt);
  } else {
    for (const c of session.classes) {
      const opt = el('option', undefined, c);
      opt.value = c;
      if (c === selectedClass) opt.selected = true;
      classSelect.appendChild(opt);
    }
  }
  classField.append(classLabel, classSelect);

  const searchField = el('div', 'field');
  const searchLabel = el('label', 'label', 'Cari Nama Cepat');
  searchLabel.htmlFor = 'name-search';
  const searchInput = el('input', 'input');
  searchInput.id = 'name-search';
  searchInput.type = 'search';
  searchInput.placeholder = 'Ketik sebagian nama kamu...';
  searchField.append(searchLabel, searchInput);

  const studentField = el('div', 'field span2');
  const studentLabel = el('label', 'label', 'Nama Kamu *');
  studentLabel.htmlFor = 'student-select';
  const studentSelect = el('select', 'input');
  studentSelect.id = 'student-select';
  studentSelect.required = true;
  studentField.append(studentLabel, studentSelect);

  grid.append(classField, searchField, studentField);
  idCard.appendChild(grid);

  function refreshStudentOptions() {
    studentSelect.replaceChildren();
    const ph = el('option', undefined, '-- Pilih nama kamu --');
    ph.value = '0';
    studentSelect.appendChild(ph);

    const kw = nameFilter.trim().toLowerCase();
    const list = session.students.filter(
      (s) =>
        (!selectedClass || s.className === selectedClass) &&
        (!kw || s.name.toLowerCase().includes(kw)),
    );
    for (const st of list) {
      const opt = el('option', undefined, st.name);
      opt.value = String(st.id);
      if (st.id === selectedStudentId) opt.selected = true;
      studentSelect.appendChild(opt);
    }
    if (!list.some((s) => s.id === selectedStudentId)) {
      selectedStudentId = 0;
      studentSelect.value = '0';
    }
  }

  classSelect.addEventListener('change', () => {
    selectedClass = classSelect.value;
    selectedStudentId = 0;
    refreshStudentOptions();
    updateSubmitState();
  });
  searchInput.addEventListener('input', () => {
    nameFilter = searchInput.value;
    refreshStudentOptions();
    updateSubmitState();
  });
  studentSelect.addEventListener('change', () => {
    selectedStudentId = Number(studentSelect.value) || 0;
    statusBanner.classList.add('hidden');
    errorBanner.classList.add('hidden');
    updateSubmitState();
  });

  // Card 2: Butir Asesmen
  const form = el('form', 'stack');
  const countPill = el('div', 'info-pill');
  const questionsWrap = el('div', 'stack');

  function updateCountLabel() {
    if (isScale) {
      const answered = Object.keys(scaleMap).length;
      countPill.textContent = `Progres jawaban: ${answered} dari ${session.questions.length} pernyataan telah diisi.`;
    } else {
      countPill.textContent = `Centang pernyataan yang sesuai dengan kondisimu saat ini. (${checkedSet.size} butir dipilih)`;
    }
  }

  const domains = Array.from(new Set(session.questions.map((q) => q.domain)));
  for (const domain of domains) {
    const groupCard = el('section', 'card');
    groupCard.appendChild(el('h3', 'domain-title', domain));
    const listWrap = el('div', 'q-list');

    for (const q of session.questions.filter((item) => item.domain === domain)) {
      if (isScale) {
        const box = el('div', 'scale-item');
        box.appendChild(el('p', 'q-text', `${q.number}. ${q.statement}`));
        const btnRow = el('div', 'scale-row');
        const options =
          session.assessmentType === 'RIASEC'
            ? [
                { v: 0, t: 'Tidak (0)' },
                { v: 1, t: 'Cukup (1)' },
                { v: 2, t: 'Sangat Suka (2)' },
              ]
            : [
                { v: 0, t: 'Tidak (0)' },
                { v: 1, t: 'Kadang (1)' },
                { v: 2, t: 'Sangat (2)' },
              ];
        for (const opt of options) {
          const b = el('button', 'scale-btn', opt.t);
          b.type = 'button';
          b.addEventListener('click', () => {
            scaleMap[q.id] = opt.v;
            for (const sibling of btnRow.querySelectorAll('button')) {
              sibling.classList.remove('active');
            }
            b.classList.add('active');
            updateCountLabel();
            updateSubmitState();
          });
          btnRow.appendChild(b);
        }
        box.appendChild(btnRow);
        listWrap.appendChild(box);
      } else {
        const lbl = el('label', 'check-item');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.value = q.id;
        cb.addEventListener('change', () => {
          if (cb.checked) {
            checkedSet.add(q.id);
            lbl.classList.add('active');
          } else {
            checkedSet.delete(q.id);
            lbl.classList.remove('active');
          }
          updateCountLabel();
        });
        const txt = el('span', 'q-text', `${q.number}. ${q.statement}`);
        lbl.append(cb, txt);
        listWrap.appendChild(lbl);
      }
    }
    groupCard.appendChild(listWrap);
    questionsWrap.appendChild(groupCard);
  }

  const submitBar = el('div', 'submit-bar');
  const submitBtn = el('button', 'submit-btn', 'Enkripsi & Kirim Jawaban');
  submitBtn.type = 'submit';
  submitBar.appendChild(submitBtn);

  function updateSubmitState() {
    const scaleComplete = !isScale || Object.keys(scaleMap).length === session.questions.length;
    submitBtn.disabled = busy || !selectedStudentId || !scaleComplete;
    if (isScale && !scaleComplete && selectedStudentId) {
      submitBtn.textContent = `Lengkapi semua (${Object.keys(scaleMap).length}/${session.questions.length})`;
    } else if (busy) {
      submitBtn.textContent = 'Mengenkripsi & Mengirim...';
    } else {
      submitBtn.textContent = 'Enkripsi & Kirim Jawaban';
    }
  }

  form.append(idCard, countPill, questionsWrap, submitBar);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedStudentId || busy) return;

    errorBanner.classList.add('hidden');
    statusBanner.classList.add('hidden');
    busy = true;
    updateSubmitState();

    try {
      const payload = isScale
        ? {
            studentId: selectedStudentId,
            assessmentType: session.assessmentType,
            scaleAnswers: { ...scaleMap },
          }
        : {
            studentId: selectedStudentId,
            assessmentType: session.assessmentType,
            checkedIds: Array.from(checkedSet),
          };

      const encryptedPacket = encryptAssessmentSubmission(payload, serverPk);
      const res = await fetch('/api/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(encryptedPacket),
      });
      const body = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Pengiriman ditolak oleh server.');
      }

      checkedSet.clear();
      for (const k of Object.keys(scaleMap)) delete scaleMap[k];
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
        input.checked = false;
      }
      for (const node of form.querySelectorAll('.active')) {
        node.classList.remove('active');
      }
      selectedStudentId = 0;
      studentSelect.value = '0';
      updateCountLabel();

      statusBanner.textContent =
        body.message || 'Jawaban terenkripsi berhasil diterima dan diamankan oleh Guru BK.';
      statusBanner.classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      errorBanner.textContent =
        err instanceof Error ? err.message : 'Gagal mengenkripsi atau mengirim jawaban.';
      errorBanner.classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      busy = false;
      updateSubmitState();
    }
  });

  refreshStudentOptions();
  updateCountLabel();
  updateSubmitState();

  main.append(statusBanner, errorBanner, form);
  root.append(header, main);
}

void bootPortal();
