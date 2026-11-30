import {
  encryptAssessmentSubmission,
  extractPublicKeyFromHash,
  extractSessionTokenFromLocation,
} from './portalCrypto';

interface SessionQuestion {
  id: string;
  domain: string;
  number: number;
  statement: string;
  categoryTag?: string;
  optionA?: string;
  optionB?: string;
  optionC?: string;
}

interface SessionStudent {
  id: number;
  name: string;
  className: string;
  nisn?: string;
  nis?: string;
}

function formatPortalStudentLabel(st: SessionStudent, duplicateNameSet: Set<string>): string {
  const key = st.name.trim().toLowerCase();
  if (!duplicateNameSet.has(key)) return st.name;
  const tag = st.nisn?.trim()
    ? `NISN ${st.nisn.trim()}`
    : st.nis?.trim()
      ? `NIS ${st.nis.trim()}`
      : `ID #${st.id}`;
  return `${st.name} (${tag})`;
}

interface SociometryConfig {
  sessionId: number;
  criteriaQuestion: string;
  maxChoices: number;
  negativeEnabled: boolean;
  negativeCriteria: string;
  maxNegative: number;
}

interface SessionInfo {
  schoolName: string;
  academicYear: string;
  assessmentType: 'AKPD' | 'SOSIOMETRI' | 'VAK' | 'RIASEC' | 'DCM' | 'AUM_PTSDL';
  title: string;
  targetClass: string;
  instrumentMode?: 'FULL' | 'LJD' | string;
  scaleMode?: string;
  openQuestions?: string[];
  sociometry?: SociometryConfig | null;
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

  const sessionToken = extractSessionTokenFromLocation(
    window.location.hash,
    window.location.search,
  );
  if (!sessionToken) {
    renderMessageScreen(
      root,
      'Tautan Tanpa Token Sesi',
      'Token sesi QR tidak ditemukan pada alamat URL. Silakan pindai ulang QR Code langsung dari layar Guru BK.',
      true,
    );
    return;
  }

  let session: SessionInfo;
  try {
    const res = await fetch('/api/session', {
      cache: 'no-store',
      headers: { 'X-Session-Token': sessionToken },
    });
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

  const isSoc = session.assessmentType === 'SOSIOMETRI';
  const isScale =
    session.assessmentType === 'VAK' ||
    session.assessmentType === 'RIASEC' ||
    session.assessmentType === 'AUM_PTSDL';
  const isLjd = session.instrumentMode === 'LJD';

  let selectedClass = session.targetClass || session.classes[0] || '';
  let nameFilter = '';
  let selectedStudentId = 0;
  const checkedSet = new Set<string>();
  const scaleMap: Record<string, string | number> = {};
  let chosenIds: number[] = [];
  let rejectedIds: number[] = [];
  let positiveReason = '';
  let negativeReason = '';
  let openAnswers: string[] = ['', '', ''];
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
  if (isSoc && session.targetClass) {
    classSelect.disabled = true;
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

  const form = el('form', 'stack');
  const countPill = el('div', 'info-pill');
  const questionsWrap = el('div', 'stack');

  function getSociometryError(): string | null {
    if (!isSoc || !session.sociometry) return null;
    if (!selectedStudentId) return 'Pilih nama kamu terlebih dahulu.';
    if (chosenIds.length === 0) return 'Pilih minimal 1 teman sekelas pada pilihan positif.';
    if (chosenIds.includes(selectedStudentId) || rejectedIds.includes(selectedStudentId)) {
      return 'Tidak diperbolehkan memilih diri sendiri.';
    }
    const posSet = new Set(chosenIds);
    if (posSet.size !== chosenIds.length) return 'Pilihan positif tidak boleh ganda.';
    const negSet = new Set(rejectedIds);
    if (negSet.size !== rejectedIds.length) return 'Pilihan negatif tidak boleh ganda.';
    if (rejectedIds.some((id) => posSet.has(id))) {
      return 'Siswa yang sama tidak boleh ada di pilihan positif dan negatif sekaligus.';
    }
    return null;
  }

  let renderSociometryCard: () => void = () => {};

  function buildDupNameSet(items: SessionStudent[]): Set<string> {
    const counts = new Map<string, number>();
    for (const s of items) {
      const k = s.name.trim().toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return new Set(Array.from(counts.entries()).filter(([, c]) => c >= 2).map(([k]) => k));
  }

  function refreshStudentOptions() {
    studentSelect.replaceChildren();
    const ph = el('option', undefined, '-- Pilih nama kamu --');
    ph.value = '0';
    studentSelect.appendChild(ph);

    const kw = nameFilter.trim().toLowerCase();
    const classList = session.students.filter(
      (s) => !selectedClass || s.className === selectedClass,
    );
    const dupSet = buildDupNameSet(classList);
    const list = classList.filter((s) => !kw || s.name.toLowerCase().includes(kw));
    for (const st of list) {
      const opt = el('option', undefined, formatPortalStudentLabel(st, dupSet));
      opt.value = String(st.id);
      if (st.id === selectedStudentId) opt.selected = true;
      studentSelect.appendChild(opt);
    }
    if (!list.some((s) => s.id === selectedStudentId)) {
      selectedStudentId = 0;
      studentSelect.value = '0';
    }
    if (isSoc) {
      chosenIds = chosenIds.filter((id) => id !== selectedStudentId);
      rejectedIds = rejectedIds.filter((id) => id !== selectedStudentId);
      renderSociometryCard();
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
    chosenIds = chosenIds.filter((id) => id !== selectedStudentId);
    rejectedIds = rejectedIds.filter((id) => id !== selectedStudentId);
    statusBanner.classList.add('hidden');
    errorBanner.classList.add('hidden');
    if (isSoc) renderSociometryCard();
    updateSubmitState();
  });

  function updateCountLabel() {
    if (isSoc && session.sociometry) {
      countPill.textContent = `Sosiometri Kelas ${selectedClass} • Pilih ${chosenIds.length}/${session.sociometry.maxChoices} teman sekelas (jawaban bersifat rahasia).`;
    } else if (isScale) {
      const answered = Object.keys(scaleMap).length;
      const modeText = isLjd ? 'Lembar Jawab Cepat' : 'Mode Soal Lengkap';
      countPill.textContent = `${modeText}: ${answered} dari ${session.questions.length} nomor telah diisi.`;
    } else {
      const modeText = isLjd ? 'Lembar Jawab Cepat' : 'Pilihan Pernyataan';
      countPill.textContent = `${modeText}: ketuk nomor/pernyataan yang sesuai kondisimu. (${checkedSet.size} butir dipilih)`;
    }
  }

  if (isSoc && session.sociometry) {
    const socCfg = session.sociometry;
    const socCard = el('section', 'card');
    questionsWrap.appendChild(socCard);

    renderSociometryCard = () => {
      socCard.replaceChildren();
      socCard.appendChild(el('h2', 'card-title', '2. Pilihan Teman Sekelas'));
      const peers = session.students.filter((s) => !selectedClass || s.className === selectedClass);
      const dupPeerSet = buildDupNameSet(peers);

      socCard.appendChild(el('p', 'domain-title', socCfg.criteriaQuestion));
      socCard.appendChild(
        el('p', 'sub-hint', `Pilih maksimal ${socCfg.maxChoices} teman sekelas sesuai urutan prioritas.`),
      );

      for (let slot = 0; slot < socCfg.maxChoices; slot += 1) {
        const fld = el('div', 'field');
        const lbl = el('label', 'label', `Pilihan ${slot + 1}${slot === 0 ? ' (Utama) *' : ' (Opsional)'}`);
        const sel = el('select', 'input');
        const ph = el('option', undefined, `-- Pilih teman #${slot + 1} --`);
        ph.value = '0';
        sel.appendChild(ph);

        const currentVal = chosenIds[slot] ?? 0;
        const otherPicked = new Set(chosenIds.filter((_, idx) => idx !== slot));
        for (const peer of peers) {
          if (peer.id === selectedStudentId) continue;
          const opt = el('option', undefined, formatPortalStudentLabel(peer, dupPeerSet));
          opt.value = String(peer.id);
          if (otherPicked.has(peer.id) || rejectedIds.includes(peer.id)) {
            opt.disabled = true;
          }
          if (peer.id === currentVal) opt.selected = true;
          sel.appendChild(opt);
        }

        sel.addEventListener('change', () => {
          const val = Number(sel.value) || 0;
          const next = [...chosenIds];
          if (val === 0) {
            next.splice(slot, 1);
          } else {
            next[slot] = val;
          }
          chosenIds = Array.from(new Set(next.filter((x) => x > 0)));
          rejectedIds = rejectedIds.filter((id) => !chosenIds.includes(id));
          renderSociometryCard();
          updateCountLabel();
          updateSubmitState();
        });
        fld.append(lbl, sel);
        socCard.appendChild(fld);
      }

      const posReasonFld = el('div', 'field');
      posReasonFld.style.marginTop = '8px';
      const posReasonLbl = el('label', 'label', 'Alasan singkat pilihan positif (opsional)');
      const posReasonInp = el('input', 'input');
      posReasonInp.value = positiveReason;
      posReasonInp.placeholder = 'Contoh: Kompak dan bertanggung jawab saat diskusi';
      posReasonInp.addEventListener('input', () => {
        positiveReason = posReasonInp.value;
      });
      posReasonFld.append(posReasonLbl, posReasonInp);
      socCard.appendChild(posReasonFld);

      if (socCfg.negativeEnabled) {
        const negWrap = el('div', 'stack');
        negWrap.style.marginTop = '16px';
        negWrap.appendChild(
          el(
            'div',
            'warn-pill',
            'Bagian Rahasia (Opsional): Informasi ini hanya dibaca oleh Guru BK untuk menjaga kenyamanan kelompok belajar.',
          ),
        );
        negWrap.appendChild(
          el(
            'p',
            'domain-title',
            socCfg.negativeCriteria || 'Teman sekelas yang kurang nyaman diajak bekerja sama',
          ),
        );
        for (let slot = 0; slot < socCfg.maxNegative; slot += 1) {
          const fld = el('div', 'field');
          const lbl = el('label', 'label', `Pilihan Negatif ${slot + 1} (Opsional)`);
          const sel = el('select', 'input');
          const ph = el('option', undefined, '-- Tidak memilih --');
          ph.value = '0';
          sel.appendChild(ph);

          const currentVal = rejectedIds[slot] ?? 0;
          const otherNeg = new Set(rejectedIds.filter((_, idx) => idx !== slot));
          for (const peer of peers) {
            if (peer.id === selectedStudentId) continue;
            const opt = el('option', undefined, formatPortalStudentLabel(peer, dupPeerSet));
            opt.value = String(peer.id);
            if (chosenIds.includes(peer.id) || otherNeg.has(peer.id)) {
              opt.disabled = true;
            }
            if (peer.id === currentVal) opt.selected = true;
            sel.appendChild(opt);
          }

          sel.addEventListener('change', () => {
            const val = Number(sel.value) || 0;
            const next = [...rejectedIds];
            if (val === 0) {
              next.splice(slot, 1);
            } else {
              next[slot] = val;
            }
            rejectedIds = Array.from(new Set(next.filter((x) => x > 0)));
            renderSociometryCard();
            updateSubmitState();
          });
          fld.append(lbl, sel);
          negWrap.appendChild(fld);
        }

        const negReasonFld = el('div', 'field');
        const negReasonLbl = el('label', 'label', 'Alasan singkat pilihan negatif (opsional)');
        const negReasonInp = el('input', 'input');
        negReasonInp.value = negativeReason;
        negReasonInp.placeholder = 'Contoh: Sering tidak sejalan saat pembagian tugas';
        negReasonInp.addEventListener('input', () => {
          negativeReason = negReasonInp.value;
        });
        negReasonFld.append(negReasonLbl, negReasonInp);
        negWrap.appendChild(negReasonFld);
        socCard.appendChild(negWrap);
      }
    };
    renderSociometryCard();
  } else {
    if (isLjd) {
      questionsWrap.appendChild(
        el(
          'div',
          'warn-pill',
          'Mode Lembar Jawab Cepat: Cocokkan nomor di layar ini dengan lembar soal cetak atau tampilan proyektor Guru BK.',
        ),
      );
    }

    if (session.assessmentType === 'AUM_PTSDL') {
      questionsWrap.appendChild(
        el(
          'div',
          'info-pill',
          'Keterangan Skala: J = Jarang • K = Kadang-kadang • S = Sering • U = Umumnya • SL = Selalu',
        ),
      );
    }

    const domains = Array.from(new Set(session.questions.map((q) => q.domain)));
    let activeDcmDomain = 'ALL';
    const dcmSectionNodes = new Map<string, HTMLElement>();

    if (session.assessmentType === 'DCM' && domains.length > 1) {
      const jumpCard = el('section', 'card');
      jumpCard.appendChild(el('p', 'label', 'Lompat Cepat Bidang DCM:'));
      const chipRow = el('div', 'chip-row');
      const allBtn = el('button', 'chip-btn active', `Semua (${session.questions.length})`);
      allBtn.type = 'button';
      const jumpButtons: HTMLButtonElement[] = [allBtn];
      const applyFilter = (target: string, activeBtn: HTMLButtonElement) => {
        activeDcmDomain = target;
        for (const b of jumpButtons) b.classList.remove('active');
        activeBtn.classList.add('active');
        for (const [dom, sec] of dcmSectionNodes.entries()) {
          sec.classList.toggle('hidden', activeDcmDomain !== 'ALL' && dom !== activeDcmDomain);
        }
      };
      allBtn.addEventListener('click', () => applyFilter('ALL', allBtn));
      chipRow.appendChild(allBtn);
      for (const dom of domains) {
        const b = el('button', 'chip-btn', dom);
        b.type = 'button';
        b.addEventListener('click', () => applyFilter(dom, b));
        jumpButtons.push(b);
        chipRow.appendChild(b);
      }
      jumpCard.appendChild(chipRow);
      questionsWrap.appendChild(jumpCard);
    }

    for (const domain of domains) {
      const groupCard = el('section', 'card');
      groupCard.appendChild(el('h3', 'domain-title', domain));
      if (session.assessmentType === 'DCM') {
        dcmSectionNodes.set(domain, groupCard);
      }

      const domainQs = session.questions.filter((item) => item.domain === domain);
      if (isLjd && session.assessmentType === 'DCM') {
        const ljdGrid = el('div', 'ljd-grid');
        for (const q of domainQs) {
          const b = el('button', 'ljd-num-btn', String(q.number));
          b.type = 'button';
          b.addEventListener('click', () => {
            if (checkedSet.has(q.id)) {
              checkedSet.delete(q.id);
              b.classList.remove('active');
            } else {
              checkedSet.add(q.id);
              b.classList.add('active');
            }
            updateCountLabel();
          });
          ljdGrid.appendChild(b);
        }
        groupCard.appendChild(ljdGrid);
        questionsWrap.appendChild(groupCard);
        continue;
      }

      const listWrap = el('div', 'q-list');
      for (const q of domainQs) {
        if (isScale) {
          const box = el('div', 'scale-item');
          const promptText = q.statement ? `${q.number}. ${q.statement}` : `Nomor ${q.number}`;
          box.appendChild(el('p', 'q-text', promptText));

          let btnRowCls = 'scale-row';
          let options: { v: string | number; t: string }[];
          if (session.assessmentType === 'AUM_PTSDL') {
            btnRowCls = 'scale-row scale-row-5';
            options = [
              { v: 'J', t: 'J' },
              { v: 'K', t: 'K' },
              { v: 'S', t: 'S' },
              { v: 'U', t: 'U' },
              { v: 'SL', t: 'SL' },
            ];
          } else if (session.assessmentType === 'VAK' && (session.scaleMode === 'ABC' || q.categoryTag === 'ABC')) {
            options = [
              { v: 'A', t: q.optionA ? `A. ${q.optionA}` : 'A (Visual)' },
              { v: 'B', t: q.optionB ? `B. ${q.optionB}` : 'B (Auditori)' },
              { v: 'C', t: q.optionC ? `C. ${q.optionC}` : 'C (Kinestetik)' },
            ];
          } else if (session.assessmentType === 'RIASEC' && session.scaleMode === 'YN') {
            btnRowCls = 'scale-row scale-row-2';
            options = [
              { v: 1, t: 'Ya (1)' },
              { v: 0, t: 'Tidak (0)' },
            ];
          } else if (session.assessmentType === 'RIASEC' && session.scaleMode === 'LIKERT_5') {
            btnRowCls = 'scale-row scale-row-5';
            options = [
              { v: 1, t: '1' },
              { v: 2, t: '2' },
              { v: 3, t: '3' },
              { v: 4, t: '4' },
              { v: 5, t: '5' },
            ];
          } else if (session.assessmentType === 'RIASEC') {
            options = [
              { v: 0, t: 'Tidak (0)' },
              { v: 1, t: 'Cukup (1)' },
              { v: 2, t: 'Sangat Suka (2)' },
            ];
          } else {
            options = [
              { v: 0, t: 'Tidak (0)' },
              { v: 1, t: 'Kadang (1)' },
              { v: 2, t: 'Sering (2)' },
            ];
          }

          const btnRow = el('div', btnRowCls);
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
          const promptText = q.statement ? `${q.number}. ${q.statement}` : `Nomor ${q.number}`;
          lbl.append(cb, el('span', 'q-text', promptText));
          listWrap.appendChild(lbl);
        }
      }
      groupCard.appendChild(listWrap);
      questionsWrap.appendChild(groupCard);
    }

    if (session.assessmentType === 'AUM_PTSDL') {
      const openPrompts =
        session.openQuestions && session.openQuestions.length > 0
          ? session.openQuestions
          : [
              'Pertanyaan Terbuka 1 (Hal/pelajaran yang paling dirasa sulit)',
              'Pertanyaan Terbuka 2 (Kendala belajar pribadi atau lingkungan)',
              'Pertanyaan Terbuka 3 (Harapan bantuan bimbingan belajar dari Guru BK)',
            ];
      openAnswers = openPrompts.map(() => '');
      const openCard = el('section', 'card');
      openCard.appendChild(el('h3', 'domain-title', 'Pertanyaan Terbuka (Opsional)'));
      openPrompts.forEach((prompt, idx) => {
        const fld = el('div', 'field');
        fld.style.marginTop = idx === 0 ? '0' : '10px';
        const lbl = el('label', 'label', prompt);
        const ta = el('textarea', 'textarea');
        ta.placeholder = 'Tulis jawaban singkat bila ada...';
        ta.addEventListener('input', () => {
          openAnswers[idx] = ta.value;
        });
        fld.append(lbl, ta);
        openCard.appendChild(fld);
      });
      questionsWrap.appendChild(openCard);
    }
  }

  const submitBar = el('div', 'submit-bar');
  const submitBtn = el('button', 'submit-btn', 'Enkripsi & Kirim Jawaban');
  submitBtn.type = 'submit';
  submitBar.appendChild(submitBtn);

  function updateSubmitState() {
    if (isSoc) {
      const err = getSociometryError();
      submitBtn.disabled = busy || Boolean(err);
      submitBtn.textContent = busy
        ? 'Mengenkripsi & Mengirim...'
        : err && selectedStudentId
          ? err
          : 'Enkripsi & Kirim Pilihan Sosiometri';
      return;
    }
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
    if (isSoc) {
      const err = getSociometryError();
      if (err) {
        errorBanner.textContent = err;
        errorBanner.classList.remove('hidden');
        return;
      }
    }

    errorBanner.classList.add('hidden');
    statusBanner.classList.add('hidden');
    busy = true;
    updateSubmitState();

    try {
      const payload = isSoc
        ? {
            studentId: selectedStudentId,
            assessmentType: 'SOSIOMETRI',
            chosenIds: [...chosenIds],
            rejectedIds: session.sociometry?.negativeEnabled ? [...rejectedIds] : [],
            positiveReason: positiveReason.trim(),
            negativeReason: session.sociometry?.negativeEnabled ? negativeReason.trim() : '',
          }
        : isScale
          ? {
              studentId: selectedStudentId,
              assessmentType: session.assessmentType,
              scaleAnswers: { ...scaleMap },
              ...(session.assessmentType === 'AUM_PTSDL' ? { openAnswers: [...openAnswers] } : {}),
            }
          : {
              studentId: selectedStudentId,
              assessmentType: session.assessmentType,
              checkedIds: Array.from(checkedSet),
            };

      const encryptedPacket = encryptAssessmentSubmission(payload, serverPk);
      const res = await fetch('/api/submit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': sessionToken,
        },
        body: JSON.stringify(encryptedPacket),
      });
      const body = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Pengiriman ditolak oleh server.');
      }

      checkedSet.clear();
      for (const k of Object.keys(scaleMap)) delete scaleMap[k];
      chosenIds = [];
      rejectedIds = [];
      positiveReason = '';
      negativeReason = '';
      openAnswers = openAnswers.map(() => '');
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
        input.checked = false;
      }
      for (const ta of form.querySelectorAll<HTMLTextAreaElement>('textarea')) {
        ta.value = '';
      }
      for (const node of form.querySelectorAll('.check-item.active, .scale-btn.active, .ljd-num-btn.active')) {
        node.classList.remove('active');
      }
      selectedStudentId = 0;
      studentSelect.value = '0';
      if (isSoc) renderSociometryCard();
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
