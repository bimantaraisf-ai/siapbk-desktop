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
    pub statement: String,
    pub category_tag: String,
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
    scale_answers: HashMap<String, i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PortalQuestionDto {
    id: String,
    domain: String,
    number: i64,
    statement: String,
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
                        "Karier" => karier += 1,
                        _ => {}
                    }
                }
            }
            let answers_json =
                serde_json::to_string(&valid_ids).map_err(|_| "Gagal menyusun JSON AKPD.")?;
            conn.execute(
                "INSERT INTO akpd_responses (
                    academic_year, student_id, answers_json,
                    score_pribadi, score_sosial, score_belajar, score_karier, submitted_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
                 ON CONFLICT(academic_year, student_id) DO UPDATE SET
                    answers_json = excluded.answers_json,
                    score_pribadi = excluded.score_pribadi,
                    score_sosial = excluded.score_sosial,
                    score_belajar = excluded.score_belajar,
                    score_karier = excluded.score_karier,
                    submitted_at = datetime('now');",
                params![
                    session.academic_year,
                    sub.student_id,
                    answers_json,
                    pribadi,
                    sosial,
                    belajar,
                    karier
                ],
            )
            .map_err(|_| "Gagal menyimpan hasil AKPD ke database SQLCipher.".to_string())?;
        }
        "VAK" => {
            let mut scores: HashMap<&str, i64> =
                HashMap::from([("Visual", 0), ("Auditori", 0), ("Kinestetik", 0)]);
            for q in &session.questions {
                let val = sub.scale_answers.get(&q.id).copied().unwrap_or(0);
                if !(0..=2).contains(&val) {
                    return Err("Nilai skala VAK harus di antara 0 sampai 2.".to_string());
                }
                if let Some(slot) = scores.get_mut(q.category_tag.as_str()) {
                    *slot += val;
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
            let mut scores: HashMap<&str, i64> = codes.iter().map(|&c| (c, 0)).collect();
            for q in &session.questions {
                let val = sub.scale_answers.get(&q.id).copied().unwrap_or(0);
                if !(0..=2).contains(&val) {
                    return Err("Nilai skala RIASEC harus di antara 0 sampai 2.".to_string());
                }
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
                questions: session
                    .questions
                    .iter()
                    .map(|q| PortalQuestionDto {
                        id: q.id.clone(),
                        domain: q.domain.clone(),
                        number: q.number,
                        statement: q.statement.clone(),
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
    if session.questions.is_empty() {
        return Err("Daftar butir soal asesmen tidak boleh kosong.".to_string());
    }
    if !matches!(
        session.assessment_type.as_str(),
        "AKPD" | "VAK" | "RIASEC" | "DCM"
    ) {
        return Err("Jenis instrumen tidak didukung untuk sesi QR.".to_string());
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
            questions: vec![
                LanQuestion {
                    id: "AKPD-P01".to_string(),
                    domain: "Pribadi".to_string(),
                    number: 1,
                    statement: "Mudah cemas".to_string(),
                    category_tag: "Pribadi".to_string(),
                },
                LanQuestion {
                    id: "AKPD-S01".to_string(),
                    domain: "Sosial".to_string(),
                    number: 2,
                    statement: "Kesulitan komunikasi".to_string(),
                    category_tag: "Sosial".to_string(),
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
}
