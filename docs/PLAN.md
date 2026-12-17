# LanLab — production plan (agreed 2026-12-10)

**Scope.** Windows 10 22H2 / 11 (x64) and Ubuntu 22.04 / 24.04 (Xorg session). macOS is not supported.
Mixed rooms: teacher and student apps on both OSes. Full feature parity with the original product.
UI in English and Russian (follows OS language, switchable in Settings).

**Network.** Wired Ethernet, one managed switch per room (IGMP snooping on), all rooms on one VLAN.
A room is identified by its classroom key; the teacher picks a free channel automatically.
Screen/audio broadcasts stay multicast; a "network test" checks every student receives them.

**Security.** The control channel is encrypted with keys derived from the classroom key (32 random bytes).
Broadcasts are not encrypted. "Remote command" can be disabled per student PC.

**Install.** Teacher Setup.exe / Student Setup.exe (Windows, NSIS, unsigned) and teacher/student .deb (Ubuntu).
Student = system service (`lanlab-studentd`, admin/root) + per-user agent window. Installers open firewall ports.
The install guide explains SmartScreen / Defender / firewall allow-listing.

**Pairing.** First run on a student: pick the room from rooms found on the network, type the 6-digit PIN shown on
the teacher in "Add computers". PIN changes every time the dialog opens. Teachers have a "Room name".

**Updates.** Teacher pushes student updates over the LAN; students only install packages signed with the vendor key.
Teacher app quietly checks an update URL (setting). Installers are published by CI on `v*` tags (tags restricted to the owner).

**Licensing.** Offline `.lic` signed with the vendor Ed25519 key, bound to the teacher PC's machine code; student limit + expiry.
Trial 30 days unlimited, then 5 students; expired licenses fall back to 5 students. Clock rollback is detected.
Vendor-only license generator desktop app with an issued-licenses list. Seller name/contact are placeholders in one file.

**Support.** Local logs; "Export diagnostics" zip without keys or student names. No telemetry.

**Docs.** Install guide, teacher manual, student sheet — English and Russian (Russian to be reviewed by a native speaker).

**Repo.** Public for now (private again before the first sale); proprietary `LICENSE`.

**Delivery.** One PR per stage, CI green, screenshots:
1. Base layer: service, encryption, pairing, i18n scaffolding, installers, CI.
2. Finish every feature + Linux port + automated tests on Windows and Ubuntu.
3. Licensing, license generator, updates.
4. Russian text and manuals.
5. Real-hardware test with the checklist (`docs/TEST-CHECKLIST.md`); failing features get hidden until fixed.

**Engineering rule.** Tests are written by agents that do not write the implementation, from the specs in `docs/specs/`.
