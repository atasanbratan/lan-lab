//! Rust-side user text (tray menus, errors and toasts shown to users) from the same dictionaries as the UI
//! (`frontend/src/locales/{en,ru}.json`, docs/specs/stage4.md §1). Plurals are not needed here.
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;

static EN: LazyLock<Map<String, Value>> = LazyLock::new(|| serde_json::from_str(include_str!("../../../frontend/src/locales/en.json")).expect("en.json"));
static RU: LazyLock<Map<String, Value>> = LazyLock::new(|| serde_json::from_str(include_str!("../../../frontend/src/locales/ru.json")).expect("ru.json"));
static RUSSIAN: AtomicBool = AtomicBool::new(false);

/// "ru" switches to Russian, anything else to English.
pub fn set_lang(lang: &str) {
    RUSSIAN.store(lang == "ru", Ordering::Relaxed);
}

pub fn lang() -> &'static str {
    if RUSSIAN.load(Ordering::Relaxed) { "ru" } else { "en" }
}

/// `key` in the current language (English fallback, then the key itself), `{name}` filled from `vars`.
pub fn t(key: &str, vars: &[(&str, &str)]) -> String {
    let d = if RUSSIAN.load(Ordering::Relaxed) { &*RU } else { &*EN };
    let mut s = d.get(key).or_else(|| EN.get(key)).and_then(Value::as_str).unwrap_or(key).to_string();
    for (k, v) in vars {
        s = s.replace(&format!("{{{k}}}"), v);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn translates_and_fills() {
        set_lang("ru");
        assert_eq!(t("tray.show", &[]), RU["tray.show"].as_str().unwrap());
        assert_eq!(t("no.such", &[]), "no.such");
        set_lang("en");
        assert!(t("tray.connected", &[("name", "Ms. X")]).contains("Ms. X"));
    }
}
