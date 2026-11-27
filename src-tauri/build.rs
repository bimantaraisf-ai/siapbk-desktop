use std::fs;
use std::path::Path;

const PLACEHOLDER_CLIENT_ID: &str = "your-google-desktop-client-id.apps.googleusercontent.com";

fn parse_dotenv_pair(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim().trim_start_matches('\u{FEFF}');
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let clean = trimmed.strip_prefix("export ").unwrap_or(trimmed).trim();
    let (k, v) = clean.split_once('=')?;
    let key = k.trim();
    let mut val = v.trim();
    if val.len() >= 2
        && ((val.starts_with('"') && val.ends_with('"'))
            || (val.starts_with('\'') && val.ends_with('\'')))
    {
        val = &val[1..val.len() - 1];
    }
    Some((key.to_string(), val.trim().to_string()))
}

fn embed_oauth_from_dotenv() {
    println!("cargo:rerun-if-changed=../.env");
    println!("cargo:rerun-if-env-changed=GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=GOOGLE_CLIENT_SECRET");

    let env_path = std::env::var_os("CARGO_MANIFEST_DIR")
        .map(|dir| Path::new(&dir).join("..").join(".env"))
        .unwrap_or_else(|| Path::new("../.env").to_path_buf());

    let Ok(raw) = fs::read_to_string(&env_path) else {
        return;
    };

    let mut client_id: Option<String> = None;
    let mut client_secret: Option<String> = None;
    for line in raw.lines() {
        let Some((key, val)) = parse_dotenv_pair(line) else {
            continue;
        };
        if key == "GOOGLE_CLIENT_ID"
            && client_id.is_none()
            && !val.is_empty()
            && val != PLACEHOLDER_CLIENT_ID
        {
            client_id = Some(val);
        } else if key == "GOOGLE_CLIENT_SECRET" && client_secret.is_none() && !val.is_empty() {
            client_secret = Some(val);
        }
    }

    if let Some(id) = client_id
        && !id.contains(['\r', '\n'])
    {
        println!("cargo:rustc-env=GOOGLE_CLIENT_ID={id}");
    }
    if let Some(secret) = client_secret
        && !secret.contains(['\r', '\n'])
    {
        println!("cargo:rustc-env=GOOGLE_CLIENT_SECRET={secret}");
    }
}

fn main() {
    embed_oauth_from_dotenv();
    tauri_build::build();
}
