use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::{Aead as _, KeyInit as _, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use rightkit_db::rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest as _, Sha256};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

const STUDENT_PORTAL_HTML: &str = include_str!("student_portal.html");
const ASSESSMENT_HKDF_INFO: &[u8] = b"sigurubk-assessment-v1";
const SYNC_RESP_HKDF_INFO: &[u8] = b"sigurubk-sync-resp-v1";
const PREFERRED_PORT: u16 = 43780;
const SYNC_DISCOVERY_PORT: u16 = 43781;
const SYNC_DISCOVERY_MAGIC: &str = "SIGURUBK_DISCOVER_V1";
const MAX_SUBMIT_BODY_BYTES: usize = 256 * 1024;
const MAX_SYNC_BODY_BYTES: usize = 8 * 1024 * 1024;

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
    pub pairing_code: String,
    pub device_name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSyncHost {
    pub peer_url: String,
    pub device_name: String,
    pub school_name: String,
    pub matches_code: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncDiscoveryBeacon {
    proto: String,
    device_name: String,
    school_name: String,
    port: u16,
    server_pk: String,
    code_hash: String,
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
    nisn: String,
    nis: String,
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
    pairing_code: String,
    device_name: String,
    session_meta: StartLanSessionInput,
    ips: Vec<LanIpOption>,
    stop_flag: Arc<AtomicBool>,
    submission_count: Arc<AtomicUsize>,
    server: Arc<Server>,
    worker: Option<JoinHandle<()>>,
    discovery_worker: Option<JoinHandle<()>>,
}

impl RunningServer {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        self.server.unblock();
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.discovery_worker.take() {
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
            pairing_code: self.pairing_code.clone(),
            device_name: self.device_name.clone(),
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
                pairing_code: String::new(),
                device_name: resolve_device_name(),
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

fn make_aead_aad(client_pk_bytes: &[u8; 32], server_pk_bytes: &[u8; 32]) -> [u8; 64] {
    let mut aad = [0u8; 64];
    aad[..32].copy_from_slice(client_pk_bytes);
    aad[32..].copy_from_slice(server_pk_bytes);
    aad
}

fn aead_with_shared(
    sk: &StaticSecret,
    other_pk: &PublicKey,
    aad: &[u8; 64],
    nonce_arr: &[u8; 12],
    hkdf_info: &[u8],
    payload: &[u8],
    encrypt: bool,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let shared = Zeroizing::new(sk.diffie_hellman(other_pk).to_bytes());
    if shared.iter().all(|&b| b == 0) {
        return Err("Pertukaran kunci X25519 ditolak.".to_string());
    }

    let mut aead_key = Zeroizing::new([0u8; 32]);
    let hk = Hkdf::<Sha256>::new(Some(nonce_arr), &*shared);
    hk.expand(hkdf_info, &mut *aead_key)
        .map_err(|_| "Gagal menurunkan kunci simetris HKDF-SHA256.".to_string())?;

    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*aead_key));
    let out = if encrypt {
        cipher
            .encrypt(Nonce::from_slice(nonce_arr), Payload { msg: payload, aad })
            .map_err(|_| "Gagal mengenkripsi paket data.".to_string())?
    } else {
        cipher
            .decrypt(Nonce::from_slice(nonce_arr), Payload { msg: payload, aad })
            .map_err(|_| "Verifikasi tag atau dekripsi paket data gagal.".to_string())?
    };

    Ok(Zeroizing::new(out))
}

fn decode_nonce12(b64: &str) -> Result<[u8; 12], String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(b64.trim())
        .map_err(|_| "Format nonce tidak valid.".to_string())?;
    bytes
        .try_into()
        .map_err(|_| "Panjang nonce harus 12 byte.".to_string())
}

fn decode_pubkey32(b64: &str, label: &str) -> Result<[u8; 32], String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(b64.trim())
        .map_err(|_| format!("Format {label} tidak valid."))?;
    bytes
        .try_into()
        .map_err(|_| format!("Panjang {label} harus 32 byte."))
}

pub fn decrypt_assessment_packet(
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    envelope: &EncryptedEnvelope,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let epk_arr = decode_pubkey32(&envelope.epk, "kunci publik klien (epk)")?;
    let nonce_arr = decode_nonce12(&envelope.nonce)?;
    let ct_bytes = URL_SAFE_NO_PAD
        .decode(envelope.ciphertext.trim())
        .map_err(|_| "Format ciphertext tidak valid.".to_string())?;
    if ct_bytes.len() < 16 {
        return Err("Ciphertext terlalu pendek atau rusak.".to_string());
    }
    let client_pk = PublicKey::from(epk_arr);
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    aead_with_shared(
        server_sk,
        &client_pk,
        &aad,
        &nonce_arr,
        ASSESSMENT_HKDF_INFO,
        &ct_bytes,
        false,
    )
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncStudentDto {
    nisn: String,
    #[serde(default)]
    nis: String,
    full_name: String,
    gender: String,
    class_name: String,
    #[serde(default)]
    grade_level: String,
    #[serde(default)]
    cohort_year: String,
    #[serde(default)]
    birth_place_date: String,
    #[serde(default)]
    address: String,
    #[serde(default)]
    parent_name: String,
    #[serde(default)]
    parent_phone: String,
    #[serde(default)]
    family_condition: String,
    #[serde(default)]
    is_kip: i64,
    #[serde(default)]
    risk_flag: i64,
    #[serde(default)]
    status: String,
    #[serde(default)]
    intervention_status: String,
    #[serde(default)]
    intervention_updated_at: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    updated_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncAkpdDto {
    academic_year: String,
    student_key: String,
    #[serde(default)]
    package_key: String,
    answers_json: String,
    score_pribadi: i64,
    score_sosial: i64,
    score_belajar: i64,
    score_karier: i64,
    submitted_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncCounselingDto {
    student_key: String,
    session_date: String,
    session_number: i64,
    service_type: String,
    #[serde(default)]
    referral_source: String,
    #[serde(default)]
    symptoms: String,
    #[serde(default)]
    diagnosis: String,
    #[serde(default)]
    counseling_approach: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    follow_up_plan: String,
    #[serde(default)]
    next_session_date: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncBehaviorDto {
    student_key: String,
    log_date: String,
    category: String,
    description: String,
    points: i64,
    #[serde(default)]
    action_taken: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncHomeVisitDto {
    student_key: String,
    visit_date: String,
    #[serde(default)]
    attendees: String,
    #[serde(default)]
    family_condition: String,
    #[serde(default)]
    findings: String,
    #[serde(default)]
    agreement: String,
    #[serde(default)]
    photo_path: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncOtherAssessmentDto {
    student_key: String,
    assessment_type: String,
    result_summary: String,
    detail_json: String,
    taken_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncGeneratedLetterDto {
    letter_number: String,
    letter_type: String,
    #[serde(default)]
    student_key: Option<String>,
    issue_date: String,
    content_json: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncSociometryChoiceDto {
    student_key: String,
    #[serde(default)]
    chosen_keys: Vec<String>,
    #[serde(default)]
    rejected_keys: Vec<String>,
    #[serde(default)]
    positive_reason: String,
    #[serde(default)]
    negative_reason: String,
    #[serde(default)]
    submitted_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncSociometryDto {
    academic_year: String,
    class_name: String,
    criteria_question: String,
    max_choices: i64,
    #[serde(default = "default_equal_weighting")]
    weighting_mode: String,
    #[serde(default)]
    negative_enabled: i64,
    #[serde(default)]
    negative_criteria: String,
    #[serde(default = "default_one_i64")]
    max_negative: i64,
    #[serde(default)]
    choices: Vec<SyncSociometryChoiceDto>,
    #[serde(default)]
    created_at: String,
}

fn default_equal_weighting() -> String {
    "equal".to_string()
}

fn default_one_i64() -> i64 {
    1
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncStudentInboxDto {
    student_name: String,
    class_name: String,
    #[serde(default)]
    nisn: String,
    #[serde(default)]
    nis: String,
    category: String,
    message: String,
    #[serde(default = "default_medium_urgency")]
    urgency: String,
    #[serde(default)]
    contact: String,
    #[serde(default)]
    reported_at: String,
    #[serde(default)]
    preferred_time: String,
    status: String,
    #[serde(default)]
    created_at: String,
}

fn default_medium_urgency() -> String {
    "Sedang".to_string()
}

#[derive(Clone, Deserialize, Serialize)]
struct SyncGuestBookDto {
    visit_date: String,
    visitor_name: String,
    visitor_role: String,
    #[serde(default)]
    related_student_key: Option<String>,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    follow_up: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncDeltaPayload {
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    since: String,
    #[serde(default)]
    sent_at: String,
    #[serde(default)]
    students: Vec<SyncStudentDto>,
    #[serde(default)]
    akpd_responses: Vec<SyncAkpdDto>,
    #[serde(default)]
    sociometry_sessions: Vec<SyncSociometryDto>,
    #[serde(default)]
    counseling_records: Vec<SyncCounselingDto>,
    #[serde(default)]
    student_inbox: Vec<SyncStudentInboxDto>,
    #[serde(default)]
    behavior_logs: Vec<SyncBehaviorDto>,
    #[serde(default)]
    home_visits: Vec<SyncHomeVisitDto>,
    #[serde(default)]
    other_assessments: Vec<SyncOtherAssessmentDto>,
    #[serde(default)]
    guest_book: Vec<SyncGuestBookDto>,
    #[serde(default)]
    generated_letters: Vec<SyncGeneratedLetterDto>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResponseEnvelope {
    pub ok: bool,
    pub nonce: String,
    pub ciphertext: String,
}

fn sync_student_bio_key(full_name: &str, class_name: &str, cohort_year: &str) -> String {
    format!(
        "bio:{}|{}|{}",
        full_name.trim().to_ascii_lowercase(),
        class_name.trim().to_ascii_lowercase(),
        cohort_year.trim().to_ascii_lowercase()
    )
}

fn sync_student_key(
    nisn: &str,
    nis: &str,
    full_name: &str,
    class_name: &str,
    cohort_year: &str,
) -> String {
    let clean_nisn = nisn.trim();
    if !clean_nisn.is_empty() {
        return format!("nisn:{clean_nisn}");
    }
    let clean_nis = nis.trim();
    if !clean_nis.is_empty() {
        format!("nis:{clean_nis}")
    } else {
        sync_student_bio_key(full_name, class_name, cohort_year)
    }
}

pub fn resolve_device_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "Perangkat SI Guru BK".to_string()
}

pub fn generate_pairing_code_6() -> Result<String, String> {
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).map_err(|_| "Gagal membuat kode pasangan acak.".to_string())?;
    let val = u32::from_le_bytes(bytes) % 1_000_000;
    Ok(format!("{val:06}"))
}

pub fn hash_pairing_code(code: &str) -> String {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    let digest = Sha256::digest(format!("sigurubk-pair-v1:{clean}").as_bytes());
    let mut out = String::with_capacity(32);
    for byte in digest.iter().take(16) {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn directed_broadcast_targets(ips: &[LanIpOption]) -> Vec<SocketAddr> {
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    for item in ips {
        if item.is_virtual {
            continue;
        }
        if let Ok(ip) = item.ip.parse::<Ipv4Addr>() {
            let octets = ip.octets();
            let bcast = Ipv4Addr::new(octets[0], octets[1], octets[2], 255);
            let addr = SocketAddr::new(IpAddr::V4(bcast), SYNC_DISCOVERY_PORT);
            if seen.insert(addr) {
                targets.push(addr);
            }
        }
    }
    for fixed in [
        SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), SYNC_DISCOVERY_PORT),
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), SYNC_DISCOVERY_PORT),
    ] {
        if seen.insert(fixed) {
            targets.push(fixed);
        }
    }
    targets
}

pub fn discover_sync_hosts(code_filter: Option<&str>) -> Result<Vec<DiscoveredSyncHost>, String> {
    let clean_code: Option<String> = code_filter
        .map(|s| s.chars().filter(|c| c.is_ascii_digit()).collect::<String>())
        .filter(|s| !s.is_empty());
    let expected_hash = clean_code.as_deref().map(hash_pairing_code);

    let socket = UdpSocket::bind("0.0.0.0:0")
        .map_err(|_| "Gagal menyiapkan pemindai jaringan Wi-Fi lokal.".to_string())?;
    let _ = socket.set_broadcast(true);
    let _ = socket.set_read_timeout(Some(Duration::from_millis(180)));

    let ips = detect_lan_ips();
    let targets = directed_broadcast_targets(&ips);
    for addr in &targets {
        let _ = socket.send_to(SYNC_DISCOVERY_MAGIC.as_bytes(), addr);
    }

    let deadline = Instant::now() + Duration::from_millis(1200);
    let mut rebroadcasted = false;
    let mut by_pk: HashMap<String, (bool, DiscoveredSyncHost)> = HashMap::new();
    let mut buf = [0u8; 2048];

    while Instant::now() < deadline {
        if !rebroadcasted && deadline.saturating_duration_since(Instant::now()) < Duration::from_millis(750) {
            rebroadcasted = true;
            for addr in &targets {
                let _ = socket.send_to(SYNC_DISCOVERY_MAGIC.as_bytes(), addr);
            }
        }
        match socket.recv_from(&mut buf) {
            Ok((len, src_addr)) => {
                let Ok(beacon) = serde_json::from_slice::<SyncDiscoveryBeacon>(&buf[..len]) else {
                    continue;
                };
                if beacon.proto != "SIGURUBK_SYNC_V1" || beacon.server_pk.trim().is_empty() || beacon.port == 0 {
                    continue;
                }
                let matches_code = expected_hash
                    .as_ref()
                    .is_some_and(|h| *h == beacon.code_hash);
                let is_loopback = src_addr.ip().is_loopback();
                let peer_url = format!(
                    "http://{}:{}/#pk={}&mode=sync",
                    src_addr.ip(),
                    beacon.port,
                    beacon.server_pk.trim()
                );
                let entry = DiscoveredSyncHost {
                    peer_url,
                    device_name: beacon.device_name,
                    school_name: beacon.school_name,
                    matches_code,
                };
                let replace = match by_pk.get(&beacon.server_pk) {
                    None => true,
                    Some((was_loopback, _)) => *was_loopback && !is_loopback,
                };
                if replace {
                    by_pk.insert(beacon.server_pk, (is_loopback, entry));
                }
                if matches_code {
                    break;
                }
            }
            Err(_) => continue,
        }
    }

    let mut list: Vec<DiscoveredSyncHost> = by_pk.into_values().map(|(_, h)| h).collect();
    list.sort_by(|a, b| {
        b.matches_code
            .cmp(&a.matches_code)
            .then_with(|| a.school_name.cmp(&b.school_name))
            .then_with(|| a.device_name.cmp(&b.device_name))
    });
    Ok(list)
}

fn spawn_sync_discovery_worker(
    beacon_json: Vec<u8>,
    ips: Vec<LanIpOption>,
    stop_flag: Arc<AtomicBool>,
) -> Option<JoinHandle<()>> {
    let socket = UdpSocket::bind(("0.0.0.0", SYNC_DISCOVERY_PORT)).ok()?;
    let _ = socket.set_broadcast(true);
    let _ = socket.set_read_timeout(Some(Duration::from_millis(220)));
    let targets = directed_broadcast_targets(&ips);

    Some(thread::spawn(move || {
        let mut last_beacon = Instant::now() - Duration::from_secs(5);
        let mut buf = [0u8; 512];
        while !stop_flag.load(Ordering::SeqCst) {
            if last_beacon.elapsed() >= Duration::from_millis(1400) {
                for target in &targets {
                    let _ = socket.send_to(&beacon_json, target);
                }
                last_beacon = Instant::now();
            }
            if let Ok((len, src)) = socket.recv_from(&mut buf)
                && let Ok(text) = std::str::from_utf8(&buf[..len])
                && text.starts_with(SYNC_DISCOVERY_MAGIC)
            {
                let _ = socket.send_to(&beacon_json, src);
            }
        }
    }))
}

fn norm_sync_ts(raw: &str) -> String {
    raw.trim().replace('T', " ").chars().take(19).collect()
}

fn sync_ts_matches(raw: &str, since: &str, date_only: bool) -> bool {
    if since.trim().is_empty() {
        return true;
    }
    let val = norm_sync_ts(raw);
    if val.is_empty() {
        return true;
    }
    let cur_since = norm_sync_ts(since);
    if date_only {
        val.chars().take(10).collect::<String>() >= cur_since.chars().take(10).collect::<String>()
    } else {
        val >= cur_since
    }
}

fn extract_sync_delta_from_conn(conn: &Connection, since: &str) -> Result<SyncDeltaPayload, String> {
    let mut id_to_dto: HashMap<i64, SyncStudentDto> = HashMap::new();
    let mut id_to_key: HashMap<i64, String> = HashMap::new();
    let mut selected_students: HashMap<String, SyncStudentDto> = HashMap::new();

    {
        let mut stmt = conn
            .prepare(
                "SELECT id, nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                        birth_place_date, address, parent_name, parent_phone, family_condition,
                        is_kip, risk_flag, status, intervention_status, intervention_updated_at,
                        created_at, updated_at
                 FROM students;",
            )
            .map_err(|_| "Gagal membaca daftar siswa untuk sinkronisasi.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncStudentDto {
                        nisn: r.get(1)?,
                        nis: r.get(2)?,
                        full_name: r.get(3)?,
                        gender: r.get(4)?,
                        class_name: r.get(5)?,
                        grade_level: r.get(6)?,
                        cohort_year: r.get(7)?,
                        birth_place_date: r.get(8)?,
                        address: r.get(9)?,
                        parent_name: r.get(10)?,
                        parent_phone: r.get(11)?,
                        family_condition: r.get(12)?,
                        is_kip: r.get(13)?,
                        risk_flag: r.get(14)?,
                        status: r.get(15)?,
                        intervention_status: r.get(16)?,
                        intervention_updated_at: r.get(17)?,
                        created_at: r.get(18)?,
                        updated_at: r.get(19)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat baris siswa.".to_string())?;

        for row in rows {
            let (id, dto) = row.map_err(|_| "Gagal membaca data siswa.".to_string())?;
            let skey = sync_student_key(
                &dto.nisn,
                &dto.nis,
                &dto.full_name,
                &dto.class_name,
                &dto.cohort_year,
            );
            let stamp = if dto.updated_at.trim().is_empty() {
                &dto.created_at
            } else {
                &dto.updated_at
            };
            if sync_ts_matches(stamp, since, false) {
                selected_students.insert(skey.clone(), dto.clone());
            }
            id_to_key.insert(id, skey);
            id_to_dto.insert(id, dto);
        }
    }

    let include_student = |student_id: i64, selected: &mut HashMap<String, SyncStudentDto>| {
        if let Some(skey) = id_to_key.get(&student_id)
            && !selected.contains_key(skey)
            && let Some(dto) = id_to_dto.get(&student_id)
        {
            selected.insert(skey.clone(), dto.clone());
        }
    };

    let mut akpd_responses = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT academic_year, student_id, package_key, answers_json,
                        score_pribadi, score_sosial, score_belajar, score_karier, submitted_at
                 FROM akpd_responses;",
            )
            .map_err(|_| "Gagal membaca respons AKPD.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                ))
            })
            .map_err(|_| "Gagal memuat AKPD.".to_string())?;
        for row in rows {
            let (yr, sid, pkg, ans, sp, ss, sb, sk, sub_at) =
                row.map_err(|_| "Gagal membaca baris AKPD.".to_string())?;
            if !sync_ts_matches(&sub_at, since, false) {
                continue;
            }
            if let Some(skey) = id_to_key.get(&sid) {
                include_student(sid, &mut selected_students);
                akpd_responses.push(SyncAkpdDto {
                    academic_year: yr,
                    student_key: skey.clone(),
                    package_key: pkg,
                    answers_json: ans,
                    score_pribadi: sp,
                    score_sosial: ss,
                    score_belajar: sb,
                    score_karier: sk,
                    submitted_at: sub_at,
                });
            }
        }
    }

    let mut counseling_records = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, session_date, session_number, service_type, referral_source,
                        symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date
                 FROM counseling_records;",
            )
            .map_err(|_| "Gagal membaca konseling.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncCounselingDto {
                        student_key: String::new(),
                        session_date: r.get(1)?,
                        session_number: r.get(2)?,
                        service_type: r.get(3)?,
                        referral_source: r.get(4)?,
                        symptoms: r.get(5)?,
                        diagnosis: r.get(6)?,
                        counseling_approach: r.get(7)?,
                        summary: r.get(8)?,
                        follow_up_plan: r.get(9)?,
                        next_session_date: r.get(10)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat konseling.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris konseling.".to_string())?;
            if !sync_ts_matches(&item.session_date, since, true) {
                continue;
            }
            if let Some(skey) = id_to_key.get(&sid) {
                include_student(sid, &mut selected_students);
                item.student_key = skey.clone();
                counseling_records.push(item);
            }
        }
    }

    let mut behavior_logs = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT student_id, log_date, category, description, points, action_taken FROM behavior_logs;")
            .map_err(|_| "Gagal membaca catatan perilaku.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncBehaviorDto {
                        student_key: String::new(),
                        log_date: r.get(1)?,
                        category: r.get(2)?,
                        description: r.get(3)?,
                        points: r.get(4)?,
                        action_taken: r.get(5)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat perilaku.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris perilaku.".to_string())?;
            if !sync_ts_matches(&item.log_date, since, true) {
                continue;
            }
            if let Some(skey) = id_to_key.get(&sid) {
                include_student(sid, &mut selected_students);
                item.student_key = skey.clone();
                behavior_logs.push(item);
            }
        }
    }

    let mut home_visits = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT student_id, visit_date, attendees, family_condition, findings, agreement, photo_path FROM home_visits;")
            .map_err(|_| "Gagal membaca home visit.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncHomeVisitDto {
                        student_key: String::new(),
                        visit_date: r.get(1)?,
                        attendees: r.get(2)?,
                        family_condition: r.get(3)?,
                        findings: r.get(4)?,
                        agreement: r.get(5)?,
                        photo_path: r.get(6)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat home visit.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris home visit.".to_string())?;
            if !sync_ts_matches(&item.visit_date, since, true) {
                continue;
            }
            if let Some(skey) = id_to_key.get(&sid) {
                include_student(sid, &mut selected_students);
                item.student_key = skey.clone();
                home_visits.push(item);
            }
        }
    }

    let mut other_assessments = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT student_id, assessment_type, result_summary, detail_json, taken_at FROM other_assessments;")
            .map_err(|_| "Gagal membaca asesmen lain.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncOtherAssessmentDto {
                        student_key: String::new(),
                        assessment_type: r.get(1)?,
                        result_summary: r.get(2)?,
                        detail_json: r.get(3)?,
                        taken_at: r.get(4)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat asesmen lain.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris asesmen lain.".to_string())?;
            if !sync_ts_matches(&item.taken_at, since, false) {
                continue;
            }
            if let Some(skey) = id_to_key.get(&sid) {
                include_student(sid, &mut selected_students);
                item.student_key = skey.clone();
                other_assessments.push(item);
            }
        }
    }

    let mut generated_letters = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT letter_number, letter_type, student_id, issue_date, content_json FROM generated_letters;")
            .map_err(|_| "Gagal membaca persuratan.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|_| "Gagal memuat persuratan.".to_string())?;
        for row in rows {
            let (num, ltype, sid_opt, issue_date, content_json) =
                row.map_err(|_| "Gagal membaca baris persuratan.".to_string())?;
            if !sync_ts_matches(&issue_date, since, true) {
                continue;
            }
            let skey = sid_opt.and_then(|sid| {
                include_student(sid, &mut selected_students);
                id_to_key.get(&sid).cloned()
            });
            generated_letters.push(SyncGeneratedLetterDto {
                letter_number: num,
                letter_type: ltype,
                student_key: skey,
                issue_date,
                content_json,
            });
        }
    }

    let mut sociometry_sessions = Vec::new();
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct LocalSocChoice {
            student_id: i64,
            #[serde(default)]
            chosen_ids: Vec<i64>,
            #[serde(default)]
            rejected_ids: Vec<i64>,
            #[serde(default)]
            positive_reason: String,
            #[serde(default)]
            negative_reason: String,
            #[serde(default)]
            submitted_at: String,
        }

        let mut stmt = conn
            .prepare(
                "SELECT academic_year, class_name, criteria_question, max_choices,
                        weighting_mode, negative_enabled, negative_criteria, max_negative,
                        choices_json, created_at
                 FROM sociometry_sessions;",
            )
            .map_err(|_| "Gagal membaca sesi sosiometri.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                ))
            })
            .map_err(|_| "Gagal memuat sosiometri.".to_string())?;
        for row in rows {
            let (ay, cls, cq, mc, wm, ne, nc, mn, choices_raw, created_at) =
                row.map_err(|_| "Gagal membaca baris sosiometri.".to_string())?;
            if !sync_ts_matches(&created_at, since, false) {
                continue;
            }
            let local_choices: Vec<LocalSocChoice> = serde_json::from_str(&choices_raw).unwrap_or_default();
            let mut choices = Vec::new();
            for ch in local_choices {
                let Some(skey) = id_to_key.get(&ch.student_id) else {
                    continue;
                };
                include_student(ch.student_id, &mut selected_students);
                let chosen_keys = ch
                    .chosen_ids
                    .iter()
                    .filter_map(|cid| {
                        include_student(*cid, &mut selected_students);
                        id_to_key.get(cid).cloned()
                    })
                    .collect();
                let rejected_keys = ch
                    .rejected_ids
                    .iter()
                    .filter_map(|rid| {
                        include_student(*rid, &mut selected_students);
                        id_to_key.get(rid).cloned()
                    })
                    .collect();
                choices.push(SyncSociometryChoiceDto {
                    student_key: skey.clone(),
                    chosen_keys,
                    rejected_keys,
                    positive_reason: ch.positive_reason,
                    negative_reason: ch.negative_reason,
                    submitted_at: ch.submitted_at,
                });
            }
            sociometry_sessions.push(SyncSociometryDto {
                academic_year: ay,
                class_name: cls,
                criteria_question: cq,
                max_choices: mc,
                weighting_mode: wm,
                negative_enabled: ne,
                negative_criteria: nc,
                max_negative: mn,
                choices,
                created_at,
            });
        }
    }

    let mut student_inbox = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT student_name, class_name, nisn, nis, category, message, urgency,
                        contact, reported_at, preferred_time, status, created_at
                 FROM student_inbox;",
            )
            .map_err(|_| "Gagal membaca kotak masalah.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(SyncStudentInboxDto {
                    student_name: r.get(0)?,
                    class_name: r.get(1)?,
                    nisn: r.get(2)?,
                    nis: r.get(3)?,
                    category: r.get(4)?,
                    message: r.get(5)?,
                    urgency: r.get(6)?,
                    contact: r.get(7)?,
                    reported_at: r.get(8)?,
                    preferred_time: r.get(9)?,
                    status: r.get(10)?,
                    created_at: r.get(11)?,
                })
            })
            .map_err(|_| "Gagal memuat kotak masalah.".to_string())?;
        for row in rows {
            let item = row.map_err(|_| "Gagal membaca baris kotak masalah.".to_string())?;
            let stamp = if item.reported_at.trim().is_empty() {
                &item.created_at
            } else {
                &item.reported_at
            };
            if sync_ts_matches(stamp, since, true) {
                student_inbox.push(item);
            }
        }
    }

    let mut guest_book = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up
                 FROM guest_book;",
            )
            .map_err(|_| "Gagal membaca buku tamu.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(|_| "Gagal memuat buku tamu.".to_string())?;
        for row in rows {
            let (visit_date, visitor_name, visitor_role, sid_opt, purpose, follow_up) =
                row.map_err(|_| "Gagal membaca baris buku tamu.".to_string())?;
            if !sync_ts_matches(&visit_date, since, true) {
                continue;
            }
            let related_student_key = sid_opt.and_then(|sid| {
                include_student(sid, &mut selected_students);
                id_to_key.get(&sid).cloned()
            });
            guest_book.push(SyncGuestBookDto {
                visit_date,
                visitor_name,
                visitor_role,
                related_student_key,
                purpose,
                follow_up,
            });
        }
    }

    Ok(SyncDeltaPayload {
        device_id: "host".to_string(),
        since: since.to_string(),
        sent_at: crate::backup::now_unix_secs().to_string(),
        students: selected_students.into_values().collect(),
        akpd_responses,
        sociometry_sessions,
        counseling_records,
        student_inbox,
        behavior_logs,
        home_visits,
        other_assessments,
        guest_book,
        generated_letters,
    })
}

fn apply_sync_delta_to_conn(conn: &Connection, payload: &SyncDeltaPayload) -> Result<usize, String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|_| "Gagal memulai transaksi sinkronisasi.".to_string())?;

    let result: Result<usize, String> = (|| {
        let mut merged_count = 0usize;
        let mut key_to_id: HashMap<String, i64> = HashMap::new();
        let mut bio_to_key: HashMap<String, String> = HashMap::new();
        let mut cur_ts_by_key: HashMap<String, (i64, String, SyncStudentDto)> = HashMap::new();

        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                            birth_place_date, address, parent_name, parent_phone, family_condition,
                            is_kip, risk_flag, status, intervention_status, intervention_updated_at,
                            created_at, updated_at
                     FROM students;",
                )
                .map_err(|_| "Gagal membaca siswa tujuan.".to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        SyncStudentDto {
                            nisn: r.get(1)?,
                            nis: r.get(2)?,
                            full_name: r.get(3)?,
                            gender: r.get(4)?,
                            class_name: r.get(5)?,
                            grade_level: r.get(6)?,
                            cohort_year: r.get(7)?,
                            birth_place_date: r.get(8)?,
                            address: r.get(9)?,
                            parent_name: r.get(10)?,
                            parent_phone: r.get(11)?,
                            family_condition: r.get(12)?,
                            is_kip: r.get(13)?,
                            risk_flag: r.get(14)?,
                            status: r.get(15)?,
                            intervention_status: r.get(16)?,
                            intervention_updated_at: r.get(17)?,
                            created_at: r.get(18)?,
                            updated_at: r.get(19)?,
                        },
                    ))
                })
                .map_err(|_| "Gagal memuat indeks siswa.".to_string())?;
            for row in rows {
                let (id, dto) = row.map_err(|_| "Gagal membaca siswa tujuan.".to_string())?;
                let k = sync_student_key(
                    &dto.nisn,
                    &dto.nis,
                    &dto.full_name,
                    &dto.class_name,
                    &dto.cohort_year,
                );
                let bio = sync_student_bio_key(&dto.full_name, &dto.class_name, &dto.cohort_year);
                let ts = norm_sync_ts(if dto.updated_at.trim().is_empty() {
                    &dto.created_at
                } else {
                    &dto.updated_at
                });
                bio_to_key.entry(bio).or_insert_with(|| k.clone());
                key_to_id.insert(k.clone(), id);
                cur_ts_by_key.insert(k, (id, ts, dto));
            }
        }

        for inc in &payload.students {
            let k = sync_student_key(
                &inc.nisn,
                &inc.nis,
                &inc.full_name,
                &inc.class_name,
                &inc.cohort_year,
            );
            let bio = sync_student_bio_key(&inc.full_name, &inc.class_name, &inc.cohort_year);
            let matched_key = if cur_ts_by_key.contains_key(&k) {
                Some(k.clone())
            } else if inc.nisn.trim().is_empty() && inc.nis.trim().is_empty() {
                bio_to_key.get(&bio).cloned()
            } else {
                // Jangan tabrak siswa kembar dengan NISN/NIS berbeda; cocokkan bio hanya jika data target belum punya NISN/NIS.
                bio_to_key.get(&bio).and_then(|cand| {
                    cur_ts_by_key.get(cand).and_then(|(_, _, prev)| {
                        if prev.nisn.trim().is_empty() && prev.nis.trim().is_empty() {
                            Some(cand.clone())
                        } else {
                            None
                        }
                    })
                })
            };

            let inc_ts = norm_sync_ts(if inc.updated_at.trim().is_empty() {
                &inc.created_at
            } else {
                &inc.updated_at
            });
            let norm_intv = |raw: &str| -> &'static str {
                match raw.trim() {
                    "in_progress" => "in_progress",
                    "completed" => "completed",
                    _ => "none",
                }
            };
            if let Some(mk) = matched_key
                && let Some((eid, cur_ts, prev)) = cur_ts_by_key.get(&mk).cloned()
            {
                key_to_id.insert(k.clone(), eid);
                let pick_nonempty = |a: &str, b: &str| {
                    let t = a.trim();
                    if t.is_empty() { b.trim().to_string() } else { t.to_string() }
                };
                let next_nisn = pick_nonempty(&inc.nisn, &prev.nisn);
                let next_nis = pick_nonempty(&inc.nis, &prev.nis);
                let next_status = if inc.status.trim().is_empty() {
                    prev.status.trim().to_string()
                } else {
                    inc.status.trim().to_string()
                };
                let inc_intv_ts = norm_sync_ts(&inc.intervention_updated_at);
                let cur_intv_ts = norm_sync_ts(&prev.intervention_updated_at);
                let (next_intv, next_intv_ts) = if !inc.intervention_status.trim().is_empty()
                    && (cur_intv_ts.is_empty() || inc_intv_ts >= cur_intv_ts)
                {
                    (
                        norm_intv(&inc.intervention_status).to_string(),
                        pick_nonempty(&inc_intv_ts, &prev.intervention_updated_at),
                    )
                } else {
                    (
                        norm_intv(&prev.intervention_status).to_string(),
                        prev.intervention_updated_at.trim().to_string(),
                    )
                };
                let unchanged = inc_ts == cur_ts
                    && next_nisn == prev.nisn.trim()
                    && next_nis == prev.nis.trim()
                    && inc.full_name.trim() == prev.full_name.trim()
                    && inc.class_name.trim() == prev.class_name.trim()
                    && pick_nonempty(&inc.cohort_year, &prev.cohort_year) == prev.cohort_year.trim()
                    && inc.is_kip == prev.is_kip
                    && inc.risk_flag == prev.risk_flag
                    && next_status == prev.status.trim()
                    && next_intv == norm_intv(&prev.intervention_status);

                if inc_ts >= cur_ts && !unchanged {
                    conn.execute(
                        "UPDATE students SET
                           nisn = ?1, nis = ?2, full_name = ?3, gender = ?4, class_name = ?5, grade_level = ?6,
                           cohort_year = ?7, birth_place_date = ?8, address = ?9, parent_name = ?10,
                           parent_phone = ?11, family_condition = ?12, is_kip = ?13, risk_flag = ?14,
                           status = ?15, intervention_status = ?16, intervention_updated_at = ?17,
                           updated_at = CASE WHEN trim(?18) <> '' THEN ?18 ELSE datetime('now') END,
                           synced_at = datetime('now')
                         WHERE id = ?19;",
                        params![
                            next_nisn,
                            next_nis,
                            inc.full_name.trim(),
                            inc.gender,
                            inc.class_name.trim(),
                            inc.grade_level.trim(),
                            pick_nonempty(&inc.cohort_year, &prev.cohort_year),
                            pick_nonempty(&inc.birth_place_date, &prev.birth_place_date),
                            pick_nonempty(&inc.address, &prev.address),
                            pick_nonempty(&inc.parent_name, &prev.parent_name),
                            pick_nonempty(&inc.parent_phone, &prev.parent_phone),
                            pick_nonempty(&inc.family_condition, &prev.family_condition),
                            inc.is_kip,
                            inc.risk_flag,
                            next_status,
                            next_intv,
                            next_intv_ts,
                            inc_ts,
                            eid,
                        ],
                    )
                    .map_err(|_| "Gagal memperbarui data siswa sinkronisasi.".to_string())?;
                    merged_count += 1;
                }
            } else {
                conn.execute(
                    "INSERT INTO students (
                       nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                       birth_place_date, address, parent_name, parent_phone, family_condition,
                       is_kip, risk_flag, status, intervention_status, intervention_updated_at,
                       updated_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,
                       CASE WHEN trim(?18) <> '' THEN ?18 ELSE datetime('now') END,
                       datetime('now'));",
                    params![
                        inc.nisn.trim(),
                        inc.nis.trim(),
                        inc.full_name.trim(),
                        inc.gender,
                        inc.class_name.trim(),
                        inc.grade_level.trim(),
                        inc.cohort_year.trim(),
                        inc.birth_place_date.trim(),
                        inc.address.trim(),
                        inc.parent_name.trim(),
                        inc.parent_phone.trim(),
                        inc.family_condition.trim(),
                        inc.is_kip,
                        inc.risk_flag,
                        if inc.status.trim().is_empty() { "Aktif" } else { inc.status.trim() },
                        norm_intv(&inc.intervention_status),
                        norm_sync_ts(&inc.intervention_updated_at),
                        inc_ts,
                    ],
                )
                .map_err(|_| "Gagal menambahkan siswa sinkronisasi.".to_string())?;
                let new_id = conn.last_insert_rowid();
                key_to_id.insert(k.clone(), new_id);
                bio_to_key.entry(bio).or_insert(k);
                merged_count += 1;
            }
        }

        for r in &payload.akpd_responses {
            let Some(&sid) = key_to_id.get(&r.student_key) else { continue };
            let cur_row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT submitted_at, package_key, answers_json FROM akpd_responses WHERE academic_year = ?1 AND student_id = ?2 LIMIT 1;",
                    params![r.academic_year, sid],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            let inc_sub = norm_sync_ts(&r.submitted_at);
            if let Some((prev_ts, prev_pkg, prev_ans)) = cur_row {
                let prev_sub = norm_sync_ts(&prev_ts);
                if prev_sub > inc_sub
                    || (prev_sub == inc_sub && prev_pkg == r.package_key && prev_ans == r.answers_json)
                {
                    continue;
                }
            }
            conn.execute(
                "INSERT INTO akpd_responses (
                   academic_year, student_id, package_key, answers_json,
                   score_pribadi, score_sosial, score_belajar, score_karier, submitted_at, synced_at
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,datetime('now'))
                 ON CONFLICT(academic_year, student_id) DO UPDATE SET
                   package_key = excluded.package_key,
                   answers_json = excluded.answers_json,
                   score_pribadi = excluded.score_pribadi,
                   score_sosial = excluded.score_sosial,
                   score_belajar = excluded.score_belajar,
                   score_karier = excluded.score_karier,
                   submitted_at = excluded.submitted_at,
                   synced_at = datetime('now');",
                params![
                    r.academic_year,
                    sid,
                    r.package_key,
                    r.answers_json,
                    r.score_pribadi,
                    r.score_sosial,
                    r.score_belajar,
                    r.score_karier,
                    inc_sub,
                ],
            )
            .map_err(|_| "Gagal menyimpan AKPD sinkronisasi.".to_string())?;
            merged_count += 1;
        }

        for soc in &payload.sociometry_sessions {
            let mapped_choices: Vec<JsonValue> = soc
                .choices
                .iter()
                .filter_map(|ch| {
                    let &sid = key_to_id.get(&ch.student_key)?;
                    let chosen_ids: Vec<i64> = ch
                        .chosen_keys
                        .iter()
                        .filter_map(|k| key_to_id.get(k).copied())
                        .collect();
                    let rejected_ids: Vec<i64> = ch
                        .rejected_keys
                        .iter()
                        .filter_map(|k| key_to_id.get(k).copied())
                        .collect();
                    Some(json!({
                        "studentId": sid,
                        "chosenIds": chosen_ids,
                        "rejectedIds": rejected_ids,
                        "positiveReason": ch.positive_reason,
                        "negativeReason": ch.negative_reason,
                        "submittedAt": ch.submitted_at,
                    }))
                })
                .collect();
            let next_choices_json = serde_json::to_string(&mapped_choices).unwrap_or_else(|_| "[]".to_string());
            let cur_row: Option<(i64, String, String)> = conn
                .query_row(
                    "SELECT id, created_at, choices_json FROM sociometry_sessions
                     WHERE trim(academic_year) = trim(?1)
                       AND lower(trim(class_name)) = lower(trim(?2))
                       AND lower(trim(criteria_question)) = lower(trim(?3))
                     LIMIT 1;",
                    params![soc.academic_year, soc.class_name, soc.criteria_question],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            let inc_ts = norm_sync_ts(&soc.created_at);
            if let Some((sid_row, prev_ts, prev_choices)) = cur_row {
                let prev_norm = norm_sync_ts(&prev_ts);
                if prev_norm > inc_ts || (prev_norm == inc_ts && prev_choices == next_choices_json) {
                    continue;
                }
                conn.execute(
                    "UPDATE sociometry_sessions SET
                       max_choices = ?1, weighting_mode = ?2, negative_enabled = ?3,
                       negative_criteria = ?4, max_negative = ?5, choices_json = ?6,
                       synced_at = datetime('now')
                     WHERE id = ?7;",
                    params![
                        soc.max_choices,
                        soc.weighting_mode,
                        soc.negative_enabled,
                        soc.negative_criteria,
                        soc.max_negative,
                        next_choices_json,
                        sid_row,
                    ],
                )
                .map_err(|_| "Gagal memperbarui sesi sosiometri sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO sociometry_sessions (
                       academic_year, class_name, criteria_question, max_choices,
                       weighting_mode, negative_enabled, negative_criteria, max_negative,
                       choices_json, created_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,
                       CASE WHEN trim(?10) <> '' THEN ?10 ELSE datetime('now') END,
                       datetime('now'));",
                    params![
                        soc.academic_year.trim(),
                        soc.class_name.trim(),
                        soc.criteria_question.trim(),
                        soc.max_choices,
                        soc.weighting_mode,
                        soc.negative_enabled,
                        soc.negative_criteria,
                        soc.max_negative,
                        next_choices_json,
                        inc_ts,
                    ],
                )
                .map_err(|_| "Gagal menambahkan sesi sosiometri sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for c in &payload.counseling_records {
            let Some(&sid) = key_to_id.get(&c.student_key) else { continue };
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, summary, follow_up_plan, next_session_date FROM counseling_records
                     WHERE student_id = ?1 AND session_date = ?2 AND session_number = ?3 AND service_type = ?4
                     LIMIT 1;",
                    params![sid, c.session_date, c.session_number, c.service_type],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            if let Some((cid, prev_sum, prev_plan, prev_next)) = cur_row {
                if prev_sum == c.summary
                    && prev_plan == c.follow_up_plan
                    && prev_next == c.next_session_date
                {
                    continue;
                }
                conn.execute(
                    "UPDATE counseling_records SET
                       referral_source = ?1, symptoms = ?2, diagnosis = ?3, counseling_approach = ?4,
                       summary = ?5, follow_up_plan = ?6, next_session_date = ?7, synced_at = datetime('now')
                     WHERE id = ?8;",
                    params![
                        c.referral_source, c.symptoms, c.diagnosis, c.counseling_approach,
                        c.summary, c.follow_up_plan, c.next_session_date, cid,
                    ],
                )
                .map_err(|_| "Gagal memperbarui konseling sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO counseling_records (
                       student_id, session_date, session_number, service_type, referral_source,
                       symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,datetime('now'));",
                    params![
                        sid, c.session_date, c.session_number, c.service_type, c.referral_source,
                        c.symptoms, c.diagnosis, c.counseling_approach, c.summary, c.follow_up_plan, c.next_session_date,
                    ],
                )
                .map_err(|_| "Gagal menyalin konseling sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for ib in &payload.student_inbox {
            let stamp_date: String = if !ib.reported_at.trim().is_empty() {
                ib.reported_at.trim().chars().take(10).collect()
            } else {
                ib.created_at.trim().chars().take(10).collect()
            };
            let cur_row: Option<(i64, String, String)> = conn
                .query_row(
                    "SELECT id, status, contact FROM student_inbox
                     WHERE lower(trim(student_name)) = lower(trim(?1))
                       AND lower(trim(class_name)) = lower(trim(?2))
                       AND lower(trim(category)) = lower(trim(?3))
                       AND lower(trim(message)) = lower(trim(?4))
                       AND substr(CASE WHEN trim(reported_at) <> '' THEN reported_at ELSE created_at END, 1, 10) = ?5
                     LIMIT 1;",
                    params![ib.student_name, ib.class_name, ib.category, ib.message, stamp_date],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            if let Some((iid, prev_status, prev_contact)) = cur_row {
                if prev_status == ib.status && prev_contact == ib.contact {
                    continue;
                }
                conn.execute(
                    "UPDATE student_inbox SET
                       nisn = CASE WHEN trim(?1) <> '' THEN trim(?1) ELSE nisn END,
                       nis = CASE WHEN trim(?2) <> '' THEN trim(?2) ELSE nis END,
                       urgency = ?3, contact = ?4, preferred_time = ?5, status = ?6,
                       synced_at = datetime('now')
                     WHERE id = ?7;",
                    params![ib.nisn, ib.nis, ib.urgency, ib.contact, ib.preferred_time, ib.status, iid],
                )
                .map_err(|_| "Gagal memperbarui kotak masalah sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO student_inbox (
                       student_name, class_name, nisn, nis, category, message,
                       urgency, contact, reported_at, preferred_time, status, created_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,
                       CASE WHEN trim(?12) <> '' THEN ?12 ELSE datetime('now') END,
                       datetime('now'));",
                    params![
                        ib.student_name.trim(), ib.class_name.trim(), ib.nisn.trim(), ib.nis.trim(),
                        ib.category.trim(), ib.message.trim(), ib.urgency, ib.contact, ib.reported_at,
                        ib.preferred_time, ib.status, norm_sync_ts(&ib.created_at),
                    ],
                )
                .map_err(|_| "Gagal menyalin kotak masalah sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for b in &payload.behavior_logs {
            let Some(&sid) = key_to_id.get(&b.student_key) else { continue };
            let cur_row: Option<(i64, i64, String)> = conn
                .query_row(
                    "SELECT id, points, action_taken FROM behavior_logs
                     WHERE student_id = ?1 AND log_date = ?2 AND category = ?3 AND lower(trim(description)) = lower(trim(?4))
                     LIMIT 1;",
                    params![sid, b.log_date, b.category, b.description],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            if let Some((bid, prev_pts, prev_act)) = cur_row {
                if prev_pts == b.points && prev_act == b.action_taken {
                    continue;
                }
                conn.execute(
                    "UPDATE behavior_logs SET points = ?1, action_taken = ?2, synced_at = datetime('now') WHERE id = ?3;",
                    params![b.points, b.action_taken, bid],
                )
                .map_err(|_| "Gagal memperbarui perilaku sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,datetime('now'));",
                    params![sid, b.log_date, b.category, b.description, b.points, b.action_taken],
                )
                .map_err(|_| "Gagal menyalin perilaku sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for h in &payload.home_visits {
            let Some(&sid) = key_to_id.get(&h.student_key) else { continue };
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, family_condition, findings, agreement FROM home_visits
                     WHERE student_id = ?1 AND visit_date = ?2 AND lower(trim(attendees)) = lower(trim(?3))
                     LIMIT 1;",
                    params![sid, h.visit_date, h.attendees],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            if let Some((hid, prev_fc, prev_f, prev_ag)) = cur_row {
                if prev_fc == h.family_condition && prev_f == h.findings && prev_ag == h.agreement {
                    continue;
                }
                conn.execute(
                    "UPDATE home_visits SET family_condition = ?1, findings = ?2, agreement = ?3, photo_path = ?4, synced_at = datetime('now')
                     WHERE id = ?5;",
                    params![h.family_condition, h.findings, h.agreement, h.photo_path, hid],
                )
                .map_err(|_| "Gagal memperbarui home visit sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO home_visits (student_id, visit_date, attendees, family_condition, findings, agreement, photo_path, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,datetime('now'));",
                    params![sid, h.visit_date, h.attendees, h.family_condition, h.findings, h.agreement, h.photo_path],
                )
                .map_err(|_| "Gagal menyalin home visit sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for o in &payload.other_assessments {
            let Some(&sid) = key_to_id.get(&o.student_key) else { continue };
            let date_part: String = o.taken_at.trim().chars().take(10).collect();
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, taken_at, result_summary, detail_json FROM other_assessments
                     WHERE student_id = ?1 AND assessment_type = ?2 AND substr(taken_at, 1, 10) = ?3
                     ORDER BY taken_at DESC LIMIT 1;",
                    params![sid, o.assessment_type, date_part],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            let inc_ts = norm_sync_ts(&o.taken_at);
            if let Some((oid, prev_ts, prev_sum, prev_det)) = cur_row {
                let prev_norm = norm_sync_ts(&prev_ts);
                if prev_norm > inc_ts || (prev_norm == inc_ts && prev_sum == o.result_summary && prev_det == o.detail_json) {
                    continue;
                }
                conn.execute(
                    "UPDATE other_assessments SET result_summary = ?1, detail_json = ?2, taken_at = ?3, synced_at = datetime('now')
                     WHERE id = ?4;",
                    params![o.result_summary, o.detail_json, o.taken_at, oid],
                )
                .map_err(|_| "Gagal memperbarui asesmen sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json, taken_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,datetime('now'));",
                    params![sid, o.assessment_type, o.result_summary, o.detail_json, o.taken_at],
                )
                .map_err(|_| "Gagal menyalin asesmen sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for g in &payload.guest_book {
            let sid_opt = g.related_student_key.as_ref().and_then(|k| key_to_id.get(k).copied());
            let cur_row: Option<(i64, String, String)> = conn
                .query_row(
                    "SELECT id, purpose, follow_up FROM guest_book
                     WHERE visit_date = ?1
                       AND lower(trim(visitor_name)) = lower(trim(?2))
                       AND visitor_role = ?3
                       AND COALESCE(related_student_id, 0) = COALESCE(?4, 0)
                     LIMIT 1;",
                    params![g.visit_date, g.visitor_name, g.visitor_role, sid_opt],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            if let Some((gid, prev_p, prev_fu)) = cur_row {
                if prev_p == g.purpose && prev_fu == g.follow_up {
                    continue;
                }
                conn.execute(
                    "UPDATE guest_book SET purpose = ?1, follow_up = ?2, synced_at = datetime('now') WHERE id = ?3;",
                    params![g.purpose, g.follow_up, gid],
                )
                .map_err(|_| "Gagal memperbarui buku tamu sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO guest_book (visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,datetime('now'));",
                    params![g.visit_date, g.visitor_name.trim(), g.visitor_role, sid_opt, g.purpose, g.follow_up],
                )
                .map_err(|_| "Gagal menyalin buku tamu sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        for l in &payload.generated_letters {
            let sid_opt = l.student_key.as_ref().and_then(|k| key_to_id.get(k).copied());
            let cur_row: Option<(i64, String, String)> = conn
                .query_row(
                    "SELECT id, letter_type, content_json FROM generated_letters WHERE trim(letter_number) = trim(?1) AND issue_date = ?2 LIMIT 1;",
                    params![l.letter_number, l.issue_date],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            if let Some((lid, prev_lt, prev_cj)) = cur_row {
                if prev_lt == l.letter_type && prev_cj == l.content_json {
                    continue;
                }
                conn.execute(
                    "UPDATE generated_letters SET letter_type = ?1, student_id = ?2, content_json = ?3, synced_at = datetime('now') WHERE id = ?4;",
                    params![l.letter_type, sid_opt, l.content_json, lid],
                )
                .map_err(|_| "Gagal memperbarui surat sinkronisasi.".to_string())?;
                merged_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO generated_letters (letter_number, letter_type, student_id, issue_date, content_json, synced_at)
                     VALUES (?1,?2,?3,?4,?5,datetime('now'));",
                    params![l.letter_number, l.letter_type, sid_opt, l.issue_date, l.content_json],
                )
                .map_err(|_| "Gagal menyalin surat sinkronisasi.".to_string())?;
                merged_count += 1;
            }
        }

        Ok(merged_count)
    })();

    match result {
        Ok(cnt) => {
            conn.execute_batch("COMMIT;")
                .map_err(|_| "Gagal menyelesaikan transaksi sinkronisasi.".to_string())?;
            Ok(cnt)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn process_sync_exchange_bytes(
    body: &[u8],
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    conn_arc: &Mutex<Option<Connection>>,
) -> Result<(usize, SyncResponseEnvelope), (u16, String)> {
    let envelope: EncryptedEnvelope = serde_json::from_slice(body).map_err(|_| {
        (
            400u16,
            "Sinkronisasi plain-text ditolak. Wajib terenkripsi { epk, nonce, ciphertext }."
                .to_string(),
        )
    })?;
    let client_pk_arr = decode_pubkey32(&envelope.epk, "kunci publik rekan (epk)")
        .map_err(|m| (400u16, m))?;
    let client_pk = PublicKey::from(client_pk_arr);
    let plaintext = decrypt_assessment_packet(server_sk, server_pk, &envelope)
        .map_err(|m| (400u16, m))?;
    let incoming: SyncDeltaPayload = serde_json::from_slice(&plaintext).map_err(|_| {
        (400u16, "Payload delta sinkronisasi tidak valid.".to_string())
    })?;

    let (merged_count, host_delta_json) = {
        let guard = conn_arc
            .lock()
            .map_err(|_| (500u16, "Kunci database sedang sibuk.".to_string()))?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| (503u16, "Brankas database sedang terkunci.".to_string()))?;
        // Ekstrak delta host sebelum menggabungkan delta peer agar data peer tidak memantul balik.
        let host_delta = extract_sync_delta_from_conn(conn, &incoming.since)
            .map_err(|m| (500u16, m))?;
        let merged = apply_sync_delta_to_conn(conn, &incoming).map_err(|m| (400u16, m))?;
        let json_bytes = Zeroizing::new(
            serde_json::to_vec(&host_delta)
                .map_err(|_| (500u16, "Gagal menyusun respons delta sinkronisasi.".to_string()))?,
        );
        (merged, json_bytes)
    };

    let mut resp_nonce = [0u8; 12];
    getrandom::fill(&mut resp_nonce)
        .map_err(|_| (500u16, "Gagal menghasilkan nonce respons sinkronisasi.".to_string()))?;
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    let ct = aead_with_shared(
        server_sk,
        &client_pk,
        &aad,
        &resp_nonce,
        SYNC_RESP_HKDF_INFO,
        &host_delta_json,
        true,
    )
    .map_err(|m| (500u16, m))?;

    Ok((
        merged_count,
        SyncResponseEnvelope {
            ok: true,
            nonce: URL_SAFE_NO_PAD.encode(resp_nonce),
            ciphertext: URL_SAFE_NO_PAD.encode(&*ct),
        },
    ))
}

pub fn parse_sync_peer_url(raw_url: &str) -> Result<(String, PublicKey), String> {
    let normalized = if raw_url.trim().starts_with("http://") || raw_url.trim().starts_with("https://") {
        raw_url.trim().to_string()
    } else {
        format!("http://{}", raw_url.trim())
    };
    let parsed = url::Url::parse(&normalized)
        .map_err(|_| "Tautan sinkronisasi Wi-Fi tidak valid.".to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "Alamat IP/host perangkat tujuan kosong.".to_string())?;
    let port = parsed
        .port()
        .ok_or_else(|| "Port server sinkronisasi belum tercantum.".to_string())?;
    let fragment = parsed
        .fragment()
        .ok_or_else(|| "Kunci sesi E2EE (#pk=...) belum ditemukan pada tautan.".to_string())?;

    let mut pk_b64 = None;
    for pair in fragment.split('&') {
        if let Some(val) = pair.strip_prefix("pk=") {
            pk_b64 = Some(val.to_string());
            break;
        }
    }
    let pk_str = pk_b64.ok_or_else(|| "Parameter kunci pk=... pada tautan tidak ditemukan.".to_string())?;
    let pk_arr = decode_pubkey32(&pk_str, "kunci server (pk)")?;
    Ok((format!("{}://{}:{}/api/sync/exchange", parsed.scheme(), host, port), PublicKey::from(pk_arr)))
}

pub fn build_encrypted_sync_request(
    client_sk: &StaticSecret,
    server_pk: &PublicKey,
    delta_bytes: &[u8],
) -> Result<EncryptedEnvelope, String> {
    let client_pk = PublicKey::from(client_sk);
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| "Gagal menghasilkan nonce acak.".to_string())?;
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    let ct = aead_with_shared(
        client_sk,
        server_pk,
        &aad,
        &nonce,
        ASSESSMENT_HKDF_INFO,
        delta_bytes,
        true,
    )?;
    Ok(EncryptedEnvelope {
        epk: URL_SAFE_NO_PAD.encode(client_pk.as_bytes()),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        ciphertext: URL_SAFE_NO_PAD.encode(&*ct),
    })
}

pub fn decrypt_sync_response(
    client_sk: &StaticSecret,
    server_pk: &PublicKey,
    resp: &SyncResponseEnvelope,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let client_pk = PublicKey::from(client_sk);
    let nonce_arr = decode_nonce12(&resp.nonce)?;
    let ct = URL_SAFE_NO_PAD
        .decode(resp.ciphertext.trim())
        .map_err(|_| "Format ciphertext respons sinkronisasi tidak valid.".to_string())?;
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    aead_with_shared(
        client_sk,
        server_pk,
        &aad,
        &nonce_arr,
        SYNC_RESP_HKDF_INFO,
        &ct,
        false,
    )
}

pub async fn exchange_wifi_sync_with_peer(
    peer_url: &str,
    delta_json: &str,
) -> Result<String, String> {
    let (endpoint, server_pk) = parse_sync_peer_url(peer_url)?;
    let (client_sk, _client_pk, _) = generate_ephemeral_keypair()?;
    let req_envelope = build_encrypted_sync_request(&client_sk, &server_pk, delta_json.as_bytes())?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| "Gagal menyiapkan klien jaringan sinkronisasi.".to_string())?;
    let res = client
        .post(&endpoint)
        .json(&serde_json::json!({
            "epk": req_envelope.epk,
            "nonce": req_envelope.nonce,
            "ciphertext": req_envelope.ciphertext,
        }))
        .send()
        .await
        .map_err(|err| format!("Gagal menghubungi perangkat host di jaringan Wi-Fi: {err}"))?;

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        return Err(format!("Perangkat host menolak sinkronisasi ({status}): {body}"));
    }

    let resp_env: SyncResponseEnvelope = res
        .json()
        .await
        .map_err(|_| "Respons sinkronisasi dari host tidak dapat dibaca.".to_string())?;
    let plain = decrypt_sync_response(&client_sk, &server_pk, &resp_env)?;
    String::from_utf8(plain.to_vec())
        .map_err(|_| "Data delta hasil dekripsi bukan UTF-8 yang valid.".to_string())
}

fn query_active_students(
    conn: &Connection,
    target_class: &str,
) -> Result<(Vec<String>, Vec<PortalStudentDto>), String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, nisn, nis, full_name, class_name FROM students WHERE status = 'Aktif' ORDER BY class_name ASC, full_name ASC;",
        )
        .map_err(|_| "Gagal membaca daftar siswa aktif.".to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok(PortalStudentDto {
                id: row.get(0)?,
                nisn: row.get(1)?,
                nis: row.get(2)?,
                name: row.get(3)?,
                class_name: row.get(4)?,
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
            if session.assessment_type == "SYNC" {
                let _ = req.respond(build_json_response(
                    200,
                    &json!({
                        "ok": true,
                        "mode": "SYNC",
                        "schoolName": session.school_name,
                        "message": "Endpoint Sinkronisasi Wi-Fi Terenkripsi SI Guru BK aktif."
                    }),
                ));
                return;
            }
            let mut resp = Response::from_string(STUDENT_PORTAL_HTML);
            if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]) {
                resp.add_header(h);
            }
            if let Ok(h) = Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]) {
                resp.add_header(h);
            }
            let _ = req.respond(resp);
        }
        (Method::Get, "/api/sync/info") => {
            if session.assessment_type != "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "ok": false, "error": "Server tidak dalam mode sinkronisasi." }),
                ));
                return;
            }
            let _ = req.respond(build_json_response(
                200,
                &json!({ "ok": true, "mode": "SYNC", "schoolName": session.school_name }),
            ));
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
        (Method::Post, "/api/sync/exchange") => {
            if session.assessment_type != "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "ok": false, "error": "Server LAN tidak sedang dalam mode sinkronisasi Wi-Fi." }),
                ));
                return;
            }
            let mut body = Vec::new();
            if req
                .as_reader()
                .take(MAX_SYNC_BODY_BYTES as u64 + 1)
                .read_to_end(&mut body)
                .is_err()
            {
                let _ = req.respond(build_json_response(
                    400,
                    &json!({ "ok": false, "error": "Gagal membaca payload sinkronisasi." }),
                ));
                return;
            }
            if body.len() > MAX_SYNC_BODY_BYTES {
                let _ = req.respond(build_json_response(
                    413,
                    &json!({ "ok": false, "error": "Ukuran delta sinkronisasi melebihi batas 8 MB." }),
                ));
                return;
            }
            match process_sync_exchange_bytes(&body, server_sk, server_pk, conn_arc) {
                Ok((merged_count, resp_env)) => {
                    let count = submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                    if let Some(cb) = on_submit {
                        cb(LanSubmissionEvent {
                            assessment_type: "SYNC".to_string(),
                            student_id: merged_count as i64,
                            student_name: format!("Sinkronisasi Wi-Fi ({merged_count} perubahan)"),
                            submission_count: count,
                        });
                    }
                    let _ = req.respond(build_json_response(
                        200,
                        &serde_json::to_value(resp_env).unwrap_or_else(|_| json!({ "ok": false })),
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
        "AKPD" | "SOSIOMETRI" | "VAK" | "RIASEC" | "DCM" | "AUM_PTSDL" | "SYNC"
    ) {
        return Err("Jenis instrumen tidak didukung untuk sesi QR.".to_string());
    }
    if session.assessment_type == "SOSIOMETRI" {
        if session.sociometry.is_none() || session.target_class.trim().is_empty() {
            return Err("Sesi Sosiometri mewajibkan kelas sasaran dan konfigurasi sesi.".to_string());
        }
    } else if session.assessment_type != "SYNC" && session.questions.is_empty() {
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
    let device_name = resolve_device_name();
    let pairing_code = if session.assessment_type == "SYNC" {
        generate_pairing_code_6()?
    } else {
        String::new()
    };
    let server = Arc::new(server);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let submission_count = Arc::new(AtomicUsize::new(0));

    let discovery_worker = if session.assessment_type == "SYNC" {
        let beacon = SyncDiscoveryBeacon {
            proto: "SIGURUBK_SYNC_V1".to_string(),
            device_name: device_name.clone(),
            school_name: session.school_name.clone(),
            port,
            server_pk: server_pk_b64.clone(),
            code_hash: hash_pairing_code(&pairing_code),
        };
        serde_json::to_vec(&beacon)
            .ok()
            .and_then(|bytes| spawn_sync_discovery_worker(bytes, ips.clone(), Arc::clone(&stop_flag)))
    } else {
        None
    };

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
        pairing_code,
        device_name,
        session_meta: session,
        ips,
        stop_flag,
        submission_count,
        server,
        worker: Some(worker),
        discovery_worker,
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

    #[test]
    fn sync_exchange_e2ee_and_delta_deduplication_works() {
        let host_dir = TempDirGuard::new("sync_host");
        let peer_dir = TempDirGuard::new("sync_peer");
        let host_paths = DbPaths::from_dir(&host_dir.0);
        let peer_paths = DbPaths::from_dir(&peer_dir.0);

        let mut host_slot: Option<Connection> = None;
        let mut peer_slot: Option<Connection> = None;
        setup_pin_with_paths(&mut host_slot, &host_paths, "123456".to_string()).unwrap();
        setup_pin_with_paths(&mut peer_slot, &peer_paths, "123456".to_string()).unwrap();
        let host_conn = host_slot.take().unwrap();
        let peer_conn = peer_slot.take().unwrap();

        host_conn
            .execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, parent_name, status, updated_at)
                 VALUES ('111001', 'Nadia Host', 'P', 'X-A', 'X', '2026', 'Pak Budi', 'Aktif', '2026-08-01 09:00:00');",
                [],
            )
            .unwrap();
        let host_sid = host_conn.last_insert_rowid();
        host_conn
            .execute(
                "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, summary)
                 VALUES (?1, '2026-08-02', 1, 'Individu', 'Adaptasi kelas baru');",
                [host_sid],
            )
            .unwrap();

        peer_conn
            .execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, parent_name, status, updated_at)
                 VALUES ('222002', 'Raka Peer', 'L', 'XI-B', 'XI', '2025', 'Ibu Sari', 'Aktif', '2026-08-03 10:00:00');",
                [],
            )
            .unwrap();
        let peer_sid = peer_conn.last_insert_rowid();
        peer_conn
            .execute(
                "INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken)
                 VALUES (?1, '2026-08-04', 'Prestasi', 'Juara Lomba Karya Ilmiah', 20, 'Piagam');",
                [peer_sid],
            )
            .unwrap();

        let host_arc = Arc::new(Mutex::new(Some(host_conn)));
        let (server_sk, server_pk, pk_b64) = generate_ephemeral_keypair().unwrap();
        let (parsed_url, parsed_pk) =
            parse_sync_peer_url(&format!("192.168.1.50:43780/#pk={pk_b64}&mode=sync")).unwrap();
        assert_eq!(parsed_url, "http://192.168.1.50:43780/api/sync/exchange");
        assert_eq!(parsed_pk.as_bytes(), server_pk.as_bytes());

        // Simulasi pertukaran 2x agar idempoten tanpa duplikasi.
        for _ in 0..2 {
            let mut peer_delta = extract_sync_delta_from_conn(&peer_conn, "").unwrap();
            peer_delta.device_id = "peer-1".to_string();
            let peer_bytes = serde_json::to_vec(&peer_delta).unwrap();
            let (client_sk, _client_pk, _) = generate_ephemeral_keypair().unwrap();
            let env = build_encrypted_sync_request(&client_sk, &parsed_pk, &peer_bytes).unwrap();
            let wire = serde_json::to_vec(&json!({
                "epk": env.epk,
                "nonce": env.nonce,
                "ciphertext": env.ciphertext,
            }))
            .unwrap();

            let (_merged, resp_env) =
                process_sync_exchange_bytes(&wire, &server_sk, &server_pk, &host_arc).unwrap();
            let resp_plain = decrypt_sync_response(&client_sk, &parsed_pk, &resp_env).unwrap();
            let host_delta: SyncDeltaPayload = serde_json::from_slice(&resp_plain).unwrap();
            apply_sync_delta_to_conn(&peer_conn, &host_delta).unwrap();
        }

        let host_guard = host_arc.lock().unwrap();
        let hc = host_guard.as_ref().unwrap();
        let host_students: i64 = hc.query_row("SELECT count(*) FROM students;", [], |r| r.get(0)).unwrap();
        let peer_students: i64 = peer_conn.query_row("SELECT count(*) FROM students;", [], |r| r.get(0)).unwrap();
        let host_beh: i64 = hc.query_row("SELECT count(*) FROM behavior_logs;", [], |r| r.get(0)).unwrap();
        let peer_coun: i64 = peer_conn.query_row("SELECT count(*) FROM counseling_records;", [], |r| r.get(0)).unwrap();
        assert_eq!(host_students, 2);
        assert_eq!(peer_students, 2);
        assert_eq!(host_beh, 1);
        assert_eq!(peer_coun, 1);
        let peer_coun_synced: String = peer_conn
            .query_row("SELECT synced_at FROM counseling_records LIMIT 1;", [], |r| r.get(0))
            .unwrap();
        assert!(!peer_coun_synced.trim().is_empty());
    }

    #[test]
    fn pairing_code_generation_hashing_and_sociometry_inbox_guestbook_upsert_work() {
        let code = generate_pairing_code_6().unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(hash_pairing_code(&code), hash_pairing_code(&format!(" {code} ")));
        assert_ne!(hash_pairing_code("123456"), hash_pairing_code("654321"));

        let host_dir = TempDirGuard::new("sync_multi_host");
        let peer_dir = TempDirGuard::new("sync_multi_peer");
        let mut host_slot: Option<Connection> = None;
        let mut peer_slot: Option<Connection> = None;
        setup_pin_with_paths(&mut host_slot, &DbPaths::from_dir(&host_dir.0), "123456".to_string()).unwrap();
        setup_pin_with_paths(&mut peer_slot, &DbPaths::from_dir(&peer_dir.0), "123456".to_string()).unwrap();
        let host_conn = host_slot.take().unwrap();
        let peer_conn = peer_slot.take().unwrap();

        peer_conn
            .execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, updated_at)
                 VALUES ('888001', 'Sinta Satu', 'P', 'X-A', 'X', '2026', 'Aktif', '2026-10-01 08:00:00');",
                [],
            )
            .unwrap();
        let s1 = peer_conn.last_insert_rowid();
        peer_conn
            .execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, updated_at)
                 VALUES ('888002', 'Bima Dua', 'L', 'X-A', 'X', '2026', 'Aktif', '2026-10-01 08:00:00');",
                [],
            )
            .unwrap();
        let s2 = peer_conn.last_insert_rowid();

        let choices_json = json!([{
            "studentId": s1,
            "chosenIds": [s2],
            "rejectedIds": [],
            "positiveReason": "Kompak",
            "negativeReason": "",
            "submittedAt": "2026-10-02 09:00:00"
        }])
        .to_string();
        peer_conn
            .execute(
                "INSERT INTO sociometry_sessions (academic_year, class_name, criteria_question, max_choices, choices_json, created_at)
                 VALUES ('2026/2027', 'X-A', 'Teman belajar kelompok', 2, ?1, '2026-10-02 09:00:00');",
                [choices_json],
            )
            .unwrap();
        peer_conn
            .execute(
                "INSERT INTO student_inbox (student_name, class_name, nisn, category, message, urgency, reported_at, status, created_at)
                 VALUES ('Sinta Satu', 'X-A', '888001', 'Akademik', 'Butuh bimbingan belajar', 'Sedang', '2026-10-02 09:10:00', 'Baru', '2026-10-02 09:10:00');",
                [],
            )
            .unwrap();
        peer_conn
            .execute(
                "INSERT INTO guest_book (visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up)
                 VALUES ('2026-10-03', 'Ibu Sinta', 'Orang Tua', ?1, 'Konsultasi nilai', 'Sudah dijelaskan');",
                [s1],
            )
            .unwrap();

        let delta = extract_sync_delta_from_conn(&peer_conn, "").unwrap();
        let first_merged = apply_sync_delta_to_conn(&host_conn, &delta).unwrap();
        assert!(first_merged >= 5);
        // Sinkronisasi ulang dengan data persis sama harus skip semua tanpa menambah baris
        let second_merged = apply_sync_delta_to_conn(&host_conn, &delta).unwrap();
        assert_eq!(second_merged, 0);

        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM sociometry_sessions;", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM student_inbox;", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM guest_book;", [], |r| r.get(0)).unwrap(), 1);
    }
}
