//! Shared core of the LAN language lab: wire protocol, discovery, auth,
//! real-time audio/video over multicast, and student-side OS controls.

pub mod audio;
pub mod auth;
pub mod diag;
pub mod i18n;
pub mod license;
pub mod net;
pub mod nettest;
pub mod pair;
pub mod secure;
pub mod sys;
pub mod video;

pub use image;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// UDP port the teacher broadcasts its beacon to.
pub const DISCOVERY_PORT: u16 = 47811;
/// TCP control port on the teacher.
pub const CONTROL_PORT: u16 = 47812;
/// HTTP port on the teacher for media/resources.
pub const HTTP_PORT: u16 = 47813;
pub const AUDIO_PORT: u16 = 47820;
pub const VIDEO_PORT: u16 = 47821;

/// Well-known multicast group ids inside a channel (both audio and video).
pub mod groups {
    /// Whole class (broadcast, demo, interpretation, role play).
    pub const CLASS: u8 = 0;
    /// Teacher → translator back-channel.
    pub const TEACHER_ONLY: u8 = 1;
    /// Teacher ↔ one student intercom / monitoring.
    pub const PRIVATE: u8 = 2;
    /// Group chat / group teaching groups start here (group n => FIRST_GROUP + n).
    pub const FIRST_GROUP: u8 = 10;
}
