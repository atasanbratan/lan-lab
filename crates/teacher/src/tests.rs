//! Unit tests for the teacher app (compiled only under `cargo test`).
use super::upload_folder;
use serde_json::{json, Value};

/// Upload folders: the teacher's nick for the PC wins (imaged PCs all report the same name), then the student's own
/// name, then the connection id; the id always follows in brackets so two students never share a folder.
#[test]
fn upload_folder_names() {
    let id = "scrypt1abc";
    assert_eq!(upload_folder(&json!("Anna"), &json!("hp"), id), "Anna [scrypt1abc]", "nick set → nick");
    assert_eq!(upload_folder(&json!(""), &json!("hp"), id), "hp [scrypt1abc]", "empty nick → who");
    assert_eq!(upload_folder(&json!("  "), &json!("hp"), id), "hp [scrypt1abc]", "blank nick → who");
    assert_eq!(upload_folder(&Value::Null, &json!("hp"), id), "hp [scrypt1abc]", "no nick → who");
    assert_eq!(upload_folder(&Value::Null, &Value::Null, id), "scrypt1abc [scrypt1abc]", "no nick, no who → id");
    assert_eq!(upload_folder(&json!(""), &Value::Null, id), "scrypt1abc [scrypt1abc]");
    // a nick with path separators or a drive colon cannot leave the uploads folder or break the name on Windows
    let n = upload_folder(&json!("Room 4/Anna: B"), &json!("hp"), id);
    assert_eq!(n, "Anna_ B [scrypt1abc]");
    assert!(!n.contains(['/', '\\', ':']), "{n}");
    assert_eq!(upload_folder(&json!("..\\..\\evil"), &json!("hp"), id), "evil [scrypt1abc]");
    assert_eq!(upload_folder(&json!("Anna"), &json!("hp"), "192.168.1.5:5000"), "Anna [192.168.1.5_5000]", "id made safe too");
}
