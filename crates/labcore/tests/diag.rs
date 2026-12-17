//! Contract tests for `labcore::diag::redact_config` (docs/specs/stage2.md §3).

use labcore::diag::redact_config;
use serde_json::json;

const SECRETS: [&str; 5] = ["key", "salt", "admin", "hash", "password"];

#[test]
fn removes_secret_keys_at_top_level_and_keeps_the_rest() {
    let v = json!({
        "room": "lab1", "channel": 2, "key": "c2VjcmV0", "salt": "abc", "admin": {"hash": "x"},
        "hash": "h", "password": "p", "teacher": "T", "settings": {"nameMode": "nick"}
    });
    assert_eq!(redact_config(&v), json!({ "room": "lab1", "channel": 2, "teacher": "T", "settings": {"nameMode": "nick"} }));
}

#[test]
fn removes_at_any_depth_including_objects_in_arrays() {
    let v = json!({
        "accounts": [
            {"name": "teacher", "hash": "$argon2id$...", "perms": ["all"], "disabled": false},
            {"name": "sub", "password": "pw", "desc": ""}
        ],
        "deep": {"a": {"b": {"salt": "s", "c": [1, {"key": "k", "keep": true}, [{"admin": 1, "x": null}]]}}}
    });
    assert_eq!(redact_config(&v), json!({
        "accounts": [
            {"name": "teacher", "perms": ["all"], "disabled": false},
            {"name": "sub", "desc": ""}
        ],
        "deep": {"a": {"b": {"c": [1, {"keep": true}, [{"x": null}]]}}}
    }));
}

#[test]
fn matches_key_names_exactly_and_never_touches_values() {
    let v = json!({
        "keyboard": true, "hashes": 1, "admins": [], "passwordHint": "h", "saltless": 0,
        "words": ["key", "salt", "admin", "hash", "password"], "name": "password"
    });
    assert_eq!(redact_config(&v), v);
}

#[test]
fn input_is_not_modified() {
    let v = json!({"key": 1, "a": [{"salt": 2}]});
    let before = v.clone();
    let _ = redact_config(&v);
    assert_eq!(v, before);
}

#[test]
fn no_secrets_left_anywhere() {
    let v = json!({"x": [{"y": {"key": 1, "z": [{"password": 2, "hash": 3}]}}], "salt": 4, "admin": 5});
    fn walk(v: &serde_json::Value) {
        match v {
            serde_json::Value::Object(m) => {
                for (k, x) in m {
                    assert!(!SECRETS.contains(&k.as_str()), "{k} left in output");
                    walk(x);
                }
            }
            serde_json::Value::Array(a) => a.iter().for_each(walk),
            _ => {}
        }
    }
    walk(&redact_config(&v));
}

#[test]
fn non_objects_pass_through_without_panicking() {
    for v in [json!(null), json!(true), json!(42), json!(1.5), json!("key"), json!([]), json!({}), json!([1, "salt", null])] {
        assert_eq!(redact_config(&v), v);
    }
    assert_eq!(redact_config(&json!([{"key": 1}, 2])), json!([{}, 2]));
}
