use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::{Aead as _, KeyInit as _, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use rightkit_db::rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::Sha256;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

const STUDENT_PORTAL_HTML: &str = include_str!("student_portal.html");
const ASSESSMENT_HKDF_INFO: &[u8] = b"sigurubk-assessment-v1";
const PREFERRED_PORT: u16 = 43780;
const MAX_SUBMIT_BODY_BYTES: usize = 256 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanQuestion {
    pub id: String,
    pub domain: String,
    pub number: i64,
    #[serde(default)]
    pub statement: String,
    #[serde(default)]
    pub category_tag: String,
    #[serde(default = "default_scoring_direction")]
    pub scoring_direction: String,
    #[serde(default)]
    pub option_a: String,
    #[serde(default)]
    pub option_b: String,
    #[serde(default)]
    pub option_c: String,
}

fn default_scoring_direction() -> String {
    "positif".to_string()
}

fn default_instrument_mode() -> String {
    "FULL".to_string()
}

fn default_one() -> usize {
    1
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SociometrySessionConfig {
    pub session_id: i64,
    pub criteria_question: String,
    pub max_choices: usize,
    #[serde(default)]
    pub negative_enabled: bool,
    #[serde(default)]
    pub negative_criteria: String,
    #[serde(default = "default_one")]
    pub max_negative: usize,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiasecCareerInfo {
    pub title: String,
    pub majors: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLanSessionInput {
    pub assessment_type: String,
    pub academic_year: String,
    pub title: String,
    pub target_class: String,
    pub school_name: String,
    #[serde(default)]
    pub package_key: String,
    #[serde(default = "default_instrument_mode")]
    pub instrument_mode: String,
    #[serde(default)]
    pub scale_mode: String,
    #[serde(default)]
    pub open_questions: Vec<String>,
    #[serde(default)]
    pub sociometry: Option<SociometrySessionConfig>,
    #[serde(default)]
    pub questions: Vec<LanQuestion>,
    #[serde(default)]
    pub vak_recommendations: HashMap<String, String>,
    #[serde(default)]
    pub riasec_career_map: HashMap<String, RiasecCareerInfo>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanIpOption {
    pub name: String,
    pub ip: String,
    pub is_virtual: bool,
    pub recommended: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanSessionStatus {
    pub running: bool,
    pub port: u16,
    pub server_pk: String,
    pub assessment_type: String,
    pub title: String,
    pub academic_year: String,
    pub target_class: String,
    pub ips: Vec<LanIpOption>,
    pub submission_count: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedEnvelope {
    pub epk: String,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DecryptedSubmission {
    student_id: i64,
    assessment_type: String,
    #[serde(default)]
    checked_ids: Vec<String>,
    #[serde(default)]
    scale_answers: HashMap<String, JsonValue>,
    #[serde(default)]
    chosen_ids: Vec<i64>,
    #[serde(default)]
    rejected_ids: Vec<i64>,
    #[serde(default)]
    positive_reason: String,
    #[serde(default)]
    negative_reason: String,
    #[serde(default)]
    open_answers: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PortalQuestionDto {
    id: String,
    domain: String,
    number: i64,
    statement: String,
    category_tag: String,
    option_a: String,
    option_b: String,
    option_c: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PortalStudentDto {
    id: i64,
    name: String,
    class_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PortalSessionResponse {
    school_name: String,
    academic_year: String,
    assessment_type: String,
    title: String,
    target_class: String,
    instrument_mode: String,
    scale_mode: String,
    open_questions: Vec<String>,
    sociometry: Option<SociometrySessionConfig>,
    questions: Vec<PortalQuestionDto>,
    classes: Vec<String>,
    students: Vec<PortalStudentDto>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanSubmissionEvent {
    pub assessment_type: String,
    pub student_id: i64,
    pub student_name: String,
    pub submission_count: usize,
}

pub type SubmitCallback = Arc<dyn Fn(LanSubmissionEvent) + Send + Sync>;

struct RunningServer {
    port: u16,
    server_pk: String,
    session_meta: StartLanSessionInput,
    ips: Vec<LanIpOption>,
    stop_flag: Arc<AtomicBool>,
    submission_count: Arc<AtomicUsize>,
    server: Arc<Server>,
    worker: Option<JoinHandle<()>>,
}

impl RunningServer {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        self.server.unblock();
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }

    fn status(&self) -> LanSessionStatus {
        LanSessionStatus {
            running: true,
            port: self.port,
            server_pk: self.server_pk.clone(),
            assessment_type: self.session_meta.assessment_type.clone(),
            title: self.session_meta.title.clone(),
            academic_year: self.session_meta.academic_year.clone(),
            target_class: self.session_meta.target_class.clone(),
            ips: self.ips.clone(),
            submission_count: self.submission_count.load(Ordering::SeqCst),
        }
    }
}

#[derive(Default)]
pub struct LanServerState {
    inner: Mutex<Option<RunningServer>>,
}

impl LanServerState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn status(&self) -> Result<LanSessionStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "State server LAN sedang sibuk.".to_string())?;
        if let Some(srv) = guard.as_ref() {
            Ok(srv.status())
        } else {
            Ok(LanSessionStatus {
                running: false,
                port: 0,
                server_pk: String::new(),
                assessment_type: String::new(),
                title: String::new(),
                academic_year: String::new(),
                target_class: String::new(),
                ips: detect_lan_ips(),
                submission_count: 0,
            })
        }
    }

    pub fn start_session(
        &self,
        input: StartLanSessionInput,
        conn_arc: Arc<Mutex<Option<Connection>>>,
        on_submit: Option<SubmitCallback>,
    ) -> Result<LanSessionStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "State server LAN sedang sibuk.".to_string())?;
        if let Some(prev) = guard.take() {
            prev.shutdown();
        }
        let running = spawn_lan_server_inner(input, conn_arc, on_submit)?;
        let status = running.status();
        *guard = Some(running);
        Ok(status)
    }

    pub fn stop_sync(&self) {
        if let Ok(mut guard) = self.inner.lock()
            && let Some(srv) = guard.take()
        {
            srv.shutdown();
        }
    }
}

impl Drop for LanServerState {
    fn drop(&mut self) {
        self.stop_sync();
    }
}

fn is_virtual_adapter(name: &str, ip: Ipv4Addr) -> bool {
    let lower = name.to_ascii_lowercase();
    let virtual_keywords = [
        "vethernet",
        "wsl",
        "virtual",
        "vbox",
        "vmware",
        "vmnet",
        "hyper-v",
        "docker",
        "podman",
        "tailscale",
        "zerotier",
        "hamachi",
        "radmin",
        "loopback",
        "pseudo",
        "tap-",
        "tun",
        "bridge",
    ];
    if virtual_keywords.iter().any(|kw| lower.contains(kw)) {
        return true;
    }
    let octets = ip.octets();
    let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
    let is_docker_bridge = octets[0] == 172 && octets[1] == 17;
    is_cgnat || is_docker_bridge
}

fn ip_rank_key(name: &str, ip: Ipv4Addr, is_virtual: bool, default_ip: Option<IpAddr>) -> (u8, u8, u8, u8, String) {
    let lower = name.to_ascii_lowercase();
    let virtual_rank = u8::from(is_virtual);
    let default_rank = if !is_virtual && Some(IpAddr::V4(ip)) == default_ip {
        0
    } else {
        1
    };
    let iface_rank = if lower.contains("wi-fi") || lower.contains("wifi") || lower.contains("wlan") || lower.contains("wireless") {
        0
    } else if lower.contains("ethernet") || lower.contains("local area") || lower.contains("lan") {
        1
    } else {
        2
    };
    let subnet_rank = match ip.octets() {
        [192, 168, ..] => 0,
        [10, ..] => 1,
        [172, b, ..] if (16..=31).contains(&b) => 2,
        _ => 3,
    };
    (virtual_rank, default_rank, iface_rank, subnet_rank, ip.to_string())
}

pub fn rank_lan_ips(raw: Vec<(String, IpAddr)>, default_ip: Option<IpAddr>) -> Vec<LanIpOption> {
    let mut best_by_ip: HashMap<Ipv4Addr, (String, bool)> = HashMap::new();
    for (name, addr) in raw {
        let IpAddr::V4(v4) = addr else { continue };
        if v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() {
            continue;
        }
        let virt = is_virtual_adapter(&name, v4);
        match best_by_ip.get(&v4) {
            Some((_, prev_virt)) if !prev_virt && virt => {}
            _ => {
                best_by_ip.insert(v4, (name, virt));
            }
        }
    }

    let mut ranked: Vec<(Ipv4Addr, String, bool)> = best_by_ip
        .into_iter()
        .map(|(ip, (name, virt))| (ip, name, virt))
        .collect();
    ranked.sort_by_key(|(ip, name, virt)| ip_rank_key(name, *ip, *virt, default_ip));

    ranked
        .into_iter()
        .enumerate()
        .map(|(idx, (ip, name, is_virtual))| LanIpOption {
            name,
            ip: ip.to_string(),
            is_virtual,
            recommended: idx == 0 && !is_virtual,
        })
        .collect()
}

pub fn detect_lan_ips() -> Vec<LanIpOption> {
    let raw = local_ip_address::list_afinet_netifas().unwrap_or_default();
    let default_ip = local_ip_address::local_ip().ok();
    rank_lan_ips(raw, default_ip)
}

pub fn generate_ephemeral_keypair() -> Result<(StaticSecret, PublicKey, String), String> {
    let mut sk_bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *sk_bytes)
        .map_err(|_| "Gagal menghasilkan kunci acak X25519 dari sistem operasi.".to_string())?;
    let sk = StaticSecret::from(*sk_bytes);
    let pk = PublicKey::from(&sk);
    let pk_b64 = URL_SAFE_NO_PAD.encode(pk.as_bytes());
    Ok((sk, pk, pk_b64))
}

pub fn decrypt_assessment_packet(
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    envelope: &EncryptedEnvelope,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let epk_bytes = URL_SAFE_NO_PAD
        .decode(envelope.epk.trim())
        .map_err(|_| "Format kunci publik klien (epk) tidak valid.".to_string())?;
    let epk_arr: [u8; 32] = epk_bytes
        .try_into()
        .map_err(|_| "Panjang epk harus 32 byte.".to_string())?;

    let nonce_bytes = URL_SAFE_NO_PAD
        .decode(envelope.nonce.trim())
        .map_err(|_| "Format nonce tidak valid.".to_string())?;
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| "Panjang nonce harus 12 byte.".to_string())?;

    let ct_bytes = URL_SAFE_NO_PAD
        .decode(envelope.ciphertext.trim())
        .map_err(|_| "Format ciphertext tidak valid.".to_string())?;
    if ct_bytes.len() < 16 {
        return Err("Ciphertext terlalu pendek atau rusak.".to_string());
    }

    let client_pk = PublicKey::from(epk_arr);
    let shared = Zeroizing::new(server_sk.diffie_hellman(&client_pk).to_bytes());
    if shared.iter().all(|&b| b == 0) {
        return Err("Pertukaran kunci X25519 ditolak.".to_string());
    }

    let mut aead_key = Zeroizing::new([0u8; 32]);
    let hk = Hkdf::<Sha256>::new(Some(&nonce_arr), &*shared);
    hk.expand(ASSESSMENT_HKDF_INFO, &mut *aead_key)
        .map_err(|_| "Gagal menurunkan kunci simetris HKDF-SHA256.".to_string())?;

    let mut aad = [0u8; 64];
    aad[..32].copy_from_slice(client_pk.as_bytes());
    aad[32..].copy_from_slice(server_pk.as_bytes());

    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*aead_key));
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_arr),
            Payload {
                msg: &ct_bytes,
                aad: &aad,
            },
        )
        .map_err(|_| "Verifikasi tag atau dekripsi paket jawaban gagal.".to_string())?;

    Ok(Zeroizing::new(plaintext))
}

fn query_active_students(
    conn: &Connection,
    target_class: &str,
) -> Result<(Vec<String>, Vec<PortalStudentDto>), String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, full_name, class_name FROM students WHERE status = 'Aktif' ORDER BY class_name ASC, full_name ASC;",
        )
        .map_err(|_| "Gagal membaca daftar siswa aktif.".to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok(PortalStudentDto {
                id: row.get(0)?,
                name: row.get(1)?,
                class_name: row.get(2)?,
            })
        })
        .map_err(|_| "Gagal memuat data siswa.".to_string())?;

    let mut students = Vec::new();
    let mut classes_set = HashSet::new();
    let mut classes = Vec::new();
    for item in rows {
        let st = item.map_err(|_| "Gagal membaca baris siswa.".to_string())?;
        if !target_class.is_empty() && st.class_name != target_class {
            continue;
        }
        if classes_set.insert(st.class_name.clone()) {
            classes.push(st.class_name.clone());
        }
        students.push(st);
    }

    Ok((classes, students))
}

fn parse_vak_choice_or_score(val: &JsonValue, is_abc: bool) -> Result<(&'static str, i64), String> {
    if is_abc {
        if let Some(s) = val.as_str() {
            return match s.trim().to_ascii_uppercase().as_str() {
                "A" | "V" | "0" => Ok(("Visual", 1)),
                "B" | "1" => Ok(("Auditori", 1)),
                "C" | "K" | "2" => Ok(("Kinestetik", 1)),
                _ => Err("Pilihan VAK A/B/C tidak valid.".to_string()),
            };
        }
        if let Some(n) = val.as_i64() {
            return match n {
                0 => Ok(("Visual", 1)),
                1 => Ok(("Auditori", 1)),
                2 => Ok(("Kinestetik", 1)),
                _ => Err("Pilihan VAK A/B/C harus 0, 1, atau 2.".to_string()),
            };
        }
        return Err("Format jawaban VAK tidak valid.".to_string());
    }
    let n = val
        .as_i64()
        .ok_or_else(|| "Nilai skala VAK harus berupa angka.".to_string())?;
    if !(0..=5).contains(&n) {
        return Err("Nilai skala VAK harus di antara 0 sampai 5.".to_string());
    }
    Ok(("", n))
}

fn parse_riasec_value(val: &JsonValue, max_val: i64) -> Result<i64, String> {
    let n = if let Some(s) = val.as_str() {
        match s.trim().to_ascii_uppercase().as_str() {
            "YA" | "Y" | "1" => 1,
            "TIDAK" | "T" | "0" => 0,
            other => other
                .parse::<i64>()
                .map_err(|_| "Nilai RIASEC harus angka valid.".to_string())?,
        }
    } else {
        val.as_i64()
            .ok_or_else(|| "Nilai skala RIASEC harus angka.".to_string())?
    };
    if n < 0 || n > max_val {
        return Err(format!("Nilai skala RIASEC harus di antara 0 sampai {max_val}."));
    }
    Ok(n)
}

fn parse_aum_scale_value(val: &JsonValue) -> Result<i64, String> {
    if let Some(s) = val.as_str() {
        return match s.trim().to_ascii_uppercase().as_str() {
            "J" | "0" => Ok(0),
            "K" | "1" => Ok(1),
            "S" | "2" => Ok(2),
            "U" | "3" => Ok(3),
            "SL" | "4" => Ok(4),
            _ => Err("Pilihan AUM PTSDL harus salah satu dari J, K, S, U, atau SL.".to_string()),
        };
    }
    let n = val
        .as_i64()
        .ok_or_else(|| "Nilai skala AUM PTSDL tidak valid.".to_string())?;
    if !(0..=4).contains(&n) {
        return Err("Nilai skala AUM PTSDL harus di antara 0 (J) sampai 4 (SL).".to_string());
    }
    Ok(n)
}

fn save_decrypted_submission(
    conn: &Connection,
    session: &StartLanSessionInput,
    sub: DecryptedSubmission,
) -> Result<String, String> {
    if sub.assessment_type != session.assessment_type {
        return Err("Jenis asesmen pada jawaban tidak sesuai dengan sesi aktif.".to_string());
    }

    let (student_name, student_class): (String, String) = conn
        .query_row(
            "SELECT full_name, class_name FROM students WHERE id = ?1 AND status = 'Aktif' LIMIT 1;",
            params![sub.student_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "Siswa tidak ditemukan atau statusnya tidak aktif.".to_string())?;

    if !session.target_class.is_empty() && student_class != session.target_class {
        return Err("Siswa tidak termasuk kelas sasaran sesi asesmen ini.".to_string());
    }

    let valid_q_map: HashMap<&str, &LanQuestion> = session
        .questions
        .iter()
        .map(|q| (q.id.as_str(), q))
        .collect();

    match session.assessment_type.as_str() {
        "AKPD" => {
            let mut seen = HashSet::new();
            let mut valid_ids = Vec::new();
            let (mut pribadi, mut sosial, mut belajar, mut karier) = (0i64, 0i64, 0i64, 0i64);
            for raw_id in sub.checked_ids {
                if let Some(q) = valid_q_map.get(raw_id.as_str())
                    && seen.insert(q.id.clone())
                {
                    valid_ids.push(q.id.clone());
                    match q.category_tag.as_str() {
                        "Pribadi" => pribadi += 1,
                        "Sosial" => sosial += 1,
                        "Belajar" => belajar += 1,
                        "Karier" | "Karir" => karier += 1,
                        _ => {}
                    }
                }
            }
            let answers_json =
                serde_json::to_string(&valid_ids).map_err(|_| "Gagal menyusun JSON AKPD.")?;
            conn.execute(
                "INSERT INTO akpd_responses (
                    academic_year, student_id, package_key, answers_json,
                    score_pribadi, score_sosial, score_belajar, score_karier, submitted_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now'))
                 ON CONFLICT(academic_year, student_id) DO UPDATE SET
                    package_key = excluded.package_key,
                    answers_json = excluded.answers_json,
                    score_pribadi = excluded.score_pribadi,
                    score_sosial = excluded.score_sosial,
                    score_belajar = excluded.score_belajar,
                    score_karier = excluded.score_karier,
                    submitted_at = datetime('now');",
                params![
                    session.academic_year,
                    sub.student_id,
                    session.package_key,
                    answers_json,
                    pribadi,
                    sosial,
                    belajar,
                    karier
                ],
            )
            .map_err(|_| "Gagal menyimpan hasil AKPD ke database SQLCipher.".to_string())?;
        }
        "SOSIOMETRI" => {
            let soc = session
                .sociometry
                .as_ref()
                .ok_or_else(|| "Konfigurasi sesi Sosiometri tidak tersedia.".to_string())?;
            if session.target_class.trim().is_empty() {
                return Err("Sesi Sosiometri harus terkunci pada satu kelas.".to_string());
            }

            let mut stmt = conn
                .prepare("SELECT id FROM students WHERE status = 'Aktif' AND class_name = ?1;")
                .map_err(|_| "Gagal memuat daftar teman sekelas.".to_string())?;
            let class_ids: HashSet<i64> = stmt
                .query_map([&session.target_class], |r| r.get::<_, i64>(0))
                .map_err(|_| "Gagal membaca daftar teman sekelas.".to_string())?
                .filter_map(Result::ok)
                .collect();

            if sub.chosen_ids.is_empty() {
                return Err("Pilih minimal 1 teman sekelas pada pilihan positif.".to_string());
            }
            if sub.chosen_ids.len() > soc.max_choices {
                return Err(format!("Pilihan positif maksimal {} siswa.", soc.max_choices));
            }
            if !soc.negative_enabled && !sub.rejected_ids.is_empty() {
                return Err("Pilihan negatif sedang dinonaktifkan oleh Guru BK.".to_string());
            }
            if sub.rejected_ids.len() > soc.max_negative {
                return Err(format!("Pilihan negatif maksimal {} siswa.", soc.max_negative));
            }

            let mut pos_seen = HashSet::new();
            for &id in &sub.chosen_ids {
                if id == sub.student_id {
                    return Err("Tidak diperbolehkan memilih diri sendiri.".to_string());
                }
                if !class_ids.contains(&id) {
                    return Err("Teman yang dipilih harus berada di kelas yang sama.".to_string());
                }
                if !pos_seen.insert(id) {
                    return Err("Pilihan teman positif tidak boleh ganda.".to_string());
                }
            }

            let mut neg_seen = HashSet::new();
            for &id in &sub.rejected_ids {
                if id == sub.student_id {
                    return Err("Tidak diperbolehkan memilih diri sendiri.".to_string());
                }
                if !class_ids.contains(&id) {
                    return Err("Teman yang dipilih harus berada di kelas yang sama.".to_string());
                }
                if !neg_seen.insert(id) {
                    return Err("Pilihan teman negatif tidak boleh ganda.".to_string());
                }
                if pos_seen.contains(&id) {
                    return Err("Siswa yang sama tidak boleh berada pada pilihan positif dan negatif.".to_string());
                }
            }

            let (existing_json, db_class): (String, String) = conn
                .query_row(
                    "SELECT choices_json, class_name FROM sociometry_sessions WHERE id = ?1 LIMIT 1;",
                    params![soc.session_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| "Sesi sosiometri tidak ditemukan di database.".to_string())?;
            if db_class != session.target_class {
                return Err("Kelas sesi sosiometri tidak cocok.".to_string());
            }

            let mut entries: Vec<JsonValue> =
                serde_json::from_str(&existing_json).unwrap_or_default();
            entries.retain(|item| item.get("studentId").and_then(JsonValue::as_i64) != Some(sub.student_id));
            entries.push(json!({
                "studentId": sub.student_id,
                "chosenIds": sub.chosen_ids,
                "rejectedIds": if soc.negative_enabled { sub.rejected_ids } else { Vec::<i64>::new() },
                "positiveReason": sub.positive_reason.trim(),
                "negativeReason": if soc.negative_enabled { sub.negative_reason.trim() } else { "" },
            }));
            let updated_json =
                serde_json::to_string(&entries).map_err(|_| "Gagal menyusun pilihan sosiometri.")?;
            conn.execute(
                "UPDATE sociometry_sessions SET choices_json = ?1 WHERE id = ?2;",
                params![updated_json, soc.session_id],
            )
            .map_err(|_| "Gagal menyimpan pilihan sosiometri ke database.".to_string())?;
        }
        "VAK" => {
            let mut scores: HashMap<&str, i64> =
                HashMap::from([("Visual", 0), ("Auditori", 0), ("Kinestetik", 0)]);
            let session_abc = session.scale_mode.eq_ignore_ascii_case("ABC");
            for q in &session.questions {
                let Some(val) = sub.scale_answers.get(&q.id) else {
                    continue;
                };
                let is_abc = session_abc || q.category_tag.eq_ignore_ascii_case("ABC");
                let (style_override, points) = parse_vak_choice_or_score(val, is_abc)?;
                let target_style = if is_abc { style_override } else { q.category_tag.as_str() };
                if let Some(slot) = scores.get_mut(target_style) {
                    *slot += points;
                }
            }
            let order = ["Visual", "Auditori", "Kinestetik"];
            let mut pairs: Vec<(&str, i64)> = order.iter().map(|&k| (k, scores[k])).collect();
            pairs.sort_by_key(|a| std::cmp::Reverse(a.1));
            let top = pairs[0].1;
            let dominants: Vec<&str> = pairs
                .iter()
                .filter(|(_, s)| *s == top)
                .map(|(k, _)| *k)
                .collect();
            let summary = if top == 0 {
                "Belum ada preferensi menonjol".to_string()
            } else if dominants.len() > 1 {
                format!("Kombinasi {}", dominants.join(" & "))
            } else {
                format!("Dominan {}", dominants[0])
            };
            let recommendation = dominants
                .iter()
                .filter_map(|d| session.vak_recommendations.get(*d).map(|r| format!("{d}: {r}")))
                .collect::<Vec<_>>()
                .join(" ");
            let detail_json = serde_json::to_string(&json!({
                "scores": {
                    "Visual": scores["Visual"],
                    "Auditori": scores["Auditori"],
                    "Kinestetik": scores["Kinestetik"],
                },
                "dominants": dominants,
                "summary": summary,
                "recommendation": recommendation,
            }))
            .map_err(|_| "Gagal menyusun detail VAK.")?;

            conn.execute(
                "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json)
                 VALUES (?1, 'VAK', ?2, ?3);",
                params![sub.student_id, summary, detail_json],
            )
            .map_err(|_| "Gagal menyimpan hasil VAK ke database.".to_string())?;
        }
        "RIASEC" => {
            let codes = ["R", "I", "A", "S", "E", "C"];
            let max_val = if session.scale_mode.eq_ignore_ascii_case("LIKERT_5") {
                5
            } else if session.scale_mode.eq_ignore_ascii_case("YN") {
                1
            } else {
                2
            };
            let mut scores: HashMap<&str, i64> = codes.iter().map(|&c| (c, 0)).collect();
            for q in &session.questions {
                let Some(raw) = sub.scale_answers.get(&q.id) else {
                    continue;
                };
                let val = parse_riasec_value(raw, max_val)?;
                if let Some(slot) = scores.get_mut(q.category_tag.as_str()) {
                    *slot += val;
                }
            }
            let mut ranked: Vec<(&str, i64)> = codes.iter().map(|&c| (c, scores[c])).collect();
            ranked.sort_by_key(|a| std::cmp::Reverse(a.1));
            let holland_code: String = ranked.iter().take(3).map(|(c, _)| *c).collect();
            let top_info = session.riasec_career_map.get(ranked[0].0);
            let top_title = top_info.map_or(ranked[0].0, |i| i.title.as_str());
            let summary = format!("Kode Holland {holland_code} ({top_title})");
            let ranked_json: Vec<JsonValue> = ranked
                .iter()
                .map(|(code, score)| {
                    let info = session.riasec_career_map.get(*code);
                    json!({
                        "code": code,
                        "score": score,
                        "title": info.map_or(*code, |i| i.title.as_str()),
                        "majors": info.map_or("", |i| i.majors.as_str()),
                    })
                })
                .collect();
            let detail_json = serde_json::to_string(&json!({
                "scores": scores,
                "ranked": ranked_json,
                "hollandCode": holland_code,
                "summary": summary,
            }))
            .map_err(|_| "Gagal menyusun detail RIASEC.")?;

            conn.execute(
                "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json)
                 VALUES (?1, 'RIASEC', ?2, ?3);",
                params![sub.student_id, summary, detail_json],
            )
            .map_err(|_| "Gagal menyimpan hasil RIASEC ke database.".to_string())?;
        }
        "DCM" => {
            let checked_set: HashSet<String> = sub
                .checked_ids
                .into_iter()
                .filter(|id| valid_q_map.contains_key(id.as_str()))
                .collect();
            let mut group_order = Vec::new();
            let mut groups: HashMap<&str, (usize, usize)> = HashMap::new();
            for q in &session.questions {
                let entry = groups.entry(q.domain.as_str()).or_insert_with(|| {
                    group_order.push(q.domain.as_str());
                    (0, 0)
                });
                entry.0 += 1;
                if checked_set.contains(&q.id) {
                    entry.1 += 1;
                }
            }
            let mut breakdown: Vec<(&str, usize, usize, i64)> = group_order
                .into_iter()
                .map(|domain| {
                    let (total, checked) = groups[domain];
                    let pct = if total > 0 {
                        ((checked as f64 / total as f64) * 100.0).round() as i64
                    } else {
                        0
                    };
                    (domain, checked, total, pct)
                })
                .collect();
            breakdown.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| b.1.cmp(&a.1)));

            let focus: Vec<&str> = breakdown
                .iter()
                .filter(|(_, checked, _, _)| *checked > 0)
                .take(2)
                .map(|(d, _, _, _)| *d)
                .collect();
            let total_items = session.questions.len();
            let total_checked = checked_set.len();
            let summary = if focus.is_empty() {
                format!("0/{total_items} butir masalah (Kondisi stabil)")
            } else {
                format!("{total_checked}/{total_items} butir — Fokus: {}", focus.join(", "))
            };
            let breakdown_json: Vec<JsonValue> = breakdown
                .iter()
                .map(|(domain, checked, total, pct)| {
                    json!({
                        "domain": domain,
                        "checked": checked,
                        "total": total,
                        "percentage": pct,
                    })
                })
                .collect();
            let detail_json = serde_json::to_string(&json!({
                "totalChecked": total_checked,
                "totalItems": total_items,
                "breakdown": breakdown_json,
                "summary": summary,
            }))
            .map_err(|_| "Gagal menyusun detail DCM.")?;

            conn.execute(
                "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json)
                 VALUES (?1, 'DCM', ?2, ?3);",
                params![sub.student_id, summary, detail_json],
            )
            .map_err(|_| "Gagal menyimpan hasil DCM ke database.".to_string())?;
        }
        "AUM_PTSDL" => {
            let domain_meta = [
                ("P", "Prasyarat Penguasaan Materi (P)"),
                ("T", "Keterampilan Belajar (T)"),
                ("S", "Sarana Belajar (S)"),
                ("D", "Diri Pribadi (D)"),
                ("L", "Lingkungan Belajar & Sosio-Emosional (L)"),
            ];
            let mut stats: HashMap<&str, (i64, i64, usize)> = domain_meta
                .iter()
                .map(|&(code, _)| (code, (0, 0, 0)))
                .collect();

            for q in &session.questions {
                let Some(slot) = stats.get_mut(q.category_tag.as_str()) else {
                    continue;
                };
                slot.2 += 1;
                slot.1 += 4;
                if let Some(raw_val) = sub.scale_answers.get(&q.id) {
                    let mut val = parse_aum_scale_value(raw_val)?;
                    if q.scoring_direction.eq_ignore_ascii_case("negatif") {
                        val = 4 - val;
                    }
                    slot.0 += val;
                }
            }

            let mut total_score = 0i64;
            let mut max_total_score = 0i64;
            let mut domain_rows: Vec<(&str, &str, i64, i64, usize, i64)> = Vec::new();
            for &(code, label) in &domain_meta {
                let (score, max_score, count) = stats[code];
                total_score += score;
                max_total_score += max_score;
                let pct = if max_score > 0 {
                    ((score as f64 / max_score as f64) * 100.0).round() as i64
                } else {
                    0
                };
                domain_rows.push((code, label, score, max_score, count, pct));
            }
            let overall_pct = if max_total_score > 0 {
                ((total_score as f64 / max_total_score as f64) * 100.0).round() as i64
            } else {
                0
            };
            let priority = domain_rows
                .iter()
                .filter(|r| r.4 > 0)
                .min_by_key(|r| r.5)
                .map(|r| format!("{} ({}%)", r.0, r.5))
                .unwrap_or_else(|| "-".to_string());
            let summary = format!(
                "Skor Mutu Belajar {overall_pct}% ({total_score}/{max_total_score}) — Prioritas Pembinaan: {priority}"
            );
            let clean_open: Vec<String> = sub.open_answers.into_iter().map(|s| s.trim().to_string()).collect();
            let detail_json = serde_json::to_string(&json!({
                "domains": domain_rows.iter().map(|(c, l, sc, mx, cnt, pct)| json!({
                    "code": c,
                    "label": l,
                    "score": sc,
                    "maxScore": mx,
                    "itemCount": cnt,
                    "percentage": pct,
                })).collect::<Vec<_>>(),
                "totalScore": total_score,
                "maxTotalScore": max_total_score,
                "overallPercentage": overall_pct,
                "openAnswers": clean_open,
                "summary": summary,
            }))
            .map_err(|_| "Gagal menyusun detail AUM PTSDL.")?;

            conn.execute(
                "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json)
                 VALUES (?1, 'AUM_PTSDL', ?2, ?3);",
                params![sub.student_id, summary, detail_json],
            )
            .map_err(|_| "Gagal menyimpan hasil AUM PTSDL ke database.".to_string())?;
        }
        _ => return Err("Jenis asesmen sesi tidak dikenali.".to_string()),
    }

    Ok(student_name)
}

pub fn process_encrypted_submission_bytes(
    body: &[u8],
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    session: &StartLanSessionInput,
    conn_arc: &Mutex<Option<Connection>>,
) -> Result<(i64, String), (u16, String)> {
    let envelope: EncryptedEnvelope = serde_json::from_slice(body).map_err(|_| {
        (
            400u16,
            "Pengiriman plain-text atau format JSON salah ditolak. Sesi mewajibkan paket terenkripsi { epk, nonce, ciphertext }."
                .to_string(),
        )
    })?;

    if envelope.epk.trim().is_empty()
        || envelope.nonce.trim().is_empty()
        || envelope.ciphertext.trim().is_empty()
    {
        return Err((
            400,
            "Pengiriman plain-text ditolak. Field epk, nonce, dan ciphertext wajib terisi."
                .to_string(),
        ));
    }

    let plaintext = decrypt_assessment_packet(server_sk, server_pk, &envelope)
        .map_err(|msg| (400u16, msg))?;

    let sub: DecryptedSubmission = serde_json::from_slice(&plaintext).map_err(|_| {
        (
            400u16,
            "Payload terdekripsi bukan JSON asesmen yang valid.".to_string(),
        )
    })?;
    let student_id = sub.student_id;

    let guard = conn_arc
        .lock()
        .map_err(|_| (500u16, "Kunci database internal sedang sibuk.".to_string()))?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| (503u16, "Brankas database sedang terkunci.".to_string()))?;

    let student_name = save_decrypted_submission(conn, session, sub)
        .map_err(|msg| (400u16, msg))?;

    Ok((student_id, student_name))
}

fn build_json_response(status_code: u16, value: &JsonValue) -> Response<std::io::Cursor<Vec<u8>>> {
    let payload = value.to_string();
    let mut resp = Response::from_string(payload).with_status_code(StatusCode(status_code));
    if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..]) {
        resp.add_header(h);
    }
    if let Ok(h) = Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]) {
        resp.add_header(h);
    }
    resp
}

fn handle_request(
    mut req: Request,
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    session: &StartLanSessionInput,
    conn_arc: &Arc<Mutex<Option<Connection>>>,
    submission_count: &Arc<AtomicUsize>,
    on_submit: Option<&SubmitCallback>,
) {
    let path = req.url().split('?').next().unwrap_or("/");
    let method = req.method().clone();

    match (method, path) {
        (Method::Get, "/" | "/assess" | "/assess/") => {
            let mut resp = Response::from_string(STUDENT_PORTAL_HTML);
            if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]) {
                resp.add_header(h);
            }
            if let Ok(h) = Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]) {
                resp.add_header(h);
            }
            let _ = req.respond(resp);
        }
        (Method::Get, "/api/session") => {
            let guard = match conn_arc.lock() {
                Ok(g) => g,
                Err(_) => {
                    let _ = req.respond(build_json_response(
                        500,
                        &json!({ "error": "Database sedang tidak tersedia." }),
                    ));
                    return;
                }
            };
            let Some(conn) = guard.as_ref() else {
                let _ = req.respond(build_json_response(
                    503,
                    &json!({ "error": "Brankas database sedang terkunci." }),
                ));
                return;
            };
            let (classes, students) = match query_active_students(conn, &session.target_class) {
                Ok(res) => res,
                Err(msg) => {
                    let _ = req.respond(build_json_response(500, &json!({ "error": msg })));
                    return;
                }
            };
            drop(guard);

            let dto = PortalSessionResponse {
                school_name: session.school_name.clone(),
                academic_year: session.academic_year.clone(),
                assessment_type: session.assessment_type.clone(),
                title: session.title.clone(),
                target_class: session.target_class.clone(),
                instrument_mode: session.instrument_mode.clone(),
                scale_mode: session.scale_mode.clone(),
                open_questions: session.open_questions.clone(),
                sociometry: session.sociometry.clone(),
                questions: session
                    .questions
                    .iter()
                    .map(|q| PortalQuestionDto {
                        id: q.id.clone(),
                        domain: q.domain.clone(),
                        number: q.number,
                        statement: q.statement.clone(),
                        category_tag: q.category_tag.clone(),
                        option_a: q.option_a.clone(),
                        option_b: q.option_b.clone(),
                        option_c: q.option_c.clone(),
                    })
                    .collect(),
                classes,
                students,
            };
            let _ = req.respond(build_json_response(
                200,
                &serde_json::to_value(dto).unwrap_or_else(|_| json!({})),
            ));
        }
        (Method::Post, "/api/submit") => {
            let mut body = Vec::new();
            if req
                .as_reader()
                .take(MAX_SUBMIT_BODY_BYTES as u64 + 1)
                .read_to_end(&mut body)
                .is_err()
            {
                let _ = req.respond(build_json_response(
                    400,
                    &json!({ "ok": false, "error": "Gagal membaca isi permintaan." }),
                ));
                return;
            }
            if body.len() > MAX_SUBMIT_BODY_BYTES {
                let _ = req.respond(build_json_response(
                    413,
                    &json!({ "ok": false, "error": "Ukuran payload melebihi batas maksimum." }),
                ));
                return;
            }

            match process_encrypted_submission_bytes(
                &body,
                server_sk,
                server_pk,
                session,
                conn_arc,
            ) {
                Ok((student_id, student_name)) => {
                    let count = submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                    if let Some(cb) = on_submit {
                        cb(LanSubmissionEvent {
                            assessment_type: session.assessment_type.clone(),
                            student_id,
                            student_name: student_name.clone(),
                            submission_count: count,
                        });
                    }
                    let _ = req.respond(build_json_response(
                        200,
                        &json!({
                            "ok": true,
                            "message": format!("Terima kasih {student_name}, jawaban terenkripsi berhasil disimpan."),
                        }),
                    ));
                }
                Err((status, msg)) => {
                    let _ = req.respond(build_json_response(
                        status,
                        &json!({ "ok": false, "error": msg }),
                    ));
                }
            }
        }
        _ => {
            let _ = req.respond(build_json_response(
                404,
                &json!({ "error": "Rute tidak ditemukan." }),
            ));
        }
    }
}

fn spawn_lan_server_inner(
    session: StartLanSessionInput,
    conn_arc: Arc<Mutex<Option<Connection>>>,
    on_submit: Option<SubmitCallback>,
) -> Result<RunningServer, String> {
    if !matches!(
        session.assessment_type.as_str(),
        "AKPD" | "SOSIOMETRI" | "VAK" | "RIASEC" | "DCM" | "AUM_PTSDL"
    ) {
        return Err("Jenis instrumen tidak didukung untuk sesi QR.".to_string());
    }
    if session.assessment_type == "SOSIOMETRI" {
        if session.sociometry.is_none() || session.target_class.trim().is_empty() {
            return Err("Sesi Sosiometri mewajibkan kelas sasaran dan konfigurasi sesi.".to_string());
        }
    } else if session.questions.is_empty() {
        return Err("Daftar butir soal atau konfigurasi LJD tidak boleh kosong.".to_string());
    }
    {
        let guard = conn_arc
            .lock()
            .map_err(|_| "Kunci database internal sedang tidak tersedia.".to_string())?;
        if guard.is_none() {
            return Err("Buka kunci database terlebih dahulu sebelum menyalakan server.".to_string());
        }
    }

    let (server_sk, server_pk, server_pk_b64) = generate_ephemeral_keypair()?;
    let server = Server::http(format!("0.0.0.0:{PREFERRED_PORT}"))
        .or_else(|_| Server::http("0.0.0.0:0"))
        .map_err(|err| format!("Gagal menyalakan server HTTP lokal: {err}"))?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|addr| addr.port())
        .ok_or_else(|| "Gagal membaca port server HTTP lokal.".to_string())?;

    let ips = detect_lan_ips();
    let server = Arc::new(server);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let submission_count = Arc::new(AtomicUsize::new(0));

    let worker_server = Arc::clone(&server);
    let worker_stop = Arc::clone(&stop_flag);
    let worker_count = Arc::clone(&submission_count);
    let worker_session = session.clone();

    let worker = thread::spawn(move || {
        // Kunci privat server_sk hidup eksklusif di RAM thread ini dan di-zeroize otomatis saat thread berhenti.
        for req in worker_server.incoming_requests() {
            if worker_stop.load(Ordering::SeqCst) {
                break;
            }
            handle_request(
                req,
                &server_sk,
                &server_pk,
                &worker_session,
                &conn_arc,
                &worker_count,
                on_submit.as_ref(),
            );
        }
    });

    Ok(RunningServer {
        port,
        server_pk: server_pk_b64,
        session_meta: session,
        ips,
        stop_flag,
        submission_count,
        server,
        worker: Some(worker),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DbPaths, setup_pin_with_paths};
    use std::fs;
    use std::path::PathBuf;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_lan_test_{label}_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let dir = std::env::temp_dir().join(unique);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn client_encrypt_for_test(
        payload: &JsonValue,
        server_pk: &PublicKey,
        client_seed: [u8; 32],
        nonce_bytes: [u8; 12],
    ) -> EncryptedEnvelope {
        let client_sk = StaticSecret::from(client_seed);
        let client_pk = PublicKey::from(&client_sk);
        let shared = client_sk.diffie_hellman(server_pk);
        let mut aead_key = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&nonce_bytes), shared.as_bytes())
            .expand(ASSESSMENT_HKDF_INFO, &mut aead_key)
            .unwrap();
        let mut aad = [0u8; 64];
        aad[..32].copy_from_slice(client_pk.as_bytes());
        aad[32..].copy_from_slice(server_pk.as_bytes());
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&aead_key));
        let pt = serde_json::to_vec(payload).unwrap();
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), Payload { msg: &pt, aad: &aad })
            .unwrap();
        EncryptedEnvelope {
            epk: URL_SAFE_NO_PAD.encode(client_pk.as_bytes()),
            nonce: URL_SAFE_NO_PAD.encode(nonce_bytes),
            ciphertext: URL_SAFE_NO_PAD.encode(ct),
        }
    }

    fn sample_akpd_session() -> StartLanSessionInput {
        StartLanSessionInput {
            assessment_type: "AKPD".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "AKPD Siswa".to_string(),
            target_class: "".to_string(),
            school_name: "SMA Negeri Uji".to_string(),
            package_key: "SMA-X".to_string(),
            instrument_mode: "FULL".to_string(),
            scale_mode: String::new(),
            open_questions: Vec::new(),
            sociometry: None,
            questions: vec![
                LanQuestion {
                    id: "AKPD-P01".to_string(),
                    domain: "Pribadi".to_string(),
                    number: 1,
                    statement: "Mudah cemas".to_string(),
                    category_tag: "Pribadi".to_string(),
                    scoring_direction: "positif".to_string(),
                    option_a: String::new(),
                    option_b: String::new(),
                    option_c: String::new(),
                },
                LanQuestion {
                    id: "AKPD-S01".to_string(),
                    domain: "Sosial".to_string(),
                    number: 2,
                    statement: "Kesulitan komunikasi".to_string(),
                    category_tag: "Sosial".to_string(),
                    scoring_direction: "positif".to_string(),
                    option_a: String::new(),
                    option_b: String::new(),
                    option_c: String::new(),
                },
            ],
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
        }
    }

    #[test]
    fn roundtrip_encrypt_decrypt_tamper_and_plaintext_rejection() {
        let dir = TempDirGuard::new("crypto");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Budi Santoso', 'X-A', 'Aktif');",
                [],
            )
            .unwrap();
        }
        let student_id: i64 = slot
            .as_ref()
            .unwrap()
            .query_row("SELECT id FROM students LIMIT 1;", [], |r| r.get(0))
            .unwrap();

        let conn_arc = Arc::new(Mutex::new(slot));
        let session = sample_akpd_session();
        let (server_sk, server_pk, _) = generate_ephemeral_keypair().unwrap();

        let payload = json!({
            "studentId": student_id,
            "assessmentType": "AKPD",
            "checkedIds": ["AKPD-P01", "AKPD-S01", "UNKNOWN-ID"],
        });
        let packet = client_encrypt_for_test(&payload, &server_pk, [9u8; 32], [3u8; 12]);

        // Plain-text JSON harus ditolak mentah-mentah.
        let plain_res = process_encrypted_submission_bytes(
            serde_json::to_vec(&payload).unwrap().as_slice(),
            &server_sk,
            &server_pk,
            &session,
            &conn_arc,
        );
        assert!(plain_res.is_err());

        // Ciphertext termanipulasi 1 karakter harus ditolak Poly1305.
        let mut tampered_ct = URL_SAFE_NO_PAD.decode(&packet.ciphertext).unwrap();
        tampered_ct[0] ^= 0xFF;
        let tampered_pkt = EncryptedEnvelope {
            epk: packet.epk.clone(),
            nonce: packet.nonce.clone(),
            ciphertext: URL_SAFE_NO_PAD.encode(tampered_ct),
        };
        assert!(
            decrypt_assessment_packet(&server_sk, &server_pk, &tampered_pkt).is_err()
        );

        // epk termanipulasi (AAD mismatch) harus ditolak.
        let bad_epk = URL_SAFE_NO_PAD.encode(PublicKey::from(&StaticSecret::from([4u8; 32])).as_bytes());
        let bad_epk_pkt = EncryptedEnvelope {
            epk: bad_epk,
            nonce: packet.nonce.clone(),
            ciphertext: packet.ciphertext.clone(),
        };
        assert!(decrypt_assessment_packet(&server_sk, &server_pk, &bad_epk_pkt).is_err());

        // Paket valid didekripsi dan tersimpan ke SQLCipher terenkripsi.
        let pkt_bytes = serde_json::to_vec(&json!({
            "epk": packet.epk,
            "nonce": packet.nonce,
            "ciphertext": packet.ciphertext,
        }))
        .unwrap();
        let (saved_id, saved_name) = process_encrypted_submission_bytes(
            &pkt_bytes,
            &server_sk,
            &server_pk,
            &session,
            &conn_arc,
        )
        .unwrap();
        assert_eq!(saved_id, student_id);
        assert_eq!(saved_name, "Budi Santoso");

        let guard = conn_arc.lock().unwrap();
        let (p_score, s_score, ans): (i64, i64, String) = guard
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT score_pribadi, score_sosial, answers_json FROM akpd_responses WHERE student_id = ?1;",
                [student_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(p_score, 1);
        assert_eq!(s_score, 1);
        assert_eq!(ans, r#"["AKPD-P01","AKPD-S01"]"#);
    }

    #[test]
    fn lan_ip_ranking_prioritizes_wifi_and_demotes_wsl_virtualbox() {
        let raw = vec![
            ("Loopback".to_string(), IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))),
            ("vEthernet (WSL)".to_string(), IpAddr::V4(Ipv4Addr::new(172, 24, 16, 1))),
            ("VirtualBox Host-Only Network".to_string(), IpAddr::V4(Ipv4Addr::new(192, 168, 56, 1))),
            ("Ethernet".to_string(), IpAddr::V4(Ipv4Addr::new(10, 0, 0, 15))),
            ("Wi-Fi".to_string(), IpAddr::V4(Ipv4Addr::new(192, 168, 1, 24))),
        ];
        let ranked = rank_lan_ips(raw, Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 24))));
        assert_eq!(ranked[0].ip, "192.168.1.24");
        assert!(ranked[0].recommended);
        assert!(!ranked[0].is_virtual);
        assert_eq!(ranked[1].ip, "10.0.0.15");
        assert!(!ranked[1].is_virtual);
        assert!(ranked[2].is_virtual);
        assert!(ranked[3].is_virtual);
    }

    #[test]
    fn embedded_portal_html_has_no_webcrypto_subtle() {
        assert!(!STUDENT_PORTAL_HTML.is_empty());
        assert!(!STUDENT_PORTAL_HTML.contains("crypto.subtle"));
    }

    #[test]
    fn decrypts_noble_js_cross_language_vector() {
        let server_sk = StaticSecret::from([7u8; 32]);
        let server_pk = PublicKey::from(&server_sk);
        assert_eq!(
            URL_SAFE_NO_PAD.encode(server_pk.as_bytes()),
            "E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20"
        );

        let js_packet = EncryptedEnvelope {
            epk: "c7LYt2qptTZgAyvI9di-46OuTjs6f9Sa3oH3NHo0qmg".to_string(),
            nonce: "FhYWFhYWFhYWFhYW".to_string(),
            ciphertext: "96eT1n1rj62vDmQDWH_HcVelfbJZ549nXIZGpeU-BuKqmW71rOtyDnO4bFNOoZDpadz7CtQPkK8SyItHhHzkFYfbEGmclBQfQUdlmG2_7ZoEBgyCYKsBmrry3gXH".to_string(),
        };

        let plaintext = decrypt_assessment_packet(&server_sk, &server_pk, &js_packet).unwrap();
        let decoded: DecryptedSubmission = serde_json::from_slice(&plaintext).unwrap();
        assert_eq!(decoded.student_id, 42);
        assert_eq!(decoded.assessment_type, "AKPD");
        assert_eq!(decoded.checked_ids, vec!["AKPD-P01", "AKPD-B02"]);
    }

    #[test]
    fn http_roundtrip_serves_portal_rejects_plaintext_and_saves_encrypted() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpStream;

        let dir = TempDirGuard::new("http");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();
        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Siti Aminah', 'X-B', 'Aktif');",
                [],
            )
            .unwrap();
        }
        let student_id: i64 = slot
            .as_ref()
            .unwrap()
            .query_row("SELECT id FROM students LIMIT 1;", [], |r| r.get(0))
            .unwrap();

        let conn_arc = Arc::new(Mutex::new(slot));
        let running = spawn_lan_server_inner(sample_akpd_session(), Arc::clone(&conn_arc), None).unwrap();
        let addr = format!("127.0.0.1:{}", running.port);

        let send_http = |raw_req: String| -> String {
            let mut stream = TcpStream::connect(&addr).unwrap();
            stream.write_all(raw_req.as_bytes()).unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).unwrap();
            resp
        };

        // 1. GET / mengembalikan halaman HTML portal
        let html_resp = send_http(format!(
            "GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
        ));
        assert!(html_resp.starts_with("HTTP/1.1 200"));
        assert!(html_resp.contains("Enkripsi E2E") || html_resp.contains("<div id=\"app\"></div>"));

        // 2. GET /api/session tidak membocorkan server_pk dan berisi daftar siswa
        let sess_resp = send_http(format!(
            "GET /api/session HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
        ));
        assert!(sess_resp.starts_with("HTTP/1.1 200"));
        assert!(sess_resp.contains("Siti Aminah"));
        assert!(!sess_resp.contains(&running.server_pk));

        // 3. POST /api/submit plain-text ditolak (400)
        let plain_body = r#"{"studentId":1,"assessmentType":"AKPD","checkedIds":["AKPD-P01"]}"#;
        let plain_resp = send_http(format!(
            "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            plain_body.len(),
            plain_body
        ));
        assert!(plain_resp.starts_with("HTTP/1.1 400"));

        // 4. POST /api/submit terenkripsi diterima (200)
        let pk_bytes: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&running.server_pk)
            .unwrap()
            .try_into()
            .unwrap();
        let server_pk = PublicKey::from(pk_bytes);
        let pkt = client_encrypt_for_test(
            &json!({
                "studentId": student_id,
                "assessmentType": "AKPD",
                "checkedIds": ["AKPD-P01"],
            }),
            &server_pk,
            [15u8; 32],
            [6u8; 12],
        );
        let enc_body = serde_json::to_string(&json!({
            "epk": pkt.epk,
            "nonce": pkt.nonce,
            "ciphertext": pkt.ciphertext,
        }))
        .unwrap();
        let enc_resp = send_http(format!(
            "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            enc_body.len(),
            enc_body
        ));
        assert!(enc_resp.starts_with("HTTP/1.1 200"));
        assert_eq!(running.submission_count.load(Ordering::SeqCst), 1);

        running.shutdown();
    }

    #[test]
    fn sociometry_e2ee_validates_illegal_choices_and_persists_valid() {
        let dir = TempDirGuard::new("soc_e2ee");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        let (s1, s2, s3, other_cls_id, soc_id): (i64, i64, i64, i64, i64) = {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Adi', 'X-A', 'Aktif');",
                [],
            ).unwrap();
            let s1 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Budi', 'X-A', 'Aktif');",
                [],
            ).unwrap();
            let s2 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Cici', 'X-A', 'Aktif');",
                [],
            ).unwrap();
            let s3 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Deni', 'X-B', 'Aktif');",
                [],
            ).unwrap();
            let other_cls_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO sociometry_sessions (academic_year, class_name, criteria_question, max_choices, negative_enabled, max_negative)
                 VALUES ('2026/2027', 'X-A', 'Teman diskusi', 2, 1, 1);",
                [],
            ).unwrap();
            let soc_id = conn.last_insert_rowid();
            (s1, s2, s3, other_cls_id, soc_id)
        };

        let conn_arc = Arc::new(Mutex::new(slot));
        let (server_sk, server_pk, _) = generate_ephemeral_keypair().unwrap();
        let session = StartLanSessionInput {
            assessment_type: "SOSIOMETRI".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "Sosiometri X-A".to_string(),
            target_class: "X-A".to_string(),
            school_name: "SMA Uji".to_string(),
            package_key: String::new(),
            instrument_mode: "FULL".to_string(),
            scale_mode: String::new(),
            open_questions: Vec::new(),
            sociometry: Some(SociometrySessionConfig {
                session_id: soc_id,
                criteria_question: "Teman diskusi".to_string(),
                max_choices: 2,
                negative_enabled: true,
                negative_criteria: "Kurang cocok".to_string(),
                max_negative: 1,
            }),
            questions: Vec::new(),
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
        };

        let send = |payload: JsonValue| {
            let pkt = client_encrypt_for_test(&payload, &server_pk, [21u8; 32], [8u8; 12]);
            let bytes = serde_json::to_vec(&json!({
                "epk": pkt.epk,
                "nonce": pkt.nonce,
                "ciphertext": pkt.ciphertext,
            })).unwrap();
            process_encrypted_submission_bytes(&bytes, &server_sk, &server_pk, &session, &conn_arc)
        };

        // Tolak pilih diri sendiri
        assert!(send(json!({
            "studentId": s1, "assessmentType": "SOSIOMETRI", "chosenIds": [s1]
        })).is_err());
        // Tolak duplikat
        assert!(send(json!({
            "studentId": s1, "assessmentType": "SOSIOMETRI", "chosenIds": [s2, s2]
        })).is_err());
        // Tolak beda kelas
        assert!(send(json!({
            "studentId": s1, "assessmentType": "SOSIOMETRI", "chosenIds": [other_cls_id]
        })).is_err());
        // Tolak tumpang tindih positif & negatif
        assert!(send(json!({
            "studentId": s1, "assessmentType": "SOSIOMETRI", "chosenIds": [s2], "rejectedIds": [s2]
        })).is_err());

        // Paket valid tersimpan
        assert!(send(json!({
            "studentId": s1,
            "assessmentType": "SOSIOMETRI",
            "chosenIds": [s2],
            "rejectedIds": [s3],
            "positiveReason": "Kompak",
            "negativeReason": "Pasif"
        })).is_ok());

        let guard = conn_arc.lock().unwrap();
        let saved: String = guard
            .as_ref()
            .unwrap()
            .query_row("SELECT choices_json FROM sociometry_sessions WHERE id = ?1;", [soc_id], |r| r.get(0))
            .unwrap();
        let parsed: Vec<JsonValue> = serde_json::from_str(&saved).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0]["studentId"], s1);
        assert_eq!(parsed[0]["chosenIds"][0], s2);
        assert_eq!(parsed[0]["rejectedIds"][0], s3);
    }

    #[test]
    fn byoi_ljd_vak_and_aum_ptsdl_direction_scoring_e2ee() {
        let dir = TempDirGuard::new("byoi_ljd");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        let student_id: i64 = {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (full_name, class_name, status) VALUES ('Rina Wati', 'XI-1', 'Aktif');",
                [],
            ).unwrap();
            conn.last_insert_rowid()
        };

        let conn_arc = Arc::new(Mutex::new(slot));
        let (server_sk, server_pk, _) = generate_ephemeral_keypair().unwrap();

        // 1. VAK LJD Mode ABC
        let vak_session = StartLanSessionInput {
            assessment_type: "VAK".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "VAK LJD".to_string(),
            target_class: "XI-1".to_string(),
            school_name: "SMA Uji".to_string(),
            package_key: String::new(),
            instrument_mode: "LJD".to_string(),
            scale_mode: "ABC".to_string(),
            open_questions: Vec::new(),
            sociometry: None,
            questions: vec![
                LanQuestion {
                    id: "V1".to_string(), domain: "VAK".to_string(), number: 1,
                    statement: String::new(), category_tag: "ABC".to_string(),
                    scoring_direction: "positif".to_string(),
                    option_a: String::new(), option_b: String::new(), option_c: String::new(),
                },
                LanQuestion {
                    id: "V2".to_string(), domain: "VAK".to_string(), number: 2,
                    statement: String::new(), category_tag: "ABC".to_string(),
                    scoring_direction: "positif".to_string(),
                    option_a: String::new(), option_b: String::new(), option_c: String::new(),
                },
            ],
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
        };
        let pkt = client_encrypt_for_test(
            &json!({ "studentId": student_id, "assessmentType": "VAK", "scaleAnswers": { "V1": "A", "V2": "A" } }),
            &server_pk, [31u8; 32], [4u8; 12],
        );
        let bytes = serde_json::to_vec(&json!({ "epk": pkt.epk, "nonce": pkt.nonce, "ciphertext": pkt.ciphertext })).unwrap();
        process_encrypted_submission_bytes(&bytes, &server_sk, &server_pk, &vak_session, &conn_arc).unwrap();

        // 2. AUM PTSDL positif/negatif + openAnswers
        let aum_session = StartLanSessionInput {
            assessment_type: "AUM_PTSDL".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "AUM PTSDL LJD".to_string(),
            target_class: "XI-1".to_string(),
            school_name: "SMA Uji".to_string(),
            package_key: String::new(),
            instrument_mode: "LJD".to_string(),
            scale_mode: "AUM_5".to_string(),
            open_questions: vec!["Kendala belajar".to_string()],
            sociometry: None,
            questions: vec![
                LanQuestion {
                    id: "A1".to_string(), domain: "P".to_string(), number: 1,
                    statement: String::new(), category_tag: "P".to_string(),
                    scoring_direction: "positif".to_string(),
                    option_a: String::new(), option_b: String::new(), option_c: String::new(),
                },
                LanQuestion {
                    id: "A2".to_string(), domain: "T".to_string(), number: 2,
                    statement: String::new(), category_tag: "T".to_string(),
                    scoring_direction: "negatif".to_string(),
                    option_a: String::new(), option_b: String::new(), option_c: String::new(),
                },
            ],
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
        };
        // A1 positif SL=4, A2 negatif J=0 -> reversed to 4 => total 8/8 = 100%
        let pkt_aum = client_encrypt_for_test(
            &json!({
                "studentId": student_id,
                "assessmentType": "AUM_PTSDL",
                "scaleAnswers": { "A1": "SL", "A2": "J" },
                "openAnswers": ["Sulit fokus sore hari"]
            }),
            &server_pk, [32u8; 32], [5u8; 12],
        );
        let bytes_aum = serde_json::to_vec(&json!({ "epk": pkt_aum.epk, "nonce": pkt_aum.nonce, "ciphertext": pkt_aum.ciphertext })).unwrap();
        process_encrypted_submission_bytes(&bytes_aum, &server_sk, &server_pk, &aum_session, &conn_arc).unwrap();

        let guard = conn_arc.lock().unwrap();
        let aum_summary: String = guard
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT result_summary FROM other_assessments WHERE student_id = ?1 AND assessment_type = 'AUM_PTSDL';",
                [student_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(aum_summary.contains("100% (8/8)"));
    }
}
