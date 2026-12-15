//! stage2.md: `sys::set_url_filter` binds the proxy port 127.0.0.1:47829 itself and returns Err when it is in
//! use. The bind happens before any system proxy change, so with the port held this never touches the
//! machine's real proxy settings. Own file: the filter state is process-global.

use labcore::sys::{set_url_filter, Filter};
use std::net::TcpListener;

#[test]
fn enabling_url_filter_with_proxy_port_taken_returns_err() {
    let Ok(_hold) = TcpListener::bind("127.0.0.1:47829") else {
        eprintln!("SKIP: 127.0.0.1:47829 already in use by another program; cannot hold it safely");
        return;
    };
    // safety: if a second bind could succeed here, set_url_filter would go on to change the real proxy
    if TcpListener::bind("127.0.0.1:47829").is_ok() {
        eprintln!("SKIP: this OS lets a second socket bind 127.0.0.1:47829; running would touch the system proxy");
        return;
    }
    for mode in ["black", "white", "forbid"] {
        let f = Filter::from_json(&serde_json::json!({"mode": mode, "list": ["example.com"]}));
        let r = set_url_filter(f);
        assert!(r.is_err(), "mode {mode}: enabling the filter with port 47829 busy must return Err");
        assert!(format!("{:#}", r.unwrap_err()).contains("47829"), "error should name the port");
    }
}
