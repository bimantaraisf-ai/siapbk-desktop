use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, TrySendError};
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
use sha2::Sha256;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::bk_admin::{
    AddBehaviorPointInput, AttendanceEntryInput, ListAttendanceFilter, ListBehaviorPointsFilter,
    bk_add_behavior_point_on_conn, bk_list_attendance_on_conn, bk_list_behavior_points_on_conn,
    bk_record_attendance_on_conn, counselor_assigned_class_keys, normalize_class_key,
};
use crate::calendar::shift_ymd_days;
use crate::db::{
    DbState, constant_time_eq_bytes, generate_uuid_v4, now_utc_iso, sha256_hex_str,
};
use crate::local_ai::ensure_db_unlocked;

const STUDENT_PORTAL_HTML: &str = include_str!("student_portal.html");
const ASSESSMENT_HKDF_INFO: &[u8] = b"sigurubk-assessment-v1";
const SYNC_REQ_HKDF_INFO: &[u8] = b"sigurubk-sync-req-v1";
const SYNC_RESP_HKDF_INFO: &[u8] = b"sigurubk-sync-resp-v1";
const PREFERRED_PORT: u16 = 43780;
const SYNC_DISCOVERY_PORT: u16 = 43781;
const SYNC_DISCOVERY_MAGIC: &str = "SIGURUBK_DISCOVER_V1";
const MAX_SUBMIT_BODY_BYTES: usize = 256 * 1024;
const MAX_SYNC_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_SYNC_FAILED_ATTEMPTS: usize = 5;
const LAN_HTTP_WORKERS: usize = 6;
const LAN_HTTP_QUEUE_CAP: usize = 64;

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
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub counselor_id: Option<String>,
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
    pub session_token: String,
    pub device_name: String,
    pub target_role: String,
    pub counselor_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSyncHost {
    pub peer_url: String,
    pub device_name: String,
    pub school_name: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncDiscoveryBeacon {
    proto: String,
    device_name: String,
    school_name: String,
    port: u16,
    server_pk: String,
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
pub type StopCallback = Arc<dyn Fn() + Send + Sync>;

struct RunningServer {
    port: u16,
    server_pk: String,
    pairing_code: String,
    session_token: String,
    device_name: String,
    target_role: String,
    counselor_id: Option<String>,
    session_meta: StartLanSessionInput,
    ips: Vec<LanIpOption>,
    stop_flag: Arc<AtomicBool>,
    submission_count: Arc<AtomicUsize>,
    server: Arc<Server>,
    worker: Option<JoinHandle<()>>,
    workers: Vec<JoinHandle<()>>,
    discovery_worker: Option<JoinHandle<()>>,
}

impl RunningServer {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        self.server.unblock();
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
        for handle in self.workers.drain(..) {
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
            session_token: self.session_token.clone(),
            device_name: self.device_name.clone(),
            target_role: self.target_role.clone(),
            counselor_id: self.counselor_id.clone(),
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
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "State server LAN sedang sibuk.".to_string())?;
        if let Some(srv) = guard.as_ref() {
            if !srv.stop_flag.load(Ordering::SeqCst) {
                return Ok(srv.status());
            }
            if let Some(stopped) = guard.take() {
                stopped.shutdown();
            }
        }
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
            session_token: String::new(),
            device_name: resolve_device_name(),
            target_role: String::new(),
            counselor_id: None,
        })
    }

    pub fn start_session(
        &self,
        input: StartLanSessionInput,
        conn_arc: Arc<Mutex<Option<Connection>>>,
        on_submit: Option<SubmitCallback>,
        on_stop: Option<StopCallback>,
    ) -> Result<LanSessionStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "State server LAN sedang sibuk.".to_string())?;
        if let Some(prev) = guard.take() {
            prev.shutdown();
        }
        let running = spawn_lan_server_inner(input, conn_arc, on_submit, on_stop)?;
        let status = running.status();
        *guard = Some(running);
        Ok(status)
    }

    pub fn start_session_when_unlocked(
        &self,
        db_state: &DbState,
        input: StartLanSessionInput,
        on_submit: Option<SubmitCallback>,
        on_stop: Option<StopCallback>,
    ) -> Result<LanSessionStatus, String> {
        ensure_db_unlocked(db_state)?;
        if db_state.is_demo_mode() {
            return Err("Mode Demo aktif: berbagi QR & sinkronisasi LAN Wi-Fi dinonaktifkan sementara.".to_string());
        }
        self.start_session(input, db_state.shared_conn(), on_submit, on_stop)
    }

    pub fn stop_sync(&self) {
        if let Ok(mut guard) = self.inner.lock()
            && let Some(srv) = guard.take()
        {
            srv.shutdown();
        }
    }

    pub fn status_when_unlocked(&self, db_state: &DbState) -> Result<LanSessionStatus, String> {
        ensure_db_unlocked(db_state)?;
        self.status()
    }

    pub fn stop_when_unlocked(&self, db_state: &DbState) -> Result<(), String> {
        ensure_db_unlocked(db_state)?;
        self.stop_sync();
        Ok(())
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

struct SharedAeadParams<'a> {
    aad: &'a [u8; 64],
    nonce: &'a [u8; 12],
    hkdf_info: &'a [u8],
    psk: Option<&'a [u8]>,
}

fn aead_with_shared(
    sk: &StaticSecret,
    other_pk: &PublicKey,
    params: &SharedAeadParams<'_>,
    payload: &[u8],
    encrypt: bool,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let shared = Zeroizing::new(sk.diffie_hellman(other_pk).to_bytes());
    if shared.iter().all(|&b| b == 0) {
        return Err("Pertukaran kunci X25519 ditolak.".to_string());
    }

    let mut ikm = Zeroizing::new(Vec::with_capacity(32 + params.psk.map_or(0, |p| p.len())));
    ikm.extend_from_slice(&*shared);
    if let Some(psk_bytes) = params.psk {
        ikm.extend_from_slice(psk_bytes);
    }

    let mut aead_key = Zeroizing::new([0u8; 32]);
    let hk = Hkdf::<Sha256>::new(Some(params.nonce), &ikm);
    hk.expand(params.hkdf_info, &mut *aead_key)
        .map_err(|_| "Gagal menurunkan kunci simetris HKDF-SHA256.".to_string())?;

    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*aead_key));
    let out = if encrypt {
        cipher
            .encrypt(
                Nonce::from_slice(params.nonce),
                Payload {
                    msg: payload,
                    aad: params.aad,
                },
            )
            .map_err(|_| "Gagal mengenkripsi paket data.".to_string())?
    } else {
        cipher
            .decrypt(
                Nonce::from_slice(params.nonce),
                Payload {
                    msg: payload,
                    aad: params.aad,
                },
            )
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
        &SharedAeadParams {
            aad: &aad,
            nonce: &nonce_arr,
            hkdf_info: ASSESSMENT_HKDF_INFO,
            psk: None,
        },
        &ct_bytes,
        false,
    )
}

#[derive(Clone, Default, Deserialize, Serialize)]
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
    birth_place: String,
    #[serde(default)]
    birth_date: String,
    #[serde(default)]
    address: String,
    #[serde(default)]
    parent_name: String,
    #[serde(default)]
    parent_phone: String,
    #[serde(default)]
    father_or_guardian_name: String,
    #[serde(default)]
    mother_name: String,
    #[serde(default)]
    father_or_guardian_wa: String,
    #[serde(default)]
    mother_wa: String,
    #[serde(default)]
    parent_status: String,
    #[serde(default)]
    living_with: String,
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
    #[serde(default)]
    updated_at: String,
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
    #[serde(default)]
    updated_at: String,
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
    #[serde(default)]
    updated_at: String,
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
    #[serde(default)]
    updated_at: String,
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
    #[serde(default)]
    updated_at: String,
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
    #[serde(default)]
    updated_at: String,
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

pub fn normalize_pairing_code_6(raw: &str) -> Result<String, String> {
    let clean: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return Err("Kode pasangan harus terdiri dari tepat 6 digit angka.".to_string());
    }
    Ok(clean)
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

pub fn list_ips_when_unlocked(db_state: &DbState) -> Result<Vec<LanIpOption>, String> {
    ensure_db_unlocked(db_state)?;
    Ok(detect_lan_ips())
}

pub fn discover_sync_hosts_when_unlocked(
    db_state: &DbState,
) -> Result<Vec<DiscoveredSyncHost>, String> {
    ensure_db_unlocked(db_state)?;
    discover_sync_hosts()
}

pub fn discover_sync_hosts() -> Result<Vec<DiscoveredSyncHost>, String> {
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
                };
                let replace = match by_pk.get(&beacon.server_pk) {
                    None => true,
                    Some((was_loopback, _)) => *was_loopback && !is_loopback,
                };
                if replace {
                    by_pk.insert(beacon.server_pk, (is_loopback, entry));
                }
            }
            Err(_) => continue,
        }
    }

    let mut list: Vec<DiscoveredSyncHost> = by_pk.into_values().map(|(_, h)| h).collect();
    list.sort_by(|a, b| {
        a.school_name
            .cmp(&b.school_name)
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
        return false;
    }
    let cur_since = norm_sync_ts(since);
    if cur_since.is_empty() {
        return true;
    }
    if date_only || val.len() <= 10 {
        let val_date: String = val.chars().take(10).collect();
        let since_date: String = cur_since.chars().take(10).collect();
        // Toleransi -1 hari mencegah data tanggal lokal (YYYY-MM-DD) terlewat saat pergantian hari UTC.
        let min_date = shift_ymd_days(&since_date, -1).unwrap_or(since_date);
        val_date >= min_date
    } else {
        val >= cur_since
    }
}

fn incoming_wins_lww(existing_updated_at: &str, incoming_updated_at: &str) -> bool {
    let cur = norm_sync_ts(existing_updated_at);
    let inc = norm_sync_ts(incoming_updated_at);
    if cur.is_empty() {
        return true;
    }
    if inc.is_empty() {
        return false;
    }
    inc >= cur
}

fn entity_since_matches(updated_at: &str, fallback_date: &str, since: &str) -> bool {
    if !updated_at.trim().is_empty() {
        sync_ts_matches(updated_at, since, false)
    } else {
        sync_ts_matches(fallback_date, since, true)
    }
}

fn extract_sync_delta_from_conn(conn: &Connection, since: &str) -> Result<SyncDeltaPayload, String> {
    extract_sync_delta_from_conn_scoped(conn, since, None)
}

fn extract_sync_delta_from_conn_scoped(
    conn: &Connection,
    since: &str,
    allowed_classes: Option<&HashSet<String>>,
) -> Result<SyncDeltaPayload, String> {
    let mut id_to_dto: HashMap<i64, SyncStudentDto> = HashMap::new();
    let mut id_to_key: HashMap<i64, String> = HashMap::new();
    let mut selected_students: HashMap<String, SyncStudentDto> = HashMap::new();

    {
        let mut stmt = conn
            .prepare(
                "SELECT id, nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                        birth_place_date, birth_place, birth_date, address, parent_name, parent_phone,
                        father_or_guardian_name, mother_name, father_or_guardian_wa, mother_wa,
                        parent_status, living_with, family_condition,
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
                        birth_place: r.get(9)?,
                        birth_date: r.get(10)?,
                        address: r.get(11)?,
                        parent_name: r.get(12)?,
                        parent_phone: r.get(13)?,
                        father_or_guardian_name: r.get(14)?,
                        mother_name: r.get(15)?,
                        father_or_guardian_wa: r.get(16)?,
                        mother_wa: r.get(17)?,
                        parent_status: r.get(18)?,
                        living_with: r.get(19)?,
                        family_condition: r.get(20)?,
                        is_kip: r.get(21)?,
                        risk_flag: r.get(22)?,
                        status: r.get(23)?,
                        intervention_status: r.get(24)?,
                        intervention_updated_at: r.get(25)?,
                        created_at: r.get(26)?,
                        updated_at: r.get(27)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat baris siswa.".to_string())?;

        for row in rows {
            let (id, dto) = row.map_err(|_| "Gagal membaca data siswa.".to_string())?;
            if let Some(allowed) = allowed_classes
                && !allowed.contains(&normalize_class_key(&dto.class_name))
            {
                continue;
            }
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
                        symptoms, diagnosis, counseling_approach, summary, follow_up_plan,
                        next_session_date, updated_at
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
                        updated_at: r.get(11)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat konseling.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris konseling.".to_string())?;
            if !entity_since_matches(&item.updated_at, &item.session_date, since) {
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
            .prepare("SELECT student_id, log_date, category, description, points, action_taken, updated_at FROM behavior_logs;")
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
                        updated_at: r.get(6)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat perilaku.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris perilaku.".to_string())?;
            if !entity_since_matches(&item.updated_at, &item.log_date, since) {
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
            .prepare("SELECT student_id, visit_date, attendees, family_condition, findings, agreement, photo_path, updated_at FROM home_visits;")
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
                        updated_at: r.get(7)?,
                    },
                ))
            })
            .map_err(|_| "Gagal memuat home visit.".to_string())?;
        for row in rows {
            let (sid, mut item) = row.map_err(|_| "Gagal membaca baris home visit.".to_string())?;
            if !entity_since_matches(&item.updated_at, &item.visit_date, since) {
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
            .prepare("SELECT letter_number, letter_type, student_id, issue_date, content_json, updated_at FROM generated_letters;")
            .map_err(|_| "Gagal membaca persuratan.".to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(|_| "Gagal memuat persuratan.".to_string())?;
        for row in rows {
            let (num, ltype, sid_opt, issue_date, content_json, updated_at) =
                row.map_err(|_| "Gagal membaca baris persuratan.".to_string())?;
            if !entity_since_matches(&updated_at, &issue_date, since) {
                continue;
            }
            if allowed_classes.is_some()
                && !sid_opt.is_some_and(|sid| id_to_key.contains_key(&sid))
            {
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
                updated_at,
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
            if let Some(allowed) = allowed_classes
                && !allowed.contains(&normalize_class_key(&cls))
            {
                continue;
            }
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
                        contact, reported_at, preferred_time, status, created_at, updated_at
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
                    updated_at: r.get(12)?,
                })
            })
            .map_err(|_| "Gagal memuat kotak masalah.".to_string())?;
        for row in rows {
            let item = row.map_err(|_| "Gagal membaca baris kotak masalah.".to_string())?;
            if let Some(allowed) = allowed_classes
                && !allowed.contains(&normalize_class_key(&item.class_name))
            {
                continue;
            }
            let stamp = if item.reported_at.trim().is_empty() {
                &item.created_at
            } else {
                &item.reported_at
            };
            if entity_since_matches(&item.updated_at, stamp, since) {
                student_inbox.push(item);
            }
        }
    }

    let mut guest_book = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up, updated_at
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
                    r.get::<_, String>(6)?,
                ))
            })
            .map_err(|_| "Gagal memuat buku tamu.".to_string())?;
        for row in rows {
            let (visit_date, visitor_name, visitor_role, sid_opt, purpose, follow_up, updated_at) =
                row.map_err(|_| "Gagal membaca baris buku tamu.".to_string())?;
            if !entity_since_matches(&updated_at, &visit_date, since) {
                continue;
            }
            if allowed_classes.is_some()
                && !sid_opt.is_some_and(|sid| id_to_key.contains_key(&sid))
            {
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
                updated_at,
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

#[derive(Clone, Copy, Default)]
struct ApplySyncStats {
    inserted: usize,
    updated: usize,
    skipped: usize,
}

impl ApplySyncStats {
    fn total_changed(self) -> usize {
        self.inserted + self.updated
    }
}

fn apply_sync_delta_to_conn(
    conn: &Connection,
    payload: &SyncDeltaPayload,
) -> Result<ApplySyncStats, String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|_| "Gagal memulai transaksi sinkronisasi.".to_string())?;

    let result: Result<ApplySyncStats, String> = (|| {
        let mut stats = ApplySyncStats::default();
        let mut key_to_id: HashMap<String, i64> = HashMap::new();
        let mut bio_to_key: HashMap<String, String> = HashMap::new();
        let mut bio_counts: HashMap<String, usize> = HashMap::new();
        let mut cur_ts_by_key: HashMap<String, (i64, String, SyncStudentDto)> = HashMap::new();

        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                            birth_place_date, birth_place, birth_date, address, parent_name, parent_phone,
                            father_or_guardian_name, mother_name, father_or_guardian_wa, mother_wa,
                            parent_status, living_with, family_condition,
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
                            birth_place: r.get(9)?,
                            birth_date: r.get(10)?,
                            address: r.get(11)?,
                            parent_name: r.get(12)?,
                            parent_phone: r.get(13)?,
                            father_or_guardian_name: r.get(14)?,
                            mother_name: r.get(15)?,
                            father_or_guardian_wa: r.get(16)?,
                            mother_wa: r.get(17)?,
                            parent_status: r.get(18)?,
                            living_with: r.get(19)?,
                            family_condition: r.get(20)?,
                            is_kip: r.get(21)?,
                            risk_flag: r.get(22)?,
                            status: r.get(23)?,
                            intervention_status: r.get(24)?,
                            intervention_updated_at: r.get(25)?,
                            created_at: r.get(26)?,
                            updated_at: r.get(27)?,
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
                *bio_counts.entry(bio.clone()).or_insert(0) += 1;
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
            let bio_unique = bio_counts.get(&bio).copied().unwrap_or(0) == 1;
            let matched_key = if cur_ts_by_key.contains_key(&k) {
                Some(k.clone())
            } else if bio_unique && inc.nisn.trim().is_empty() && inc.nis.trim().is_empty() {
                bio_to_key.get(&bio).cloned()
            } else if bio_unique {
                // Jangan tabrak siswa kembar dengan NISN/NIS berbeda; cocokkan bio hanya jika target unik & belum punya NISN/NIS.
                bio_to_key.get(&bio).and_then(|cand| {
                    cur_ts_by_key.get(cand).and_then(|(_, _, prev)| {
                        if prev.nisn.trim().is_empty() && prev.nis.trim().is_empty() {
                            Some(cand.clone())
                        } else {
                            None
                        }
                    })
                })
            } else {
                None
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
                           synced_at = datetime('now'),
                           birth_place = ?20, birth_date = ?21, father_or_guardian_name = ?22,
                           mother_name = ?23, father_or_guardian_wa = ?24, mother_wa = ?25,
                           parent_status = ?26, living_with = ?27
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
                            pick_nonempty(&inc.birth_place, &prev.birth_place),
                            pick_nonempty(&inc.birth_date, &prev.birth_date),
                            pick_nonempty(&inc.father_or_guardian_name, &prev.father_or_guardian_name),
                            pick_nonempty(&inc.mother_name, &prev.mother_name),
                            pick_nonempty(&inc.father_or_guardian_wa, &prev.father_or_guardian_wa),
                            pick_nonempty(&inc.mother_wa, &prev.mother_wa),
                            pick_nonempty(&inc.parent_status, &prev.parent_status),
                            pick_nonempty(&inc.living_with, &prev.living_with),
                        ],
                    )
                    .map_err(|_| "Gagal memperbarui data siswa sinkronisasi.".to_string())?;
                    let mut updated_prev = prev;
                    updated_prev.nisn = next_nisn;
                    updated_prev.nis = next_nis;
                    cur_ts_by_key.insert(mk, (eid, inc_ts.clone(), updated_prev));
                    stats.updated += 1;
                } else {
                    stats.skipped += 1;
                }
            } else {
                conn.execute(
                    "INSERT INTO students (
                       nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                       birth_place_date, birth_place, birth_date, address, parent_name, parent_phone,
                       father_or_guardian_name, mother_name, father_or_guardian_wa, mother_wa,
                       parent_status, living_with, family_condition,
                       is_kip, risk_flag, status, intervention_status, intervention_updated_at,
                       updated_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,
                       CASE WHEN trim(?26) <> '' THEN ?26 ELSE datetime('now') END,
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
                        inc.birth_place.trim(),
                        inc.birth_date.trim(),
                        inc.address.trim(),
                        inc.parent_name.trim(),
                        inc.parent_phone.trim(),
                        inc.father_or_guardian_name.trim(),
                        inc.mother_name.trim(),
                        inc.father_or_guardian_wa.trim(),
                        inc.mother_wa.trim(),
                        inc.parent_status.trim(),
                        inc.living_with.trim(),
                        inc.family_condition.trim(),
                        inc.is_kip,
                        inc.risk_flag,
                        if inc.status.trim().is_empty() { "active" } else { inc.status.trim() },
                        norm_intv(&inc.intervention_status),
                        norm_sync_ts(&inc.intervention_updated_at),
                        inc_ts,
                    ],
                )
                .map_err(|_| "Gagal menambahkan siswa sinkronisasi.".to_string())?;
                let new_id = conn.last_insert_rowid();
                key_to_id.insert(k.clone(), new_id);
                *bio_counts.entry(bio.clone()).or_insert(0) += 1;
                bio_to_key.entry(bio).or_insert_with(|| k.clone());
                cur_ts_by_key.insert(k, (new_id, inc_ts, inc.clone()));
                stats.inserted += 1;
            }
        }

        for r in &payload.akpd_responses {
            let Some(&sid) = key_to_id.get(&r.student_key) else {
                stats.skipped += 1;
                continue;
            };
            let cur_row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT submitted_at, package_key, answers_json FROM akpd_responses WHERE academic_year = ?1 AND student_id = ?2 LIMIT 1;",
                    params![r.academic_year, sid],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok();
            let existed = cur_row.is_some();
            let inc_sub = norm_sync_ts(&r.submitted_at);
            if let Some((prev_ts, prev_pkg, prev_ans)) = cur_row {
                let prev_sub = norm_sync_ts(&prev_ts);
                if prev_sub > inc_sub
                    || (prev_sub == inc_sub && prev_pkg == r.package_key && prev_ans == r.answers_json)
                {
                    stats.skipped += 1;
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
            if existed {
                stats.updated += 1;
            } else {
                stats.inserted += 1;
            }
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
                    stats.skipped += 1;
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
                stats.updated += 1;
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
                stats.inserted += 1;
            }
        }

        for c in &payload.counseling_records {
            let Some(&sid) = key_to_id.get(&c.student_key) else {
                stats.skipped += 1;
                continue;
            };
            let cur_row: Option<(i64, String, String, String, String)> = conn
                .query_row(
                    "SELECT id, summary, follow_up_plan, next_session_date, updated_at FROM counseling_records
                     WHERE student_id = ?1 AND session_date = ?2 AND session_number = ?3 AND service_type = ?4
                     LIMIT 1;",
                    params![sid, c.session_date, c.session_number, c.service_type],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&c.updated_at);
            if let Some((cid, prev_sum, prev_plan, prev_next, prev_updated)) = cur_row {
                let identical = prev_sum == c.summary
                    && prev_plan == c.follow_up_plan
                    && prev_next == c.next_session_date;
                if identical || !incoming_wins_lww(&prev_updated, &inc_updated) {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE counseling_records SET
                       referral_source = ?1, symptoms = ?2, diagnosis = ?3, counseling_approach = ?4,
                       summary = ?5, follow_up_plan = ?6, next_session_date = ?7,
                       updated_at = CASE WHEN trim(?8) <> '' THEN ?8 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?9;",
                    params![
                        c.referral_source, c.symptoms, c.diagnosis, c.counseling_approach,
                        c.summary, c.follow_up_plan, c.next_session_date, inc_updated, cid,
                    ],
                )
                .map_err(|_| "Gagal memperbarui konseling sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO counseling_records (
                       student_id, session_date, session_number, service_type, referral_source,
                       symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date,
                       updated_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,
                       CASE WHEN trim(?12) <> '' THEN ?12 ELSE datetime('now') END,
                       datetime('now'));",
                    params![
                        sid, c.session_date, c.session_number, c.service_type, c.referral_source,
                        c.symptoms, c.diagnosis, c.counseling_approach, c.summary, c.follow_up_plan,
                        c.next_session_date, inc_updated,
                    ],
                )
                .map_err(|_| "Gagal menyalin konseling sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for ib in &payload.student_inbox {
            let stamp_date: String = if !ib.reported_at.trim().is_empty() {
                ib.reported_at.trim().chars().take(10).collect()
            } else {
                ib.created_at.trim().chars().take(10).collect()
            };
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, status, contact, updated_at FROM student_inbox
                     WHERE lower(trim(student_name)) = lower(trim(?1))
                       AND lower(trim(class_name)) = lower(trim(?2))
                       AND lower(trim(category)) = lower(trim(?3))
                       AND lower(trim(message)) = lower(trim(?4))
                       AND substr(CASE WHEN trim(reported_at) <> '' THEN reported_at ELSE created_at END, 1, 10) = ?5
                     LIMIT 1;",
                    params![ib.student_name, ib.class_name, ib.category, ib.message, stamp_date],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&ib.updated_at);
            if let Some((iid, prev_status, prev_contact, prev_updated)) = cur_row {
                let identical = prev_status == ib.status && prev_contact == ib.contact;
                if identical || !incoming_wins_lww(&prev_updated, &inc_updated) {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE student_inbox SET
                       nisn = CASE WHEN trim(?1) <> '' THEN trim(?1) ELSE nisn END,
                       nis = CASE WHEN trim(?2) <> '' THEN trim(?2) ELSE nis END,
                       urgency = ?3, contact = ?4, preferred_time = ?5, status = ?6,
                       updated_at = CASE WHEN trim(?7) <> '' THEN ?7 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?8;",
                    params![ib.nisn, ib.nis, ib.urgency, ib.contact, ib.preferred_time, ib.status, inc_updated, iid],
                )
                .map_err(|_| "Gagal memperbarui kotak masalah sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO student_inbox (
                       student_name, class_name, nisn, nis, category, message,
                       urgency, contact, reported_at, preferred_time, status, created_at, updated_at, synced_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,
                       CASE WHEN trim(?12) <> '' THEN ?12 ELSE datetime('now') END,
                       CASE WHEN trim(?13) <> '' THEN ?13 ELSE datetime('now') END,
                       datetime('now'));",
                    params![
                        ib.student_name.trim(), ib.class_name.trim(), ib.nisn.trim(), ib.nis.trim(),
                        ib.category.trim(), ib.message.trim(), ib.urgency, ib.contact, ib.reported_at,
                        ib.preferred_time, ib.status, norm_sync_ts(&ib.created_at), inc_updated,
                    ],
                )
                .map_err(|_| "Gagal menyalin kotak masalah sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for b in &payload.behavior_logs {
            let Some(&sid) = key_to_id.get(&b.student_key) else {
                stats.skipped += 1;
                continue;
            };
            let cur_row: Option<(i64, i64, String, String)> = conn
                .query_row(
                    "SELECT id, points, action_taken, updated_at FROM behavior_logs
                     WHERE student_id = ?1 AND log_date = ?2 AND category = ?3 AND lower(trim(description)) = lower(trim(?4))
                     LIMIT 1;",
                    params![sid, b.log_date, b.category, b.description],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&b.updated_at);
            if let Some((bid, prev_pts, prev_act, prev_updated)) = cur_row {
                if (prev_pts == b.points && prev_act == b.action_taken)
                    || !incoming_wins_lww(&prev_updated, &inc_updated)
                {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE behavior_logs SET
                       points = ?1, action_taken = ?2,
                       updated_at = CASE WHEN trim(?3) <> '' THEN ?3 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?4;",
                    params![b.points, b.action_taken, inc_updated, bid],
                )
                .map_err(|_| "Gagal memperbarui perilaku sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken, updated_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,CASE WHEN trim(?7) <> '' THEN ?7 ELSE datetime('now') END,datetime('now'));",
                    params![sid, b.log_date, b.category, b.description, b.points, b.action_taken, inc_updated],
                )
                .map_err(|_| "Gagal menyalin perilaku sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for h in &payload.home_visits {
            let Some(&sid) = key_to_id.get(&h.student_key) else {
                stats.skipped += 1;
                continue;
            };
            let cur_row: Option<(i64, String, String, String, String)> = conn
                .query_row(
                    "SELECT id, family_condition, findings, agreement, updated_at FROM home_visits
                     WHERE student_id = ?1 AND visit_date = ?2 AND lower(trim(attendees)) = lower(trim(?3))
                     LIMIT 1;",
                    params![sid, h.visit_date, h.attendees],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&h.updated_at);
            if let Some((hid, prev_fc, prev_f, prev_ag, prev_updated)) = cur_row {
                if (prev_fc == h.family_condition && prev_f == h.findings && prev_ag == h.agreement)
                    || !incoming_wins_lww(&prev_updated, &inc_updated)
                {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE home_visits SET
                       family_condition = ?1, findings = ?2, agreement = ?3, photo_path = ?4,
                       updated_at = CASE WHEN trim(?5) <> '' THEN ?5 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?6;",
                    params![h.family_condition, h.findings, h.agreement, h.photo_path, inc_updated, hid],
                )
                .map_err(|_| "Gagal memperbarui home visit sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO home_visits (student_id, visit_date, attendees, family_condition, findings, agreement, photo_path, updated_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,CASE WHEN trim(?8) <> '' THEN ?8 ELSE datetime('now') END,datetime('now'));",
                    params![sid, h.visit_date, h.attendees, h.family_condition, h.findings, h.agreement, h.photo_path, inc_updated],
                )
                .map_err(|_| "Gagal menyalin home visit sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for o in &payload.other_assessments {
            let Some(&sid) = key_to_id.get(&o.student_key) else {
                stats.skipped += 1;
                continue;
            };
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
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE other_assessments SET result_summary = ?1, detail_json = ?2, taken_at = ?3, synced_at = datetime('now')
                     WHERE id = ?4;",
                    params![o.result_summary, o.detail_json, o.taken_at, oid],
                )
                .map_err(|_| "Gagal memperbarui asesmen sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json, taken_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,datetime('now'));",
                    params![sid, o.assessment_type, o.result_summary, o.detail_json, o.taken_at],
                )
                .map_err(|_| "Gagal menyalin asesmen sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for g in &payload.guest_book {
            let sid_opt = g.related_student_key.as_ref().and_then(|k| key_to_id.get(k).copied());
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, purpose, follow_up, updated_at FROM guest_book
                     WHERE visit_date = ?1
                       AND lower(trim(visitor_name)) = lower(trim(?2))
                       AND visitor_role = ?3
                       AND COALESCE(related_student_id, 0) = COALESCE(?4, 0)
                     LIMIT 1;",
                    params![g.visit_date, g.visitor_name, g.visitor_role, sid_opt],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&g.updated_at);
            if let Some((gid, prev_p, prev_fu, prev_updated)) = cur_row {
                if (prev_p == g.purpose && prev_fu == g.follow_up)
                    || !incoming_wins_lww(&prev_updated, &inc_updated)
                {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE guest_book SET
                       purpose = ?1, follow_up = ?2,
                       updated_at = CASE WHEN trim(?3) <> '' THEN ?3 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?4;",
                    params![g.purpose, g.follow_up, inc_updated, gid],
                )
                .map_err(|_| "Gagal memperbarui buku tamu sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO guest_book (visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up, updated_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,?6,CASE WHEN trim(?7) <> '' THEN ?7 ELSE datetime('now') END,datetime('now'));",
                    params![g.visit_date, g.visitor_name.trim(), g.visitor_role, sid_opt, g.purpose, g.follow_up, inc_updated],
                )
                .map_err(|_| "Gagal menyalin buku tamu sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        for l in &payload.generated_letters {
            let sid_opt = l.student_key.as_ref().and_then(|k| key_to_id.get(k).copied());
            let cur_row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT id, letter_type, content_json, updated_at FROM generated_letters WHERE trim(letter_number) = trim(?1) AND issue_date = ?2 LIMIT 1;",
                    params![l.letter_number, l.issue_date],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok();
            let inc_updated = norm_sync_ts(&l.updated_at);
            if let Some((lid, prev_lt, prev_cj, prev_updated)) = cur_row {
                if (prev_lt == l.letter_type && prev_cj == l.content_json)
                    || !incoming_wins_lww(&prev_updated, &inc_updated)
                {
                    stats.skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE generated_letters SET
                       letter_type = ?1, student_id = ?2, content_json = ?3,
                       updated_at = CASE WHEN trim(?4) <> '' THEN ?4 ELSE datetime('now') END,
                       synced_at = datetime('now')
                     WHERE id = ?5;",
                    params![l.letter_type, sid_opt, l.content_json, inc_updated, lid],
                )
                .map_err(|_| "Gagal memperbarui surat sinkronisasi.".to_string())?;
                stats.updated += 1;
            } else {
                conn.execute(
                    "INSERT INTO generated_letters (letter_number, letter_type, student_id, issue_date, content_json, updated_at, synced_at)
                     VALUES (?1,?2,?3,?4,?5,CASE WHEN trim(?6) <> '' THEN ?6 ELSE datetime('now') END,datetime('now'));",
                    params![l.letter_number, l.letter_type, sid_opt, l.issue_date, l.content_json, inc_updated],
                )
                .map_err(|_| "Gagal menyalin surat sinkronisasi.".to_string())?;
                stats.inserted += 1;
            }
        }

        Ok(stats)
    })();

    match result {
        Ok(stats) => {
            conn.execute_batch("COMMIT;")
                .map_err(|_| "Gagal menyelesaikan transaksi sinkronisasi.".to_string())?;
            Ok(stats)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub struct SyncAuthState {
    pairing_code: Zeroizing<String>,
    failed_attempts: Mutex<usize>,
}

type DecryptedAuthTuple = (PublicKey, Zeroizing<Vec<u8>>);

impl SyncAuthState {
    pub fn new(pairing_code: &str) -> Result<Self, String> {
        let clean = normalize_pairing_code_6(pairing_code)?;
        Ok(Self {
            pairing_code: Zeroizing::new(clean),
            failed_attempts: Mutex::new(0),
        })
    }

    pub fn failed_attempts(&self) -> usize {
        self.failed_attempts.lock().map(|g| *g).unwrap_or(MAX_SYNC_FAILED_ATTEMPTS)
    }

    fn decrypt_authenticated_envelope(
        &self,
        body: &[u8],
        server_sk: &StaticSecret,
        server_pk: &PublicKey,
        stop_flag: &AtomicBool,
    ) -> Result<DecryptedAuthTuple, (u16, String, bool)> {
        let mut attempts = self.failed_attempts.lock().map_err(|_| {
            (
                500u16,
                "Kunci autentikasi sinkronisasi sedang sibuk.".to_string(),
                false,
            )
        })?;
        if stop_flag.load(Ordering::SeqCst) || *attempts >= MAX_SYNC_FAILED_ATTEMPTS {
            return Err((
                403,
                "Sesi berbagi Wi-Fi telah dihentikan karena batas percobaan kode salah terlampaui.".to_string(),
                false,
            ));
        }

        let auth_result = (|| -> Result<(PublicKey, Zeroizing<Vec<u8>>), String> {
            let envelope: EncryptedEnvelope = serde_json::from_slice(body).map_err(|_| {
                "Sinkronisasi plain-text ditolak. Wajib terenkripsi { epk, nonce, ciphertext }."
                    .to_string()
            })?;
            let client_pk_arr = decode_pubkey32(&envelope.epk, "kunci publik rekan (epk)")?;
            let nonce_arr = decode_nonce12(&envelope.nonce)?;
            let ct_bytes = URL_SAFE_NO_PAD
                .decode(envelope.ciphertext.trim())
                .map_err(|_| "Format ciphertext tidak valid.".to_string())?;
            if ct_bytes.len() < 16 {
                return Err("Ciphertext terlalu pendek atau rusak.".to_string());
            }
            let client_pk = PublicKey::from(client_pk_arr);
            let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
            let plaintext = aead_with_shared(
                server_sk,
                &client_pk,
                &SharedAeadParams {
                    aad: &aad,
                    nonce: &nonce_arr,
                    hkdf_info: SYNC_REQ_HKDF_INFO,
                    psk: Some(self.pairing_code.as_bytes()),
                },
                &ct_bytes,
                false,
            )?;
            Ok((client_pk, plaintext))
        })();

        match auth_result {
            Ok(ok) => {
                *attempts = 0;
                Ok(ok)
            }
            Err(_) => {
                *attempts += 1;
                let cur = *attempts;
                if cur >= MAX_SYNC_FAILED_ATTEMPTS {
                    stop_flag.store(true, Ordering::SeqCst);
                    Err((
                        401,
                        "Batas 5 kali percobaan kode pasangan salah terlampaui. Sesi berbagi Wi-Fi dihentikan otomatis.".to_string(),
                        true,
                    ))
                } else {
                    Err((
                        401,
                        format!(
                            "Kode pasangan 6 digit tidak valid atau verifikasi gagal (percobaan {cur}/{MAX_SYNC_FAILED_ATTEMPTS})."
                        ),
                        false,
                    ))
                }
            }
        }
    }

    fn encrypt_response_bytes(
        &self,
        client_pk: &PublicKey,
        server_sk: &StaticSecret,
        server_pk: &PublicKey,
        plain_bytes: &[u8],
    ) -> Result<SyncResponseEnvelope, String> {
        let mut resp_nonce = [0u8; 12];
        getrandom::fill(&mut resp_nonce)
            .map_err(|_| "Gagal menghasilkan nonce respons sinkronisasi.".to_string())?;
        let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
        let ct = aead_with_shared(
            server_sk,
            client_pk,
            &SharedAeadParams {
                aad: &aad,
                nonce: &resp_nonce,
                hkdf_info: SYNC_RESP_HKDF_INFO,
                psk: Some(self.pairing_code.as_bytes()),
            },
            plain_bytes,
            true,
        )?;
        Ok(SyncResponseEnvelope {
            ok: true,
            nonce: URL_SAFE_NO_PAD.encode(resp_nonce),
            ciphertext: URL_SAFE_NO_PAD.encode(&*ct),
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn pair_device(
        &self,
        body: &[u8],
        server_sk: &StaticSecret,
        server_pk: &PublicKey,
        conn_arc: &Mutex<Option<Connection>>,
        stop_flag: &AtomicBool,
        target_role: &str,
        target_counselor_id: Option<&str>,
        school_name: &str,
    ) -> (u16, Result<(String, String, SyncResponseEnvelope), String>, bool) {
        let (client_pk, plaintext) =
            match self.decrypt_authenticated_envelope(body, server_sk, server_pk, stop_flag) {
                Ok(ok) => ok,
                Err((status, msg, stopped)) => return (status, Err(msg), stopped),
            };

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PairRequestPayload {
            #[serde(default)]
            device_name: String,
            #[serde(default)]
            device_type: String,
        }

        let req_payload: PairRequestPayload = serde_json::from_slice(&plaintext).unwrap_or(PairRequestPayload {
            device_name: String::new(),
            device_type: String::new(),
        });
        let device_name = if req_payload.device_name.trim().is_empty() {
            "Perangkat LAN".to_string()
        } else {
            req_payload.device_name.trim().to_string()
        };
        let device_type = match req_payload.device_type.trim().to_ascii_lowercase().as_str() {
            "" | "mobile" => "mobile",
            "desktop" => "desktop",
            other => {
                return (
                    400,
                    Err(format!("Tipe perangkat tidak valid: '{other}'. Gunakan 'desktop' atau 'mobile'.")),
                    false,
                );
            }
        };

        let device_id = match generate_uuid_v4() {
            Ok(id) => id,
            Err(m) => return (500, Err(m), false),
        };
        let mut secret_raw = [0u8; 24];
        if getrandom::fill(&mut secret_raw).is_err() {
            return (
                500,
                Err("Gagal membuat rahasia perangkat acak.".to_string()),
                false,
            );
        }
        let device_secret = Zeroizing::new(URL_SAFE_NO_PAD.encode(secret_raw));
        let device_secret_hash = sha256_hex_str(&device_secret);
        let now = now_utc_iso();

        {
            let guard = match conn_arc.lock() {
                Ok(g) => g,
                Err(_) => return (500, Err("Kunci database sedang sibuk.".to_string()), false),
            };
            let Some(conn) = guard.as_ref() else {
                return (503, Err("Brankas database sedang terkunci.".to_string()), false);
            };
            let (norm_role, norm_cid) = match normalize_device_role_and_counselor(
                Some(conn),
                Some(target_role),
                target_counselor_id,
            ) {
                Ok(v) => v,
                Err(m) => return (400, Err(m), false),
            };
            if let Err(err) = conn.execute(
                "INSERT INTO paired_devices (
                    device_id, device_name, device_type, role, counselor_id,
                    device_secret_hash, is_revoked, last_sync_at, created_at, updated_at
                 ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7, $7);",
                params![
                    device_id,
                    device_name,
                    device_type,
                    norm_role,
                    norm_cid,
                    device_secret_hash,
                    now
                ],
            ) {
                return (
                    500,
                    Err(format!("Gagal menyimpan perangkat berpasangan: {err}")),
                    false,
                );
            }
        }

        let resp_json = match serde_json::to_vec(&json!({
            "ok": true,
            "deviceId": device_id,
            "deviceSecret": &*device_secret,
            "deviceName": device_name,
            "deviceType": device_type,
            "role": target_role,
            "counselorId": target_counselor_id,
            "schoolName": school_name,
        })) {
            Ok(b) => Zeroizing::new(b),
            Err(_) => {
                return (
                    500,
                    Err("Gagal menyusun respons pairing perangkat.".to_string()),
                    false,
                );
            }
        };

        match self.encrypt_response_bytes(&client_pk, server_sk, server_pk, &resp_json) {
            Ok(env) => (200, Ok((device_id, device_name, env)), false),
            Err(m) => (500, Err(m), false),
        }
    }

    pub fn exchange(
        &self,
        body: &[u8],
        server_sk: &StaticSecret,
        server_pk: &PublicKey,
        conn_arc: &Mutex<Option<Connection>>,
        stop_flag: &AtomicBool,
    ) -> (u16, Result<(usize, SyncResponseEnvelope), String>, bool) {
        self.exchange_with_device_ctx(body, server_sk, server_pk, conn_arc, stop_flag, None, "coordinator", None)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn exchange_with_device_ctx(
        &self,
        body: &[u8],
        server_sk: &StaticSecret,
        server_pk: &PublicKey,
        conn_arc: &Mutex<Option<Connection>>,
        stop_flag: &AtomicBool,
        header_creds: Option<(&str, &str)>,
        session_role: &str,
        session_counselor_id: Option<&str>,
    ) -> (u16, Result<(usize, SyncResponseEnvelope), String>, bool) {
        let (client_pk, plaintext) =
            match self.decrypt_authenticated_envelope(body, server_sk, server_pk, stop_flag) {
                Ok(ok) => ok,
                Err((status, msg, stopped)) => return (status, Err(msg), stopped),
            };

        let incoming: SyncDeltaPayload = match serde_json::from_slice(&plaintext) {
            Ok(v) => v,
            Err(_) => return (400, Err("Payload delta sinkronisasi tidak valid.".to_string()), false),
        };

        let (merged_count, host_delta_json) = {
            let guard = match conn_arc.lock() {
                Ok(g) => g,
                Err(_) => return (500, Err("Kunci database sedang sibuk.".to_string()), false),
            };
            let Some(conn) = guard.as_ref() else {
                return (503, Err("Brankas database sedang terkunci.".to_string()), false);
            };

            let paired_dev = match resolve_exchange_device(conn, header_creds, &incoming.device_id) {
                Ok(v) => v,
                Err((code, msg)) => return (code, Err(msg), false),
            };

            let (effective_role, effective_cid) = if let Some(ref dev) = paired_dev {
                (dev.role.as_str(), dev.counselor_id.as_deref())
            } else {
                (session_role, session_counselor_id)
            };

            if effective_role == "piket" {
                return (
                    403,
                    Err("Peran 'piket' hanya diizinkan mengakses daftar siswa minimal, absensi, dan poin perilaku.".to_string()),
                    false,
                );
            }

            let allowed_classes = if effective_role == "counselor" {
                match counselor_assigned_class_keys(conn, effective_cid, None) {
                    Ok(keys) => keys,
                    Err(m) => return (500, Err(m), false),
                }
            } else {
                None
            };

            if let Some(ref allowed) = allowed_classes {
                for st in &incoming.students {
                    if !allowed.contains(&normalize_class_key(&st.class_name)) {
                        return (
                            403,
                            Err(format!(
                                "Akses ditolak: rombel '{}' berada di luar cakupan Guru BK ini.",
                                st.class_name
                            )),
                            false,
                        );
                    }
                }
                for soc in &incoming.sociometry_sessions {
                    if !allowed.contains(&normalize_class_key(&soc.class_name)) {
                        return (
                            403,
                            Err(format!(
                                "Akses ditolak: sosiometri rombel '{}' berada di luar cakupan Guru BK ini.",
                                soc.class_name
                            )),
                            false,
                        );
                    }
                }
            }

            // Ekstrak delta host sebelum menggabungkan delta peer agar data peer tidak memantul balik.
            let host_delta = match extract_sync_delta_from_conn_scoped(
                conn,
                &incoming.since,
                allowed_classes.as_ref(),
            ) {
                Ok(d) => d,
                Err(m) => return (500, Err(m), false),
            };
            let merged = match apply_sync_delta_to_conn(conn, &incoming) {
                Ok(stats) => stats.total_changed(),
                Err(m) => return (400, Err(m), false),
            };
            if let Some(ref dev) = paired_dev {
                let now = now_utc_iso();
                let _ = conn.execute(
                    "UPDATE paired_devices SET last_sync_at = $1, updated_at = $1 WHERE device_id = $2;",
                    params![now, dev.device_id],
                );
            }
            let json_bytes = match serde_json::to_vec(&host_delta) {
                Ok(b) => Zeroizing::new(b),
                Err(_) => {
                    return (
                        500,
                        Err("Gagal menyusun respons delta sinkronisasi.".to_string()),
                        false,
                    );
                }
            };
            (merged, json_bytes)
        };

        match self.encrypt_response_bytes(&client_pk, server_sk, server_pk, &host_delta_json) {
            Ok(env) => (200, Ok((merged_count, env)), false),
            Err(m) => (500, Err(m), false),
        }
    }
}

pub fn process_sync_exchange_bytes(
    body: &[u8],
    server_sk: &StaticSecret,
    server_pk: &PublicKey,
    pairing_code: &str,
    conn_arc: &Mutex<Option<Connection>>,
) -> Result<(usize, SyncResponseEnvelope), (u16, String)> {
    let auth = SyncAuthState::new(pairing_code).map_err(|m| (400u16, m))?;
    let stop_flag = AtomicBool::new(false);
    let (status, res, _) = auth.exchange(body, server_sk, server_pk, conn_arc, &stop_flag);
    res.map_err(|msg| (status, msg))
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
    pairing_code: &str,
    delta_bytes: &[u8],
) -> Result<EncryptedEnvelope, String> {
    let clean_code = Zeroizing::new(normalize_pairing_code_6(pairing_code)?);
    let client_pk = PublicKey::from(client_sk);
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| "Gagal menghasilkan nonce acak.".to_string())?;
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    let ct = aead_with_shared(
        client_sk,
        server_pk,
        &SharedAeadParams {
            aad: &aad,
            nonce: &nonce,
            hkdf_info: SYNC_REQ_HKDF_INFO,
            psk: Some(clean_code.as_bytes()),
        },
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
    pairing_code: &str,
    resp: &SyncResponseEnvelope,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let clean_code = Zeroizing::new(normalize_pairing_code_6(pairing_code)?);
    let client_pk = PublicKey::from(client_sk);
    let nonce_arr = decode_nonce12(&resp.nonce)?;
    let ct = URL_SAFE_NO_PAD
        .decode(resp.ciphertext.trim())
        .map_err(|_| "Format ciphertext respons sinkronisasi tidak valid.".to_string())?;
    let aad = make_aead_aad(client_pk.as_bytes(), server_pk.as_bytes());
    aead_with_shared(
        client_sk,
        server_pk,
        &SharedAeadParams {
            aad: &aad,
            nonce: &nonce_arr,
            hkdf_info: SYNC_RESP_HKDF_INFO,
            psk: Some(clean_code.as_bytes()),
        },
        &ct,
        false,
    )
}

pub async fn exchange_wifi_sync_with_peer(
    peer_url: &str,
    pairing_code: &str,
    delta_json: &str,
) -> Result<String, String> {
    let clean_code = Zeroizing::new(normalize_pairing_code_6(pairing_code)?);
    let (endpoint, server_pk) = parse_sync_peer_url(peer_url)?;
    let (client_sk, _client_pk, _) = generate_ephemeral_keypair()?;
    let req_envelope =
        build_encrypted_sync_request(&client_sk, &server_pk, &clean_code, delta_json.as_bytes())?;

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
        if let Ok(parsed) = serde_json::from_str::<JsonValue>(&body)
            && let Some(err_msg) = parsed.get("error").and_then(JsonValue::as_str)
        {
            return Err(err_msg.to_string());
        }
        return Err(format!("Perangkat host menolak sinkronisasi ({status}): {body}"));
    }

    let resp_env: SyncResponseEnvelope = res
        .json()
        .await
        .map_err(|_| "Respons sinkronisasi dari host tidak dapat dibaca.".to_string())?;
    let plain = decrypt_sync_response(&client_sk, &server_pk, &clean_code, &resp_env)?;
    String::from_utf8(plain.to_vec())
        .map_err(|_| "Data delta hasil dekripsi bukan UTF-8 yang valid.".to_string())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiSyncExchangeSummary {
    pub pushed_count: usize,
    pub pulled_inserted: usize,
    pub pulled_updated: usize,
    pub pulled_skipped: usize,
    pub synced_at: String,
    pub payload_bytes: usize,
    pub cache_cleared: bool,
}

fn count_sync_payload_items(payload: &SyncDeltaPayload) -> usize {
    payload.students.len()
        + payload.akpd_responses.len()
        + payload.sociometry_sessions.len()
        + payload.counseling_records.len()
        + payload.student_inbox.len()
        + payload.behavior_logs.len()
        + payload.home_visits.len()
        + payload.other_assessments.len()
        + payload.guest_book.len()
        + payload.generated_letters.len()
}

pub async fn exchange_and_merge_wifi_sync_with_peer(
    db_state: &DbState,
    peer_url: &str,
    pairing_code: &str,
    since: &str,
    device_id: &str,
) -> Result<WifiSyncExchangeSummary, String> {
    if db_state.is_demo_mode() {
        return Err("Mode Demo aktif: sinkronisasi LAN Wi-Fi dinonaktifkan sementara.".to_string());
    }
    let (pushed_count, delta_json) = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Brankas database masih terkunci.".to_string())?;
        let mut payload = extract_sync_delta_from_conn(conn, since)?;
        payload.device_id = device_id.to_string();
        let count = count_sync_payload_items(&payload);
        let json = serde_json::to_string(&payload)
            .map_err(|_| "Gagal menyusun payload delta sinkronisasi.".to_string())?;
        (count, Zeroizing::new(json))
    };

    let response_json = exchange_wifi_sync_with_peer(peer_url, pairing_code, &delta_json).await?;
    let remote_delta: SyncDeltaPayload = serde_json::from_str(&response_json)
        .map_err(|_| "Format delta sinkronisasi dari host tidak valid.".to_string())?;
    let payload_bytes = delta_json.len().saturating_add(response_json.len());

    let stats = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Brankas database masih terkunci.".to_string())?;
        apply_sync_delta_to_conn(conn, &remote_delta)?
    };

    let synced_at = format_utc_iso(now_unix_secs())
        .replace('T', " ")
        .chars()
        .take(19)
        .collect();

    Ok(WifiSyncExchangeSummary {
        pushed_count,
        pulled_inserted: stats.inserted,
        pulled_updated: stats.updated,
        pulled_skipped: stats.skipped,
        synced_at,
        payload_bytes,
        cache_cleared: true,
    })
}

fn query_active_students(
    conn: &Connection,
    target_class: &str,
) -> Result<(Vec<String>, Vec<PortalStudentDto>), String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, nisn, nis, full_name, class_name FROM students WHERE lower(trim(status)) IN ('active', 'aktif') ORDER BY class_name ASC, full_name ASC;",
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
            "SELECT full_name, class_name FROM students WHERE id = ?1 AND lower(trim(status)) IN ('active', 'aktif') LIMIT 1;",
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
                .prepare("SELECT id FROM students WHERE lower(trim(status)) IN ('active', 'aktif') AND class_name = ?1;")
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

fn generate_session_token() -> Result<String, String> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(|_| "Gagal membuat token sesi acak.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

#[derive(Clone, Debug)]
struct AuthenticatedDevice {
    device_id: String,
    role: String,
    counselor_id: Option<String>,
}

pub fn normalize_device_role_and_counselor(
    conn: Option<&Connection>,
    role: Option<&str>,
    counselor_id: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let norm_role = role
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "coordinator".to_string());
    match norm_role.as_str() {
        "coordinator" => {
            let cid = counselor_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            Ok(("coordinator".to_string(), cid))
        }
        "piket" => Ok(("piket".to_string(), None)),
        "counselor" => {
            let cid = counselor_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "counselorId wajib diisi untuk peran perangkat 'counselor'.".to_string())?;
            if let Some(c) = conn {
                let exists: bool = c
                    .query_row(
                        "SELECT COUNT(*) > 0 FROM bk_counselors WHERE id = $1 AND deleted_at IS NULL;",
                        [cid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if !exists {
                    return Err(format!("Guru BK dengan ID '{cid}' tidak ditemukan."));
                }
            }
            Ok(("counselor".to_string(), Some(cid.to_string())))
        }
        other => Err(format!(
            "Peran perangkat LAN tidak valid: '{other}'. Gunakan 'coordinator', 'counselor', atau 'piket'."
        )),
    }
}

fn header_value<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str().trim())
        .filter(|v| !v.is_empty())
}

fn verify_paired_device_creds(
    conn: &Connection,
    device_id: &str,
    device_secret: &str,
) -> Result<AuthenticatedDevice, (u16, String)> {
    let row: Option<(String, Option<String>, String, i64)> = conn
        .query_row(
            "SELECT role, counselor_id, device_secret_hash, is_revoked
             FROM paired_devices
             WHERE device_id = $1;",
            [device_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();
    let Some((role, counselor_id, secret_hash, is_revoked)) = row else {
        return Err((401, "Perangkat belum terdaftar atau tidak dikenal.".to_string()));
    };
    if is_revoked != 0 {
        return Err((403, "Akses perangkat ini telah dicabut (revoked).".to_string()));
    }
    let incoming_hash = sha256_hex_str(device_secret);
    if !constant_time_eq_bytes(incoming_hash.as_bytes(), secret_hash.as_bytes()) {
        return Err((401, "Kunci rahasia perangkat tidak cocok.".to_string()));
    }
    Ok(AuthenticatedDevice {
        device_id: device_id.to_string(),
        role,
        counselor_id,
    })
}

fn authenticate_paired_device(
    req: &Request,
    conn: &Connection,
) -> Result<AuthenticatedDevice, (u16, String)> {
    let Some(device_id) = header_value(req, "X-Device-Id") else {
        return Err((
            401,
            "Header autentikasi perangkat X-Device-Id wajib disertakan.".to_string(),
        ));
    };
    let Some(device_secret) = header_value(req, "X-Device-Secret") else {
        return Err((
            401,
            "Header autentikasi perangkat X-Device-Secret wajib disertakan.".to_string(),
        ));
    };
    verify_paired_device_creds(conn, device_id, device_secret)
}

fn resolve_exchange_device(
    conn: &Connection,
    header_creds: Option<(&str, &str)>,
    incoming_device_id: &str,
) -> Result<Option<AuthenticatedDevice>, (u16, String)> {
    if let Some((did, sec)) = header_creds {
        return verify_paired_device_creds(conn, did, sec).map(Some);
    }
    let clean_id = incoming_device_id.trim();
    if clean_id.is_empty() {
        return Ok(None);
    }
    let existing: Option<i64> = conn
        .query_row(
            "SELECT is_revoked FROM paired_devices WHERE device_id = $1;",
            [clean_id],
            |r| r.get(0),
        )
        .ok();
    if let Some(is_revoked) = existing {
        if is_revoked != 0 {
            return Err((403, "Akses perangkat ini telah dicabut (revoked).".to_string()));
        }
        return Err((
            401,
            "Perangkat terdaftar wajib menyertakan header X-Device-Id dan X-Device-Secret."
                .to_string(),
        ));
    }
    Ok(None)
}

fn read_bounded_body(req: &mut Request, max_bytes: usize) -> Result<Vec<u8>, (u16, String)> {
    let mut body = Vec::new();
    req.as_reader()
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| (400u16, "Gagal membaca isi permintaan.".to_string()))?;
    if body.len() > max_bytes {
        return Err((413u16, "Ukuran payload melebihi batas maksimum.".to_string()));
    }
    Ok(body)
}

fn touch_device_last_sync(conn: &Connection, device_id: &str) {
    let now = now_utc_iso();
    let _ = conn.execute(
        "UPDATE paired_devices SET last_sync_at = $1, updated_at = $1 WHERE device_id = $2;",
        params![now, device_id],
    );
}

fn ensure_student_in_allowed_classes(
    conn: &Connection,
    student_id: Option<i64>,
    student_uuid: Option<&str>,
    allowed_classes: &HashSet<String>,
) -> Result<(), (u16, String)> {
    let clean_uuid = student_uuid.map(str::trim).filter(|s| !s.is_empty());
    let cls: Option<String> = if let Some(uuid) = clean_uuid {
        conn.query_row(
            "SELECT class_name FROM students WHERE sync_uuid = $1 AND deleted_at IS NULL LIMIT 1;",
            [uuid],
            |r| r.get(0),
        )
        .ok()
    } else if let Some(sid) = student_id.filter(|&id| id > 0) {
        conn.query_row(
            "SELECT class_name FROM students WHERE id = $1 AND deleted_at IS NULL LIMIT 1;",
            [sid],
            |r| r.get(0),
        )
        .ok()
    } else {
        None
    };
    if let Some(class_name) = cls
        && !allowed_classes.contains(&normalize_class_key(&class_name))
    {
        return Err((
            403,
            format!("Akses ditolak: siswa kelas '{class_name}' di luar rombel asuh Anda."),
        ));
    }
    Ok(())
}

fn extract_request_session_token(req: &Request) -> Option<String> {
    if let Some(header) = req
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Session-Token"))
    {
        let val = header.value.as_str().trim();
        if !val.is_empty() {
            return Some(val.to_string());
        }
    }
    if let Some((_, query)) = req.url().split_once('?') {
        for (key, val) in url::form_urlencoded::parse(query.as_bytes()) {
            if key == "token" || key == "t" {
                let clean = val.trim();
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

fn verify_portal_session_token(req: &Request, expected: &str) -> bool {
    !expected.is_empty()
        && extract_request_session_token(req)
            .is_some_and(|tok| constant_time_eq_bytes(tok.as_bytes(), expected.as_bytes()))
}

struct LanRequestCtx {
    server_sk: StaticSecret,
    server_pk: PublicKey,
    session: StartLanSessionInput,
    target_role: String,
    target_counselor_id: Option<String>,
    conn_arc: Arc<Mutex<Option<Connection>>>,
    submission_count: Arc<AtomicUsize>,
    sync_auth: Option<Arc<SyncAuthState>>,
    session_token: String,
    stop_flag: Arc<AtomicBool>,
    server: Arc<Server>,
    on_submit: Option<SubmitCallback>,
    on_stop: Option<StopCallback>,
}

fn with_authenticated_device<F>(mut req: Request, ctx: &LanRequestCtx, f: F)
where
    F: FnOnce(&mut Request, &Connection, AuthenticatedDevice) -> (u16, JsonValue),
{
    if ctx.session.assessment_type != "SYNC" {
        let _ = req.respond(build_json_response(
            403,
            &json!({ "ok": false, "error": "Server LAN tidak sedang dalam mode sinkronisasi perangkat." }),
        ));
        return;
    }
    let guard = match ctx.conn_arc.lock() {
        Ok(g) => g,
        Err(_) => {
            let _ = req.respond(build_json_response(
                500,
                &json!({ "ok": false, "error": "Database sedang tidak tersedia." }),
            ));
            return;
        }
    };
    let Some(conn) = guard.as_ref() else {
        let _ = req.respond(build_json_response(
            503,
            &json!({ "ok": false, "error": "Brankas database sedang terkunci." }),
        ));
        return;
    };
    let dev = match authenticate_paired_device(&req, conn) {
        Ok(d) => d,
        Err((code, msg)) => {
            let _ = req.respond(build_json_response(code, &json!({ "ok": false, "error": msg })));
            return;
        }
    };
    let (status, payload) = f(&mut req, conn, dev);
    let _ = req.respond(build_json_response(status, &payload));
}

fn handle_sensitive_bk_device_get(
    conn: &Connection,
    dev: &AuthenticatedDevice,
    endpoint_kind: &str,
) -> (u16, JsonValue) {
    if dev.role == "piket" {
        return (
            403,
            json!({
                "ok": false,
                "error": "Akses ditolak (403): peran 'piket' tidak diizinkan mengakses data konseling, jurnal, dokumen kasus, asesmen, atau sosiometri."
            }),
        );
    }
    let allowed_classes = if dev.role == "counselor" {
        match counselor_assigned_class_keys(conn, dev.counselor_id.as_deref(), None) {
            Ok(keys) => keys,
            Err(m) => return (500, json!({ "ok": false, "error": m })),
        }
    } else {
        None
    };

    let in_scope = |class_name: &str| -> bool {
        allowed_classes
            .as_ref()
            .is_none_or(|keys| keys.contains(&normalize_class_key(class_name)))
    };

    let items: Result<Vec<JsonValue>, String> = match endpoint_kind {
        "counseling" => (|| {
            let mut stmt = conn
                .prepare(
                    "SELECT c.id, c.student_id, COALESCE(s.sync_uuid, ''), s.full_name, s.class_name,
                            c.session_date, c.session_number, c.service_type, c.summary, c.updated_at
                     FROM counseling_records c
                     JOIN students s ON s.id = c.student_id
                     WHERE s.deleted_at IS NULL
                     ORDER BY c.session_date DESC, c.id DESC;",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(4)?,
                        json!({
                            "id": r.get::<_, i64>(0)?,
                            "studentId": r.get::<_, i64>(1)?,
                            "studentUuid": r.get::<_, String>(2)?,
                            "studentName": r.get::<_, String>(3)?,
                            "className": r.get::<_, String>(4)?,
                            "sessionDate": r.get::<_, String>(5)?,
                            "sessionNumber": r.get::<_, i64>(6)?,
                            "serviceType": r.get::<_, String>(7)?,
                            "summary": r.get::<_, String>(8)?,
                            "updatedAt": r.get::<_, String>(9)?,
                        }),
                    ))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows
                .filter_map(Result::ok)
                .filter(|(cls, _)| in_scope(cls))
                .map(|(_, val)| val)
                .collect())
        })(),
        "journals" => (|| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, tanggal, bidang_layanan, komponen_layanan, jenis_kegiatan,
                            sasaran, uraian_kegiatan, counselor_id, updated_at
                     FROM bk_journals
                     WHERE deleted_at IS NULL
                     ORDER BY tanggal DESC, id DESC;",
                )
                .map_err(|e| e.to_string())?;
            let cid_filter = dev.counselor_id.as_deref();
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(5)?,
                        r.get::<_, Option<String>>(7)?,
                        json!({
                            "id": r.get::<_, i64>(0)?,
                            "tanggal": r.get::<_, String>(1)?,
                            "bidangLayanan": r.get::<_, String>(2)?,
                            "komponenLayanan": r.get::<_, String>(3)?,
                            "jenisKegiatan": r.get::<_, String>(4)?,
                            "sasaran": r.get::<_, String>(5)?,
                            "uraianKegiatan": r.get::<_, String>(6)?,
                            "counselorId": r.get::<_, Option<String>>(7)?,
                            "updatedAt": r.get::<_, String>(8)?,
                        }),
                    ))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows
                .filter_map(Result::ok)
                .filter(|(sasaran, row_cid, _)| {
                    if dev.role != "counselor" {
                        return true;
                    }
                    row_cid.as_deref() == cid_filter || in_scope(sasaran)
                })
                .map(|(_, _, val)| val)
                .collect())
        })(),
        "case_documents" => (|| {
            let mut stmt = conn
                .prepare(
                    "SELECT d.id, d.doc_type, d.document_number, d.student_id, COALESCE(s.class_name, ''),
                            d.event_date, d.summary, d.counselor_id, d.share_with_parent, d.updated_at
                     FROM bk_case_documents d
                     LEFT JOIN students s ON s.id = d.student_id
                     WHERE d.deleted_at IS NULL
                     ORDER BY d.event_date DESC, d.id DESC;",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(7)?,
                        json!({
                            "id": r.get::<_, i64>(0)?,
                            "docType": r.get::<_, String>(1)?,
                            "documentNumber": r.get::<_, String>(2)?,
                            "studentId": r.get::<_, Option<i64>>(3)?,
                            "className": r.get::<_, String>(4)?,
                            "eventDate": r.get::<_, String>(5)?,
                            "summary": r.get::<_, String>(6)?,
                            "counselorId": r.get::<_, Option<String>>(7)?,
                            "shareWithParent": r.get::<_, i64>(8)? != 0,
                            "updatedAt": r.get::<_, String>(9)?,
                        }),
                    ))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows
                .filter_map(Result::ok)
                .filter(|(cls, row_cid, _)| {
                    if dev.role != "counselor" {
                        return true;
                    }
                    row_cid.as_deref() == dev.counselor_id.as_deref() || (!cls.is_empty() && in_scope(cls))
                })
                .map(|(_, _, val)| val)
                .collect())
        })(),
        "assessments" => (|| {
            let mut stmt = conn
                .prepare(
                    "SELECT a.id, a.academic_year, a.student_id, s.full_name, s.class_name,
                            a.package_key, a.score_pribadi, a.score_sosial, a.score_belajar, a.score_karier, a.submitted_at
                     FROM akpd_responses a
                     JOIN students s ON s.id = a.student_id
                     WHERE s.deleted_at IS NULL
                     ORDER BY a.submitted_at DESC, a.id DESC;",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(4)?,
                        json!({
                            "id": r.get::<_, i64>(0)?,
                            "academicYear": r.get::<_, String>(1)?,
                            "studentId": r.get::<_, i64>(2)?,
                            "studentName": r.get::<_, String>(3)?,
                            "className": r.get::<_, String>(4)?,
                            "packageKey": r.get::<_, String>(5)?,
                            "scorePribadi": r.get::<_, i64>(6)?,
                            "scoreSosial": r.get::<_, i64>(7)?,
                            "scoreBelajar": r.get::<_, i64>(8)?,
                            "scoreKarier": r.get::<_, i64>(9)?,
                            "submittedAt": r.get::<_, String>(10)?,
                        }),
                    ))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows
                .filter_map(Result::ok)
                .filter(|(cls, _)| in_scope(cls))
                .map(|(_, val)| val)
                .collect())
        })(),
        "sociometry" => (|| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, academic_year, class_name, title, criteria_question, max_choices, created_at
                     FROM sociometry_sessions
                     WHERE deleted_at IS NULL
                     ORDER BY id DESC;",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(2)?,
                        json!({
                            "id": r.get::<_, i64>(0)?,
                            "academicYear": r.get::<_, String>(1)?,
                            "className": r.get::<_, String>(2)?,
                            "title": r.get::<_, String>(3)?,
                            "criteriaQuestion": r.get::<_, String>(4)?,
                            "maxChoices": r.get::<_, i64>(5)?,
                            "createdAt": r.get::<_, String>(6)?,
                        }),
                    ))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows
                .filter_map(Result::ok)
                .filter(|(cls, _)| in_scope(cls))
                .map(|(_, val)| val)
                .collect())
        })(),
        _ => Err("Endpoint BK tidak dikenal.".to_string()),
    };

    match items {
        Ok(list) => {
            touch_device_last_sync(conn, &dev.device_id);
            (200, json!({ "ok": true, "role": dev.role, "items": list }))
        }
        Err(msg) => (500, json!({ "ok": false, "error": msg })),
    }
}

fn handle_request(mut req: Request, ctx: &LanRequestCtx) {
    let path = req.url().split('?').next().unwrap_or("/");
    let method = req.method().clone();
    let session = &ctx.session;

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
                &json!({
                    "ok": true,
                    "mode": "SYNC",
                    "schoolName": session.school_name,
                    "role": ctx.target_role,
                    "counselorId": ctx.target_counselor_id,
                }),
            ));
        }
        (Method::Get, "/api/session") => {
            if session.assessment_type == "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "error": "Server sedang dalam mode sinkronisasi." }),
                ));
                return;
            }
            if !verify_portal_session_token(&req, &ctx.session_token) {
                let _ = req.respond(build_json_response(
                    401,
                    &json!({ "error": "Token sesi QR tidak valid atau tidak ditemukan." }),
                ));
                return;
            }
            let guard = match ctx.conn_arc.lock() {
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
            if session.assessment_type == "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "ok": false, "error": "Server sedang dalam mode sinkronisasi." }),
                ));
                return;
            }
            if !verify_portal_session_token(&req, &ctx.session_token) {
                let _ = req.respond(build_json_response(
                    401,
                    &json!({ "ok": false, "error": "Token sesi QR tidak valid atau tidak ditemukan." }),
                ));
                return;
            }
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
                &ctx.server_sk,
                &ctx.server_pk,
                session,
                &ctx.conn_arc,
            ) {
                Ok((student_id, student_name)) => {
                    let count = ctx.submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                    if let Some(cb) = ctx.on_submit.as_ref() {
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
        (Method::Post, "/api/sync/pair") => {
            if session.assessment_type != "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "ok": false, "error": "Server LAN tidak sedang dalam mode sinkronisasi Wi-Fi." }),
                ));
                return;
            }
            let Some(auth) = ctx.sync_auth.as_ref() else {
                let _ = req.respond(build_json_response(
                    503,
                    &json!({ "ok": false, "error": "Autentikasi sesi sinkronisasi belum siap." }),
                ));
                return;
            };
            let body = match read_bounded_body(&mut req, MAX_SYNC_BODY_BYTES) {
                Ok(b) => b,
                Err((code, msg)) => {
                    let _ = req.respond(build_json_response(code, &json!({ "ok": false, "error": msg })));
                    return;
                }
            };
            let (status, result, triggered_stop) = auth.pair_device(
                &body,
                &ctx.server_sk,
                &ctx.server_pk,
                &ctx.conn_arc,
                &ctx.stop_flag,
                &ctx.target_role,
                ctx.target_counselor_id.as_deref(),
                &session.school_name,
            );
            match result {
                Ok((_device_id, device_name, resp_env)) => {
                    let count = ctx.submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                    if let Some(cb) = ctx.on_submit.as_ref() {
                        cb(LanSubmissionEvent {
                            assessment_type: "SYNC_PAIR".to_string(),
                            student_id: count as i64,
                            student_name: format!("Perangkat dipasangkan: {device_name}"),
                            submission_count: count,
                        });
                    }
                    let _ = req.respond(build_json_response(
                        200,
                        &serde_json::to_value(resp_env).unwrap_or_else(|_| json!({ "ok": false })),
                    ));
                }
                Err(msg) => {
                    let _ = req.respond(build_json_response(status, &json!({ "ok": false, "error": msg })));
                    if triggered_stop {
                        ctx.server.unblock();
                        if let Some(cb) = ctx.on_stop.as_ref() {
                            cb();
                        }
                    }
                }
            }
        }
        (Method::Get, "/api/sync/students") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                let allowed_classes = if dev.role == "counselor" {
                    match counselor_assigned_class_keys(conn, dev.counselor_id.as_deref(), None) {
                        Ok(keys) => keys,
                        Err(m) => return (500, json!({ "ok": false, "error": m })),
                    }
                } else {
                    None
                };
                let mut stmt = match conn.prepare(
                    "SELECT id, COALESCE(sync_uuid, ''), COALESCE(nisn, ''), full_name, class_name,
                            gender, parent_phone, risk_flag, intervention_status
                     FROM students
                     WHERE deleted_at IS NULL AND lower(trim(COALESCE(status, 'active'))) IN ('active', 'aktif', '')
                     ORDER BY class_name ASC, full_name ASC;",
                ) {
                    Ok(s) => s,
                    Err(e) => return (500, json!({ "ok": false, "error": e.to_string() })),
                };
                let rows = match stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, String>(8)?,
                    ))
                }) {
                    Ok(r) => r,
                    Err(e) => return (500, json!({ "ok": false, "error": e.to_string() })),
                };
                let mut students = Vec::new();
                for row in rows.flatten() {
                    let (id, mut suuid, nisn, full_name, class_name, gender, parent_phone, risk_flag, intv) = row;
                    if let Some(ref allowed) = allowed_classes
                        && !allowed.contains(&normalize_class_key(&class_name))
                    {
                        continue;
                    }
                    if suuid.trim().is_empty()
                        && let Ok(u) = generate_uuid_v4()
                    {
                        let _ = conn.execute(
                            "UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;",
                            params![u, now_utc_iso(), id],
                        );
                        suuid = u;
                    }
                    if dev.role == "piket" {
                        // Data minimization untuk piket: hanya UUID, NISN, nama, dan kelas.
                        students.push(json!({
                            "studentUuid": suuid,
                            "nisn": nisn,
                            "fullName": full_name,
                            "className": class_name,
                        }));
                    } else {
                        students.push(json!({
                            "studentId": id,
                            "studentUuid": suuid,
                            "nisn": nisn,
                            "fullName": full_name,
                            "className": class_name,
                            "gender": gender,
                            "parentPhone": parent_phone,
                            "riskFlag": risk_flag != 0,
                            "interventionStatus": intv,
                        }));
                    }
                }
                touch_device_last_sync(conn, &dev.device_id);
                (200, json!({ "ok": true, "role": dev.role, "students": students }))
            });
        }
        (Method::Get, "/api/sync/attendance") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                let cid = if dev.role == "counselor" {
                    dev.counselor_id.clone()
                } else {
                    None
                };
                match bk_list_attendance_on_conn(
                    conn,
                    ListAttendanceFilter {
                        counselor_id: cid,
                        ..Default::default()
                    },
                ) {
                    Ok(items) => {
                        touch_device_last_sync(conn, &dev.device_id);
                        (200, json!({ "ok": true, "role": dev.role, "items": items }))
                    }
                    Err(m) => (500, json!({ "ok": false, "error": m })),
                }
            });
        }
        (Method::Post, "/api/sync/attendance") => {
            with_authenticated_device(req, ctx, |req, conn, dev| {
                let body = match read_bounded_body(req, MAX_SYNC_BODY_BYTES) {
                    Ok(b) => b,
                    Err((code, msg)) => return (code, json!({ "ok": false, "error": msg })),
                };
                #[derive(Deserialize)]
                struct BatchWrap {
                    items: Vec<AttendanceEntryInput>,
                }
                let mut items: Vec<AttendanceEntryInput> =
                    if let Ok(wrap) = serde_json::from_slice::<BatchWrap>(&body) {
                        wrap.items
                    } else if let Ok(list) = serde_json::from_slice::<Vec<AttendanceEntryInput>>(&body) {
                        list
                    } else if let Ok(one) = serde_json::from_slice::<AttendanceEntryInput>(&body) {
                        vec![one]
                    } else {
                        return (400, json!({ "ok": false, "error": "Payload absensi tidak valid." }));
                    };
                if dev.role == "counselor" {
                    let allowed = match counselor_assigned_class_keys(conn, dev.counselor_id.as_deref(), None) {
                        Ok(Some(k)) => k,
                        Ok(None) => HashSet::new(),
                        Err(m) => return (500, json!({ "ok": false, "error": m })),
                    };
                    for it in &items {
                        if let Err((code, msg)) = ensure_student_in_allowed_classes(
                            conn,
                            it.student_id,
                            it.student_uuid.as_deref(),
                            &allowed,
                        ) {
                            return (code, json!({ "ok": false, "error": msg }));
                        }
                    }
                }
                for it in &mut items {
                    it.recorded_by_device = Some(dev.device_id.clone());
                    if it.recorded_by_counselor_id.is_none() {
                        it.recorded_by_counselor_id = dev.counselor_id.clone();
                    }
                }
                match bk_record_attendance_on_conn(conn, items) {
                    Ok(saved) => {
                        touch_device_last_sync(conn, &dev.device_id);
                        let count = ctx.submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                        if let Some(cb) = ctx.on_submit.as_ref() {
                            cb(LanSubmissionEvent {
                                assessment_type: "SYNC_ATTENDANCE".to_string(),
                                student_id: saved.len() as i64,
                                student_name: format!("Absensi LAN ({} entri)", saved.len()),
                                submission_count: count,
                            });
                        }
                        (200, json!({ "ok": true, "savedCount": saved.len(), "items": saved }))
                    }
                    Err(m) => (400, json!({ "ok": false, "error": m })),
                }
            });
        }
        (Method::Get, "/api/sync/behavior-points") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                let cid = if dev.role == "counselor" {
                    dev.counselor_id.clone()
                } else {
                    None
                };
                match bk_list_behavior_points_on_conn(
                    conn,
                    ListBehaviorPointsFilter {
                        counselor_id: cid,
                        ..Default::default()
                    },
                ) {
                    Ok(items) => {
                        touch_device_last_sync(conn, &dev.device_id);
                        (200, json!({ "ok": true, "role": dev.role, "items": items }))
                    }
                    Err(m) => (500, json!({ "ok": false, "error": m })),
                }
            });
        }
        (Method::Post, "/api/sync/behavior-points") => {
            with_authenticated_device(req, ctx, |req, conn, dev| {
                let body = match read_bounded_body(req, MAX_SYNC_BODY_BYTES) {
                    Ok(b) => b,
                    Err((code, msg)) => return (code, json!({ "ok": false, "error": msg })),
                };
                #[derive(Deserialize)]
                struct BatchWrap {
                    items: Vec<AddBehaviorPointInput>,
                }
                let mut items: Vec<AddBehaviorPointInput> =
                    if let Ok(wrap) = serde_json::from_slice::<BatchWrap>(&body) {
                        wrap.items
                    } else if let Ok(list) = serde_json::from_slice::<Vec<AddBehaviorPointInput>>(&body) {
                        list
                    } else if let Ok(one) = serde_json::from_slice::<AddBehaviorPointInput>(&body) {
                        vec![one]
                    } else {
                        return (400, json!({ "ok": false, "error": "Payload poin perilaku tidak valid." }));
                    };
                if items.is_empty() {
                    return (400, json!({ "ok": false, "error": "Daftar poin perilaku tidak boleh kosong." }));
                }
                if dev.role == "counselor" {
                    let allowed = match counselor_assigned_class_keys(conn, dev.counselor_id.as_deref(), None) {
                        Ok(Some(k)) => k,
                        Ok(None) => HashSet::new(),
                        Err(m) => return (500, json!({ "ok": false, "error": m })),
                    };
                    for it in &items {
                        if let Err((code, msg)) = ensure_student_in_allowed_classes(
                            conn,
                            it.student_id,
                            it.student_uuid.as_deref(),
                            &allowed,
                        ) {
                            return (code, json!({ "ok": false, "error": msg }));
                        }
                    }
                }
                let mut saved = Vec::with_capacity(items.len());
                for mut it in items.drain(..) {
                    it.recorded_by_device = Some(dev.device_id.clone());
                    if it.recorded_by_counselor_id.is_none() {
                        it.recorded_by_counselor_id = dev.counselor_id.clone();
                    }
                    match bk_add_behavior_point_on_conn(conn, it) {
                        Ok(row) => saved.push(row),
                        Err(m) => return (400, json!({ "ok": false, "error": m })),
                    }
                }
                touch_device_last_sync(conn, &dev.device_id);
                let count = ctx.submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(cb) = ctx.on_submit.as_ref() {
                    cb(LanSubmissionEvent {
                        assessment_type: "SYNC_POINTS".to_string(),
                        student_id: saved.len() as i64,
                        student_name: format!("Poin Perilaku LAN ({} entri)", saved.len()),
                        submission_count: count,
                    });
                }
                (200, json!({ "ok": true, "savedCount": saved.len(), "items": saved }))
            });
        }
        (Method::Get, "/api/sync/counseling") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                handle_sensitive_bk_device_get(conn, &dev, "counseling")
            });
        }
        (Method::Get, "/api/sync/journals") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                handle_sensitive_bk_device_get(conn, &dev, "journals")
            });
        }
        (Method::Get, "/api/sync/case-documents") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                handle_sensitive_bk_device_get(conn, &dev, "case_documents")
            });
        }
        (Method::Get, "/api/sync/assessments") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                handle_sensitive_bk_device_get(conn, &dev, "assessments")
            });
        }
        (Method::Get, "/api/sync/sociometry") => {
            with_authenticated_device(req, ctx, |_req, conn, dev| {
                handle_sensitive_bk_device_get(conn, &dev, "sociometry")
            });
        }
        (Method::Post, "/api/sync/exchange") => {
            if session.assessment_type != "SYNC" {
                let _ = req.respond(build_json_response(
                    403,
                    &json!({ "ok": false, "error": "Server LAN tidak sedang dalam mode sinkronisasi Wi-Fi." }),
                ));
                return;
            }
            let Some(auth) = ctx.sync_auth.as_ref() else {
                let _ = req.respond(build_json_response(
                    503,
                    &json!({ "ok": false, "error": "Autentikasi sesi sinkronisasi belum siap." }),
                ));
                return;
            };
            let header_creds = header_value(&req, "X-Device-Id")
                .zip(header_value(&req, "X-Device-Secret"))
                .map(|(a, b)| (a.to_string(), b.to_string()));
            let body = match read_bounded_body(&mut req, MAX_SYNC_BODY_BYTES) {
                Ok(b) => b,
                Err((code, msg)) => {
                    let _ = req.respond(build_json_response(code, &json!({ "ok": false, "error": msg })));
                    return;
                }
            };
            let creds_ref = header_creds
                .as_ref()
                .map(|(a, b)| (a.as_str(), b.as_str()));
            let (status, result, triggered_stop) = auth.exchange_with_device_ctx(
                &body,
                &ctx.server_sk,
                &ctx.server_pk,
                &ctx.conn_arc,
                &ctx.stop_flag,
                creds_ref,
                &ctx.target_role,
                ctx.target_counselor_id.as_deref(),
            );
            match result {
                Ok((merged_count, resp_env)) => {
                    let count = ctx.submission_count.fetch_add(1, Ordering::SeqCst) + 1;
                    if let Some(cb) = ctx.on_submit.as_ref() {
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
                Err(msg) => {
                    let _ = req.respond(build_json_response(
                        status,
                        &json!({ "ok": false, "error": msg }),
                    ));
                    if triggered_stop {
                        ctx.server.unblock();
                        if let Some(cb) = ctx.on_stop.as_ref() {
                            cb();
                        }
                    }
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
    on_stop: Option<StopCallback>,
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
    let (target_role, target_counselor_id) = {
        let guard = conn_arc
            .lock()
            .map_err(|_| "Kunci database internal sedang tidak tersedia.".to_string())?;
        let Some(conn) = guard.as_ref() else {
            return Err("Buka kunci database terlebih dahulu sebelum menyalakan server.".to_string());
        };
        if session.assessment_type == "SYNC" {
            normalize_device_role_and_counselor(
                Some(conn),
                session.role.as_deref(),
                session.counselor_id.as_deref(),
            )?
        } else {
            (String::new(), None)
        }
    };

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
    let session_token = if session.assessment_type == "SYNC" {
        String::new()
    } else {
        generate_session_token()?
    };
    let server = Arc::new(server);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let submission_count = Arc::new(AtomicUsize::new(0));

    let sync_auth = if session.assessment_type == "SYNC" {
        Some(Arc::new(SyncAuthState::new(&pairing_code)?))
    } else {
        None
    };

    let discovery_worker = if session.assessment_type == "SYNC" {
        let beacon = SyncDiscoveryBeacon {
            proto: "SIGURUBK_SYNC_V1".to_string(),
            device_name: device_name.clone(),
            school_name: session.school_name.clone(),
            port,
            server_pk: server_pk_b64.clone(),
        };
        serde_json::to_vec(&beacon)
            .ok()
            .and_then(|bytes| spawn_sync_discovery_worker(bytes, ips.clone(), Arc::clone(&stop_flag)))
    } else {
        None
    };

    let (tx, rx) = mpsc::sync_channel::<Request>(LAN_HTTP_QUEUE_CAP);
    let rx = Arc::new(Mutex::new(rx));
    // Kunci privat server_sk tetap eksklusif di RAM worker pool dan di-zeroize otomatis saat seluruh Arc dilepas.
    let ctx = Arc::new(LanRequestCtx {
        server_sk,
        server_pk,
        session: session.clone(),
        target_role: target_role.clone(),
        target_counselor_id: target_counselor_id.clone(),
        conn_arc,
        submission_count: Arc::clone(&submission_count),
        sync_auth,
        session_token: session_token.clone(),
        stop_flag: Arc::clone(&stop_flag),
        server: Arc::clone(&server),
        on_submit,
        on_stop,
    });
    let mut workers = Vec::with_capacity(LAN_HTTP_WORKERS);

    for _ in 0..LAN_HTTP_WORKERS {
        let w_rx = Arc::clone(&rx);
        let w_ctx = Arc::clone(&ctx);

        workers.push(thread::spawn(move || {
            loop {
                let req = {
                    let Ok(guard) = w_rx.lock() else { break };
                    match guard.recv() {
                        Ok(r) => r,
                        Err(_) => break,
                    }
                };
                if w_ctx.stop_flag.load(Ordering::SeqCst) {
                    break;
                }
                handle_request(req, &w_ctx);
            }
        }));
    }

    let worker_server = Arc::clone(&server);
    let worker_stop = Arc::clone(&stop_flag);
    let worker = thread::spawn(move || {
        for req in worker_server.incoming_requests() {
            if worker_stop.load(Ordering::SeqCst) {
                break;
            }
            match tx.try_send(req) {
                Ok(()) => {}
                Err(TrySendError::Full(req)) => {
                    let _ = req.respond(build_json_response(
                        503,
                        &json!({ "ok": false, "error": "Antrean server lokal sedang penuh. Coba kirim ulang sebentar lagi." }),
                    ));
                }
                Err(TrySendError::Disconnected(_)) => break,
            }
        }
        drop(tx);
    });

    Ok(RunningServer {
        port,
        server_pk: server_pk_b64,
        pairing_code,
        session_token,
        device_name,
        target_role,
        counselor_id: target_counselor_id,
        session_meta: session,
        ips,
        stop_flag,
        submission_count,
        server,
        worker: Some(worker),
        workers,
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
            role: None,
            counselor_id: None,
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
        let running = spawn_lan_server_inner(sample_akpd_session(), Arc::clone(&conn_arc), None, None).unwrap();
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

        // 2. GET /api/session tanpa token & token salah ditolak (401)
        let unauth_sess = send_http(format!(
            "GET /api/session HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
        ));
        assert!(unauth_sess.starts_with("HTTP/1.1 401"), "resp: {unauth_sess}");
        assert!(!unauth_sess.contains("Siti Aminah"));

        let wrong_tok_sess = send_http(format!(
            "GET /api/session HTTP/1.1\r\nHost: {addr}\r\nX-Session-Token: token-palsu\r\nConnection: close\r\n\r\n"
        ));
        assert!(wrong_tok_sess.starts_with("HTTP/1.1 401"), "resp: {wrong_tok_sess}");

        // 2b. GET /api/session dengan token QR valid via header & query berhasil, tidak membocorkan server_pk
        let sess_resp = send_http(format!(
            "GET /api/session HTTP/1.1\r\nHost: {addr}\r\nX-Session-Token: {}\r\nConnection: close\r\n\r\n",
            running.session_token
        ));
        assert!(sess_resp.starts_with("HTTP/1.1 200"), "resp: {sess_resp}");
        assert!(sess_resp.contains("Siti Aminah"));
        assert!(!sess_resp.contains(&running.server_pk));

        let sess_query_resp = send_http(format!(
            "GET /api/session?t={} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n",
            running.session_token
        ));
        assert!(sess_query_resp.starts_with("HTTP/1.1 200"), "resp: {sess_query_resp}");

        // 3. POST /api/submit tanpa token ditolak (401), dengan token tapi plain-text ditolak (400)
        let plain_body = r#"{"studentId":1,"assessmentType":"AKPD","checkedIds":["AKPD-P01"]}"#;
        let unauth_submit = send_http(format!(
            "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            plain_body.len(),
            plain_body
        ));
        assert!(unauth_submit.starts_with("HTTP/1.1 401"), "resp: {unauth_submit}");

        let plain_resp = send_http(format!(
            "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nX-Session-Token: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            running.session_token,
            plain_body.len(),
            plain_body
        ));
        assert!(plain_resp.starts_with("HTTP/1.1 400"), "resp: {plain_resp}");

        // 4. POST /api/submit terenkripsi dengan token valid diterima (200)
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
            "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nX-Session-Token: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            running.session_token,
            enc_body.len(),
            enc_body
        ));
        assert!(enc_resp.starts_with("HTTP/1.1 200"), "resp: {enc_resp}");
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
            role: None,
            counselor_id: None,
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
            role: None,
            counselor_id: None,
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
            role: None,
            counselor_id: None,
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

        let pairing_code = generate_pairing_code_6().unwrap();
        // Simulasi pertukaran 2x agar idempoten tanpa duplikasi.
        for _ in 0..2 {
            let mut peer_delta = extract_sync_delta_from_conn(&peer_conn, "").unwrap();
            peer_delta.device_id = "peer-1".to_string();
            let peer_bytes = serde_json::to_vec(&peer_delta).unwrap();
            let (client_sk, _client_pk, _) = generate_ephemeral_keypair().unwrap();
            let env = build_encrypted_sync_request(&client_sk, &parsed_pk, &pairing_code, &peer_bytes).unwrap();
            let wire = serde_json::to_vec(&json!({
                "epk": env.epk,
                "nonce": env.nonce,
                "ciphertext": env.ciphertext,
            }))
            .unwrap();

            let (_merged, resp_env) =
                process_sync_exchange_bytes(&wire, &server_sk, &server_pk, &pairing_code, &host_arc).unwrap();
            let resp_plain = decrypt_sync_response(&client_sk, &parsed_pk, &pairing_code, &resp_env).unwrap();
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
    fn pairing_code_generation_normalization_and_sociometry_inbox_guestbook_upsert_work() {
        let code = generate_pairing_code_6().unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(normalize_pairing_code_6(&format!(" {code} ")).unwrap(), code);
        assert!(normalize_pairing_code_6("12345").is_err());
        let beacon_json = serde_json::to_string(&SyncDiscoveryBeacon {
            proto: "SIGURUBK_SYNC_V1".to_string(),
            device_name: "Laptop-BK".to_string(),
            school_name: "SMA Uji".to_string(),
            port: 43780,
            server_pk: "abc".to_string(),
        })
        .unwrap();
        assert!(!beacon_json.contains("codeHash"));
        assert!(!beacon_json.contains("code_hash"));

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
        assert!(first_merged.total_changed() >= 5);
        // Sinkronisasi ulang dengan data persis sama harus skip semua tanpa menambah baris
        let second_merged = apply_sync_delta_to_conn(&host_conn, &delta).unwrap();
        assert_eq!(second_merged.total_changed(), 0);

        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM sociometry_sessions;", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM student_inbox;", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(host_conn.query_row::<i64, _, _>("SELECT count(*) FROM guest_book;", [], |r| r.get(0)).unwrap(), 1);
    }

    #[test]
    fn sync_exchange_rejects_invalid_pairing_code_and_stops_session_after_five_failures() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpStream;

        let dir = TempDirGuard::new("sync_auth_limit");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn_arc = Arc::new(Mutex::new(slot));

        let sync_session = StartLanSessionInput {
            assessment_type: "SYNC".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "Sync Test".to_string(),
            target_class: String::new(),
            school_name: "SMA Uji".to_string(),
            package_key: String::new(),
            instrument_mode: "FULL".to_string(),
            scale_mode: String::new(),
            open_questions: Vec::new(),
            sociometry: None,
            questions: Vec::new(),
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
            role: None,
            counselor_id: None,
        };

        let stop_notified = Arc::new(AtomicBool::new(false));
        let stop_cb_flag = Arc::clone(&stop_notified);
        let running = spawn_lan_server_inner(
            sync_session,
            Arc::clone(&conn_arc),
            None,
            Some(Arc::new(move || {
                stop_cb_flag.store(true, Ordering::SeqCst);
            })),
        )
        .unwrap();

        let addr = format!("127.0.0.1:{}", running.port);
        let pk_bytes: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&running.server_pk)
            .unwrap()
            .try_into()
            .unwrap();
        let server_pk = PublicKey::from(pk_bytes);
        let wrong_code = if running.pairing_code == "000000" {
            "999999"
        } else {
            "000000"
        };

        let post_sync = |body: &str| -> String {
            let mut stream = TcpStream::connect(&addr).unwrap();
            let req = format!(
                "POST /api/sync/exchange HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).unwrap();
            resp
        };

        // 1. Tolak payload tanpa bukti kode 6 digit (plain / tanpa PSK)
        let no_psk_pkt = client_encrypt_for_test(
            &json!({ "deviceId": "attacker", "since": "", "students": [] }),
            &server_pk,
            [5u8; 32],
            [7u8; 12],
        );
        let no_psk_body = serde_json::to_string(&json!({
            "epk": no_psk_pkt.epk,
            "nonce": no_psk_pkt.nonce,
            "ciphertext": no_psk_pkt.ciphertext,
        }))
        .unwrap();
        let r1 = post_sync(&no_psk_body);
        assert!(r1.starts_with("HTTP/1.1 401"), "resp: {r1}");

        // 2-5. Empat percobaan berikutnya dengan kode 6 digit salah harus ditolak lalu menghentikan sesi pada percobaan ke-5
        for attempt in 2..=5 {
            let (client_sk, _, _) = generate_ephemeral_keypair().unwrap();
            let env = build_encrypted_sync_request(
                &client_sk,
                &server_pk,
                wrong_code,
                br#"{"deviceId":"attacker","since":"","students":[]}"#,
            )
            .unwrap();
            let body = serde_json::to_string(&json!({
                "epk": env.epk,
                "nonce": env.nonce,
                "ciphertext": env.ciphertext,
            }))
            .unwrap();
            let resp = post_sync(&body);
            assert!(
                resp.starts_with("HTTP/1.1 401"),
                "percobaan {attempt} harus 401, dapat: {resp}"
            );
        }

        // Setelah 5 kali salah, sesi dihentikan otomatis dan tidak lagi menerima koneksi/pertukaran
        assert!(running.stop_flag.load(Ordering::SeqCst));
        assert!(stop_notified.load(Ordering::SeqCst));
        running.shutdown();
    }

    #[test]
    fn bounded_worker_pool_handles_concurrent_submissions() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpStream;

        let dir = TempDirGuard::new("pool_concurrent");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        let mut student_ids = Vec::new();
        {
            let conn = slot.as_ref().unwrap();
            for i in 1..=12 {
                conn.execute(
                    "INSERT INTO students (full_name, class_name, status) VALUES (?1, 'X-A', 'Aktif');",
                    [format!("Siswa {i}")],
                )
                .unwrap();
                student_ids.push(conn.last_insert_rowid());
            }
        }

        let conn_arc = Arc::new(Mutex::new(slot));
        let running =
            spawn_lan_server_inner(sample_akpd_session(), Arc::clone(&conn_arc), None, None)
                .unwrap();
        let addr = format!("127.0.0.1:{}", running.port);
        let pk_bytes: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&running.server_pk)
            .unwrap()
            .try_into()
            .unwrap();
        let server_pk = PublicKey::from(pk_bytes);
        let token = running.session_token.clone();

        let handles: Vec<_> = student_ids
            .into_iter()
            .enumerate()
            .map(|(idx, sid)| {
                let addr = addr.clone();
                let token = token.clone();
                thread::spawn(move || {
                    let pkt = client_encrypt_for_test(
                        &json!({
                            "studentId": sid,
                            "assessmentType": "AKPD",
                            "checkedIds": ["AKPD-P01"],
                        }),
                        &server_pk,
                        [(idx as u8) + 10; 32],
                        [(idx as u8) + 1; 12],
                    );
                    let body = serde_json::to_string(&json!({
                        "epk": pkt.epk,
                        "nonce": pkt.nonce,
                        "ciphertext": pkt.ciphertext,
                    }))
                    .unwrap();
                    let mut stream = TcpStream::connect(&addr).unwrap();
                    let req = format!(
                        "POST /api/submit HTTP/1.1\r\nHost: {addr}\r\nX-Session-Token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    stream.write_all(req.as_bytes()).unwrap();
                    let mut resp = String::new();
                    stream.read_to_string(&mut resp).unwrap();
                    assert!(resp.starts_with("HTTP/1.1 200"), "resp: {resp}");
                })
            })
            .collect();

        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(running.submission_count.load(Ordering::SeqCst), 12);
        running.shutdown();
    }

    #[test]
    fn sync_conflict_lww_and_twin_empty_vs_nonempty_nisn_resolve_safely() {
        let dir = TempDirGuard::new("lww_twins");
        let host_paths = DbPaths::from_dir(&dir.0.join("host"));
        std::fs::create_dir_all(host_paths.db_path.parent().unwrap()).unwrap();
        let mut host_slot: Option<Connection> = None;
        setup_pin_with_paths(&mut host_slot, &host_paths, "123456".to_string()).unwrap();
        let host = host_slot.as_ref().unwrap();

        // 1. Sisi Host memiliki siswa + catatan konseling yang lebih BARU (updated_at 2026-11-30 12:00:00)
        host.execute(
            "INSERT INTO students (nisn, full_name, class_name, grade_level, cohort_year, status, updated_at)
             VALUES ('0081111111', 'Kembar Budi', 'X-A', 'X', '2026', 'Aktif', '2026-11-30 12:00:00');",
            [],
        )
        .unwrap();
        let twin1_id = host.last_insert_rowid();
        host.execute(
            "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, summary, updated_at)
             VALUES (?1, '2026-11-30', 1, 'Individu', 'Catatan Terbaru Host', '2026-11-30 12:00:00');",
            [twin1_id],
        )
        .unwrap();

        // 2. Peer mengirim update konseling LEBIH LAMA (10:00:00) + siswa kembar NISN berbeda ('0082222222')
        let older_payload = SyncDeltaPayload {
            device_id: "peer-1".to_string(),
            since: String::new(),
            sent_at: String::new(),
            students: vec![
                SyncStudentDto {
                    nisn: "0081111111".to_string(),
                    nis: String::new(),
                    full_name: "Kembar Budi".to_string(),
                    gender: "L".to_string(),
                    class_name: "X-A".to_string(),
                    grade_level: "X".to_string(),
                    cohort_year: "2026".to_string(),
                    birth_place_date: String::new(),
                    address: String::new(),
                    parent_name: String::new(),
                    parent_phone: String::new(),
                    family_condition: String::new(),
                    is_kip: 0,
                    risk_flag: 0,
                    status: "Aktif".to_string(),
                    intervention_status: "none".to_string(),
                    intervention_updated_at: String::new(),
                    created_at: String::new(),
                    updated_at: "2026-11-30 12:00:00".to_string(),
                    ..Default::default()
                },
                SyncStudentDto {
                    nisn: "0082222222".to_string(),
                    nis: String::new(),
                    full_name: "Kembar Budi".to_string(),
                    gender: "L".to_string(),
                    class_name: "X-A".to_string(),
                    grade_level: "X".to_string(),
                    cohort_year: "2026".to_string(),
                    birth_place_date: String::new(),
                    address: String::new(),
                    parent_name: String::new(),
                    parent_phone: String::new(),
                    family_condition: String::new(),
                    is_kip: 0,
                    risk_flag: 0,
                    status: "Aktif".to_string(),
                    intervention_status: "none".to_string(),
                    intervention_updated_at: String::new(),
                    created_at: String::new(),
                    updated_at: "2026-11-30 12:00:00".to_string(),
                    ..Default::default()
                },
            ],
            akpd_responses: vec![],
            sociometry_sessions: vec![],
            counseling_records: vec![SyncCounselingDto {
                student_key: "nisn:0081111111".to_string(),
                session_date: "2026-11-30".to_string(),
                session_number: 1,
                service_type: "Individu".to_string(),
                referral_source: String::new(),
                symptoms: String::new(),
                diagnosis: String::new(),
                counseling_approach: String::new(),
                summary: "Catatan Lama Peer".to_string(),
                follow_up_plan: String::new(),
                next_session_date: String::new(),
                updated_at: "2026-11-30 10:00:00".to_string(),
            }],
            student_inbox: vec![],
            behavior_logs: vec![],
            home_visits: vec![],
            other_assessments: vec![],
            guest_book: vec![],
            generated_letters: vec![],
        };
        apply_sync_delta_to_conn(host, &older_payload).unwrap();

        let kept_summary: String = host
            .query_row(
                "SELECT summary FROM counseling_records WHERE student_id = ?1;",
                [twin1_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept_summary, "Catatan Terbaru Host", "edit lama tidak boleh menimpa edit baru");

        // Kedua kembar NISN '0081111111' dan '0082222222' tersimpan terpisah
        let student_count: i64 = host
            .query_row("SELECT count(*) FROM students;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(student_count, 2);

        // 3. Kini datang entri dengan nisn & nis KOSONG padahal ada 2 kembar -> tidak boleh menimpa salah satu kembar!
        let empty_nisn_payload = SyncDeltaPayload {
            device_id: "peer-2".to_string(),
            since: String::new(),
            sent_at: String::new(),
            students: vec![SyncStudentDto {
                nisn: String::new(),
                nis: String::new(),
                full_name: "Kembar Budi".to_string(),
                gender: "P".to_string(),
                class_name: "X-A".to_string(),
                grade_level: "X".to_string(),
                cohort_year: "2026".to_string(),
                birth_place_date: String::new(),
                address: String::new(),
                parent_name: String::new(),
                parent_phone: String::new(),
                family_condition: String::new(),
                is_kip: 0,
                risk_flag: 0,
                status: "Aktif".to_string(),
                intervention_status: "none".to_string(),
                intervention_updated_at: String::new(),
                created_at: String::new(),
                updated_at: "2026-11-30 13:00:00".to_string(),
                ..Default::default()
            }],
            akpd_responses: vec![],
            sociometry_sessions: vec![],
            counseling_records: vec![],
            student_inbox: vec![],
            behavior_logs: vec![],
            home_visits: vec![],
            other_assessments: vec![],
            guest_book: vec![],
            generated_letters: vec![],
        };
        apply_sync_delta_to_conn(host, &empty_nisn_payload).unwrap();
        let after_empty_count: i64 = host
            .query_row("SELECT count(*) FROM students;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_empty_count, 3, "entri tanpa NISN pada kembar harus menjadi baris baru, bukan menimpa");

        // 4. Perubahan lebih BARU (14:00:00) harus menang LWW dan memperbarui catatan
        let newer_payload = SyncDeltaPayload {
            device_id: "peer-1".to_string(),
            since: String::new(),
            sent_at: String::new(),
            students: vec![],
            akpd_responses: vec![],
            sociometry_sessions: vec![],
            counseling_records: vec![SyncCounselingDto {
                student_key: "nisn:0081111111".to_string(),
                session_date: "2026-11-30".to_string(),
                session_number: 1,
                service_type: "Individu".to_string(),
                referral_source: String::new(),
                symptoms: String::new(),
                diagnosis: String::new(),
                counseling_approach: String::new(),
                summary: "Catatan Lebih Baru Peer".to_string(),
                follow_up_plan: String::new(),
                next_session_date: String::new(),
                updated_at: "2026-11-30 14:00:00".to_string(),
            }],
            student_inbox: vec![],
            behavior_logs: vec![],
            home_visits: vec![],
            other_assessments: vec![],
            guest_book: vec![],
            generated_letters: vec![],
        };
        apply_sync_delta_to_conn(host, &newer_payload).unwrap();
        let updated_summary: String = host
            .query_row(
                "SELECT summary FROM counseling_records WHERE student_id = ?1;",
                [twin1_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(updated_summary, "Catatan Lebih Baru Peer");
    }

    #[test]
    fn sync_ts_matches_rejects_empty_when_since_set_and_handles_utc_day_boundary() {
        assert!(sync_ts_matches("", "", false));
        assert!(!sync_ts_matches("", "2026-11-30 10:00:00", false));
        assert!(!sync_ts_matches("   ", "2026-11-30 10:00:00", true));
        // Tanggal lokal 2026-11-30 tetap cocok meski since UTC sudah 2026-12-01 00:30:00 (toleransi 1 hari)
        assert!(sync_ts_matches("2026-11-30", "2026-12-01 00:30:00", true));
        assert!(!sync_ts_matches("2026-11-29", "2026-12-01 00:30:00", true));
    }

    #[test]
    fn locked_db_rejects_lan_commands() {
        let locked_db = DbState::new();
        let lan_state = LanServerState::new();

        assert!(
            list_ips_when_unlocked(&locked_db)
                .err()
                .unwrap()
                .contains("terkunci")
        );
        assert!(
            lan_state
                .status_when_unlocked(&locked_db)
                .err()
                .unwrap()
                .contains("terkunci")
        );
        assert!(
            lan_state
                .stop_when_unlocked(&locked_db)
                .err()
                .unwrap()
                .contains("terkunci")
        );
        assert!(
            discover_sync_hosts_when_unlocked(&locked_db)
                .err()
                .unwrap()
                .contains("terkunci")
        );
    }

    #[test]
    fn rbac_piket_counselor_pair_and_revoke_enforced_across_lan_endpoints() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpStream;

        let dir = TempDirGuard::new("lan_rbac_c3");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();

        let (sid_xa, suuid_xa, sid_xib) = {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO bk_counselors (id, name, nip, role, phone, is_active, created_at, updated_at)
                 VALUES ('cns-1', 'Guru BK Satu', '1990', 'guru_bk', '0811', 1, datetime('now'), datetime('now'));",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO bk_class_assignments (id, counselor_id, academic_year, class_name)
                 VALUES ('asg-1', 'cns-1', '2026/2027', 'X-A');",
                [],
            )
            .unwrap();
            let u1 = generate_uuid_v4().unwrap();
            let u2 = generate_uuid_v4().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, parent_phone, risk_flag, status, sync_uuid)
                 VALUES ('1001', 'Ani X-A', 'X-A', '08123456789', 1, 'active', ?1);",
                [&u1],
            )
            .unwrap();
            let s1 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, parent_phone, risk_flag, status, sync_uuid)
                 VALUES ('1002', 'Budi XI-B', 'XI-B', '08987654321', 0, 'active', ?1);",
                [&u2],
            )
            .unwrap();
            let s2 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, summary)
                 VALUES (?1, '2026-10-10', 1, 'Individu', 'RAHASIA_KONSELING_ANI');",
                [s1],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, summary)
                 VALUES (?1, '2026-10-11', 1, 'Individu', 'RAHASIA_KONSELING_BUDI');",
                [s2],
            )
            .unwrap();
            (s1, u1, s2)
        };

        let conn_arc = Arc::new(Mutex::new(slot));

        // 1. Validasi role invalid dan counselor tanpa counselor_id ditolak
        let base_sync = |role: Option<&str>, cid: Option<&str>| StartLanSessionInput {
            assessment_type: "SYNC".to_string(),
            academic_year: "2026/2027".to_string(),
            title: "Sync RBAC".to_string(),
            target_class: String::new(),
            school_name: "SMA RBAC".to_string(),
            package_key: String::new(),
            instrument_mode: "FULL".to_string(),
            scale_mode: String::new(),
            open_questions: Vec::new(),
            sociometry: None,
            questions: Vec::new(),
            vak_recommendations: HashMap::new(),
            riasec_career_map: HashMap::new(),
            role: role.map(ToOwned::to_owned),
            counselor_id: cid.map(ToOwned::to_owned),
        };
        assert!(spawn_lan_server_inner(base_sync(Some("superadmin"), None), Arc::clone(&conn_arc), None, None).is_err());
        assert!(spawn_lan_server_inner(base_sync(Some("counselor"), None), Arc::clone(&conn_arc), None, None).is_err());

        // 2. Jalankan sesi pairing untuk peran 'piket'
        let piket_srv = spawn_lan_server_inner(
            base_sync(Some("piket"), Some("should-be-ignored")),
            Arc::clone(&conn_arc),
            None,
            None,
        )
        .unwrap();
        assert_eq!(piket_srv.target_role, "piket");
        assert!(piket_srv.counselor_id.is_none());

        let addr = format!("127.0.0.1:{}", piket_srv.port);
        let pk_bytes: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&piket_srv.server_pk)
            .unwrap()
            .try_into()
            .unwrap();
        let server_pk = PublicKey::from(pk_bytes);

        let http_call = |target_addr: &str, method: &str, path: &str, headers: &[(&str, &str)], body: &str| -> (u16, String) {
            let mut stream = TcpStream::connect(target_addr).unwrap();
            let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {target_addr}\r\nConnection: close\r\n");
            for (k, v) in headers {
                req.push_str(&format!("{k}: {v}\r\n"));
            }
            if !body.is_empty() {
                req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
            }
            req.push_str("\r\n");
            req.push_str(body);
            stream.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).unwrap();
            let status = resp
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            let resp_body = resp.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
            (status, resp_body)
        };

        // Pair perangkat piket via E2EE
        let (client_sk, _, _) = generate_ephemeral_keypair().unwrap();
        let pair_env = build_encrypted_sync_request(
            &client_sk,
            &server_pk,
            &piket_srv.pairing_code,
            br#"{"deviceName":"HP Piket Gerbang","deviceType":"mobile"}"#,
        )
        .unwrap();
        let pair_wire = serde_json::to_string(&json!({
            "epk": pair_env.epk,
            "nonce": pair_env.nonce,
            "ciphertext": pair_env.ciphertext,
        }))
        .unwrap();
        let (st, body) = http_call(&addr, "POST", "/api/sync/pair", &[], &pair_wire);
        assert_eq!(st, 200, "pair gagal: {body}");
        let resp_env: SyncResponseEnvelope = serde_json::from_str(&body).unwrap();
        let plain = decrypt_sync_response(&client_sk, &server_pk, &piket_srv.pairing_code, &resp_env).unwrap();
        let paired_json: JsonValue = serde_json::from_slice(&plain).unwrap();
        let piket_id = paired_json["deviceId"].as_str().unwrap().to_string();
        let piket_secret = paired_json["deviceSecret"].as_str().unwrap().to_string();
        assert_eq!(paired_json["role"], "piket");
        assert!(paired_json["counselorId"].is_null());

        let piket_hdrs = [
            ("X-Device-Id", piket_id.as_str()),
            ("X-Device-Secret", piket_secret.as_str()),
        ];

        // Secret salah ditolak 401
        let (bad_sec_st, _) = http_call(
            &addr,
            "GET",
            "/api/sync/students",
            &[("X-Device-Id", &piket_id), ("X-Device-Secret", "wrong-secret")],
            "",
        );
        assert_eq!(bad_sec_st, 401);

        // Piket GET /api/sync/students -> hanya data minimal (tanpa parentPhone/riskFlag)
        let (st_students, body_students) = http_call(&addr, "GET", "/api/sync/students", &piket_hdrs, "");
        assert_eq!(st_students, 200);
        assert!(body_students.contains(&suuid_xa));
        assert!(!body_students.contains("08123456789"));
        assert!(!body_students.contains("riskFlag"));

        // Piket boleh kirim & baca attendance_logs dan behavior_points
        let att_body = json!({
            "items": [{
                "studentUuid": suuid_xa,
                "logDate": "2026-10-12",
                "checkInTime": "06:55:00",
                "status": "hadir"
            }]
        })
        .to_string();
        let (st_att_post, _) = http_call(&addr, "POST", "/api/sync/attendance", &piket_hdrs, &att_body);
        assert_eq!(st_att_post, 200);
        let (st_att_get, body_att_get) = http_call(&addr, "GET", "/api/sync/attendance", &piket_hdrs, "");
        assert_eq!(st_att_get, 200);
        assert!(body_att_get.contains("2026-10-12"));

        let pts_body = json!({
            "studentUuid": suuid_xa,
            "category": "pelanggaran",
            "title": "Terlambat upacara",
            "points": 10
        })
        .to_string();
        let (st_pts_post, _) = http_call(&addr, "POST", "/api/sync/behavior-points", &piket_hdrs, &pts_body);
        assert_eq!(st_pts_post, 200);

        // Piket DITOLAK MUTLAK (403 Forbidden) pada semua endpoint BK sensitif & full exchange
        for path in [
            "/api/sync/counseling",
            "/api/sync/journals",
            "/api/sync/case-documents",
            "/api/sync/assessments",
            "/api/sync/sociometry",
        ] {
            let (st_sens, _) = http_call(&addr, "GET", path, &piket_hdrs, "");
            assert_eq!(st_sens, 403, "piket harus ditolak 403 pada {path}");
        }
        let ex_env = build_encrypted_sync_request(
            &client_sk,
            &server_pk,
            &piket_srv.pairing_code,
            serde_json::to_string(&json!({ "deviceId": piket_id, "since": "", "students": [] }))
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
        let ex_wire = serde_json::to_string(&json!({
            "epk": ex_env.epk, "nonce": ex_env.nonce, "ciphertext": ex_env.ciphertext
        }))
        .unwrap();
        let (st_ex, _) = http_call(&addr, "POST", "/api/sync/exchange", &piket_hdrs, &ex_wire);
        assert_eq!(st_ex, 403);

        // Revoke perangkat piket -> langsung ditolak 403 seketika
        {
            let guard = conn_arc.lock().unwrap();
            crate::bk_admin::bk_revoke_paired_device_on_conn(guard.as_ref().unwrap(), &piket_id)
                .unwrap();
        }
        let (st_revoked_students, _) = http_call(&addr, "GET", "/api/sync/students", &piket_hdrs, "");
        assert_eq!(st_revoked_students, 403);
        let (st_revoked_att, _) = http_call(&addr, "POST", "/api/sync/attendance", &piket_hdrs, &att_body);
        assert_eq!(st_revoked_att, 403);
        piket_srv.shutdown();

        // 3. Peran 'counselor' dibatasi ke rombel asuh miliknya (X-A saja, tidak boleh XI-B)
        let cns_srv = spawn_lan_server_inner(
            base_sync(Some("counselor"), Some("cns-1")),
            Arc::clone(&conn_arc),
            None,
            None,
        )
        .unwrap();
        let cns_addr = format!("127.0.0.1:{}", cns_srv.port);
        let cns_pk_bytes: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&cns_srv.server_pk)
            .unwrap()
            .try_into()
            .unwrap();
        let cns_server_pk = PublicKey::from(cns_pk_bytes);
        let (c_sk, _, _) = generate_ephemeral_keypair().unwrap();
        let c_env = build_encrypted_sync_request(
            &c_sk,
            &cns_server_pk,
            &cns_srv.pairing_code,
            br#"{"deviceName":"Tablet Guru BK 1","deviceType":"mobile"}"#,
        )
        .unwrap();
        let c_wire = serde_json::to_string(&json!({
            "epk": c_env.epk, "nonce": c_env.nonce, "ciphertext": c_env.ciphertext
        }))
        .unwrap();
        let (st_cpair, body_cpair) = http_call(&cns_addr, "POST", "/api/sync/pair", &[], &c_wire);
        assert_eq!(st_cpair, 200);
        let c_resp: SyncResponseEnvelope = serde_json::from_str(&body_cpair).unwrap();
        let c_plain = decrypt_sync_response(&c_sk, &cns_server_pk, &cns_srv.pairing_code, &c_resp).unwrap();
        let c_json: JsonValue = serde_json::from_slice(&c_plain).unwrap();
        let cns_id = c_json["deviceId"].as_str().unwrap().to_string();
        let cns_sec = c_json["deviceSecret"].as_str().unwrap().to_string();
        let cns_hdrs = [("X-Device-Id", cns_id.as_str()), ("X-Device-Secret", cns_sec.as_str())];

        let (st_cs, body_cs) = http_call(&cns_addr, "GET", "/api/sync/students", &cns_hdrs, "");
        assert_eq!(st_cs, 200);
        assert!(body_cs.contains("Ani X-A"));
        assert!(!body_cs.contains("Budi XI-B"));

        let (st_cc, body_cc) = http_call(&cns_addr, "GET", "/api/sync/counseling", &cns_hdrs, "");
        assert_eq!(st_cc, 200);
        assert!(body_cc.contains("RAHASIA_KONSELING_ANI"));
        assert!(!body_cc.contains("RAHASIA_KONSELING_BUDI"));

        let out_of_scope_att = json!({
            "items": [{
                "studentId": sid_xib,
                "logDate": "2026-10-12",
                "status": "hadir"
            }]
        })
        .to_string();
        let (st_oos, _) = http_call(&cns_addr, "POST", "/api/sync/attendance", &cns_hdrs, &out_of_scope_att);
        assert_eq!(st_oos, 403);
        let _ = sid_xa;
        cns_srv.shutdown();
    }
}
