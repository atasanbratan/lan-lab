#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! LanLab License Manager (vendor only): holds the vendor signing key, issues `.lic` files and keeps
//! the issued list in `licenses.json` next to the key file.

use labcore::license::{self, License};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

type Res<T> = Result<T, String>;
fn er<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}

struct Key {
    path: PathBuf,
    secret: String,
}

#[derive(Default)]
struct St(Mutex<Option<Key>>);

#[derive(Serialize)]
struct KeyInfo {
    path: String,
    public: String,
}

#[derive(Deserialize)]
struct Form {
    customer: String,
    machine: String,
    students: u32,
    expires: Option<String>,
    notes: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    issued: String,
    id: String,
    customer: String,
    machine: String,
    students: u32,
    expires: Option<String>,
    notes: String,
    file: String,
}

fn list_path(key: &Path) -> PathBuf {
    key.with_file_name("licenses.json")
}

fn read_list(key: &Path) -> Res<Vec<Record>> {
    match std::fs::read_to_string(list_path(key)) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("licenses.json is damaged ({e}); fix or move it before issuing")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(er(e)),
    }
}

/// Write via a temp file so a crash never leaves a half-written file.
fn write_atomic(path: &Path, data: &str) -> Res<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data).map_err(er)?;
    std::fs::rename(&tmp, path).map_err(er)
}

fn open_key(st: &St, path: PathBuf, secret: String) -> Res<KeyInfo> {
    let public = license::public_key_of(&secret).map_err(er)?;
    let info = KeyInfo { path: path.display().to_string(), public };
    *st.0.lock().unwrap() = Some(Key { path, secret });
    Ok(info)
}

#[tauri::command]
fn key_create(st: State<St>, path: PathBuf, passphrase: String) -> Res<KeyInfo> {
    if passphrase.chars().count() < 8 {
        return Err("passphrase must be at least 8 characters".into());
    }
    if path.exists() {
        return Err(format!("{} already exists; open it instead of overwriting a vendor key", path.display()));
    }
    let (secret, _) = license::generate_keypair();
    let text = license::encrypt_secret_key(&secret, &passphrase).map_err(er)?;
    std::fs::write(&path, text).map_err(er)?;
    open_key(&st, path, secret)
}

#[tauri::command]
fn key_open(st: State<St>, path: PathBuf, passphrase: String) -> Res<KeyInfo> {
    let text = std::fs::read_to_string(&path).map_err(er)?;
    let secret = license::decrypt_secret_key(&text, &passphrase).map_err(er)?;
    open_key(&st, path, secret)
}

#[tauri::command]
fn licenses_list(st: State<St>) -> Res<Vec<Record>> {
    let g = st.0.lock().unwrap();
    read_list(&g.as_ref().ok_or("no vendor key open")?.path)
}

#[tauri::command]
fn license_create(st: State<St>, form: Form, path: PathBuf) -> Res<Record> {
    let g = st.0.lock().unwrap();
    let key = g.as_ref().ok_or("no vendor key open")?;
    let customer = form.customer.trim().to_string();
    let machine = form.machine.trim().to_uppercase();
    let expires = form.expires.map(|e| e.trim().to_string()).filter(|e| !e.is_empty());
    let issued = license::today();
    if customer.is_empty() {
        return Err("customer is required".into());
    }
    if !license::is_machine_code(&machine) {
        return Err("machine code must look like XXXX-XXXX-XXXX-XXXX".into());
    }
    if form.students == 0 {
        return Err("students must be at least 1".into());
    }
    if let Some(e) = &expires {
        if license::parse_date(e).is_none() {
            return Err("expiry must be a date YYYY-MM-DD".into());
        }
        if *e < issued {
            return Err("expiry is in the past".into());
        }
    }
    let mut list = read_list(&key.path)?; // before writing anything, so a damaged list stops the issue
    let id = format!("LL-{}-{}", issued.replace('-', ""), &labcore::auth::nonce()[..6].to_uppercase());
    let lic = License { v: 1, id: id.clone(), customer: customer.clone(), machine: machine.clone(), students: form.students, expires: expires.clone(), issued: issued.clone() };
    std::fs::write(&path, license::sign_license(&lic, &key.secret).map_err(er)?).map_err(er)?;
    let rec = Record { issued, id, customer, machine, students: form.students, expires, notes: form.notes.trim().to_string(), file: path.display().to_string() };
    list.push(rec.clone());
    write_atomic(&list_path(&key.path), &serde_json::to_string_pretty(&list).map_err(er)?)?;
    Ok(rec)
}

fn csv_field(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

#[tauri::command]
fn licenses_csv(st: State<St>, path: PathBuf) -> Res<()> {
    let list = licenses_list(st)?;
    let mut out = String::from("issued,id,customer,machine,students,expires,notes\r\n");
    for r in &list {
        let row = [&r.issued, &r.id, &r.customer, &r.machine, &r.students.to_string(), r.expires.as_deref().unwrap_or("never"), &r.notes];
        out += &row.map(|f| csv_field(f)).join(",");
        out += "\r\n";
    }
    // BOM so Excel opens UTF-8 names correctly
    std::fs::write(path, format!("\u{feff}{out}")).map_err(er)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(St::default())
        .invoke_handler(tauri::generate_handler![key_create, key_open, licenses_list, license_create, licenses_csv])
        .run(tauri::generate_context!())
        .expect("error while running LanLab License Manager");
}
