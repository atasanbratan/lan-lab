# LanLab — real classroom test checklist

Stage 5 of [PLAN.md](PLAN.md): test every feature on real hardware. Any feature that fails is hidden in the UI
until it is fixed.

## Test setup

| Role | Machine | Notes |
|---|---|---|
| **T**: teacher | Windows 10 22H2 or 11, x64 | Headset with microphone, webcam (for camera broadcast) |
| **W**: student 1 | Windows 10/11, x64 | Headset with microphone, a USB stick, a CD/DVD drive if available |
| **U**: student 2 | Ubuntu 22.04 or 24.04 (GDM) | Headset with microphone, a USB stick |

- All three are wired to **one managed switch** with IGMP snooping **on** and an IGMP querier enabled. No Wi-Fi.
- Use the release installers (the four files from the GitHub release), not dev builds.
- Test media: one MP4 (H.264) video, one MP3, one WAV, a small exam paper (a choice, a fill-in, an essay and an
  oral question), a `.txt` choice-question file, a 50 MB file and a folder for file transfer.
- Unless a line says otherwise, the action is done on **T** and checked on **W** and **U**.
- Fill **W** and **U** with `P` (pass), `F` (fail) or `–` (not applicable). Put the bug or issue number in **Notes**.
- "Not on Linux" items (see [README](../README.md#known-limits)) are marked `–` in the U column when the stated
  limit is the only difference.

Tester: ____________ Date: ____________ Version: ____________ Switch model: ____________

---

## A. Installation and first run

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| A1 | Teacher install (Windows) | Run the Teacher Setup.exe as administrator. Get past SmartScreen with "More info → Run anyway". | Installs to `C:\Program Files\LanLab Teacher`. Start menu entry. Firewall rule "LanLab Teacher" exists (`wf.msc`). | – | – | T only: __ |
| A2 | Student install (Windows) | Run the Student Setup.exe on W as administrator | Service **LanLabStudent** is Running/Automatic. Student window opens with "Join a classroom". Two firewall rules exist. | | – | |
| A3 | Student install (Ubuntu) | `sudo apt install "./LanLab Student_<v>_amd64.deb"` on U, with ufw enabled | `systemctl status lanlab-studentd` is active. `ufw status` lists 47811/udp, 47812/tcp, 47813/tcp, 47820/udp, 47821/udp. `/etc/gdm3/custom.conf` has `WaylandEnable=false`. | – | | |
| A4 | Xorg after re-login | Log out and in on U. Run `echo $XDG_SESSION_TYPE`. | Prints `x11`. Student window opens at login. | – | | |
| A5 | Wayland warning | On U, re-enable Wayland temporarily and log in to a Wayland session | Student shows "Xorg session needed". Teacher shows a yellow triangle on U's icon. (Revert afterwards.) | – | | |
| A6 | Teacher first sign-in | Sign in as `admin` with an empty password. Set teacher name and course. | Finds a free channel within a few seconds. Main window opens. Status bar shows the room and channel. | – | – | T only: __ |
| A7 | Trial state | Look at the status bar and About → License | Shows "Trial: N days left". Mode Trial, limit unlimited, machine code in `XXXX-XXXX-XXXX-XXXX` format. | – | – | T only: __ |
| A8 | Language | Switch the language in Settings on T and in the student tray Settings | All UI text switches between English and Russian. No untranslated strings. Choice survives restart. | | | |

## B. Pairing and connection

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| B1 | Room list | Open **Add computers** on T. Look at "Join a classroom" on the student. | The room is listed with "Adding computers". Refresh works. | | | |
| B2 | Pair with correct PIN | Type the PIN shown on T and click Join | "Joined …". The student is listed under "Added in this session" and appears online. | | | |
| B3 | Wrong PIN | Type a wrong PIN 3 times on a not-yet-paired student | Each attempt is refused. After 3 failures the PIN on T changes. | | | |
| B4 | PIN only while open | Close Add computers, then try to pair | Pairing fails. The room no longer shows "Adding computers". | | | |
| B5 | Auto-reconnect | Restart the student computer | It reconnects to T automatically after login without a PIN. | | | |
| B6 | Teacher restart | Close and restart the teacher app | Students reconnect within ~10 s. | | | |
| B7 | Cable pull | Unplug the student cable for 30 s, then plug it back in | The student goes offline, then online again by itself. | | | |
| B8 | Service restart | Windows: stop the LanLabStudent service in `services.msc`. Ubuntu: `sudo systemctl restart lanlab-studentd`. | Windows: the service restarts itself within ~5 s. Student window shows "LanLab service is not running", then recovers. | | | |
| B9 | Change classroom | Tray → Change classroom… → admin password → pair again | Wrong password refused. With the right password, re-pairing works. | | | |
| B10 | Network test | Tools → Network test → Start test | Both students show audio and video at ≥ 98 % (**OK**). | | | |
| B11 | Network test, IGMP off | Repeat B10 with IGMP snooping on but the querier off, after waiting 5 min | Record what happens (expected: may drop, which confirms the install guide note) | | | |

## C. Student area and context menu

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| C1 | Views | Student view ▾ → Icons / List / Screen thumbnails | All three show both students. Thumbnails show live screens. | | | |
| C2 | Selection | Click, Ctrl+click, Shift+click, rubber band, Select all | Status bar "Selected" count is correct | | | |
| C3 | Rename and layout | Double-click to rename. Drag icons. Restart T. | Name and positions are kept | | | |
| C4 | Arrange / align / lock icons | Context menu on an empty area | Icons are arranged. Locked icons cannot be dragged. | | | |
| C5 | Class model | Save class model… then Reset class model then Load class model… | Layout and names come back | | | |
| C6 | Raise hand | Student clicks Raise hand | ✋ badge and pop-up on T. "Clear raised hands" removes it. | | | |
| C7 | Student details | Context menu → Student details | Correct host, user, IP, OS and version | | | |
| C8 | Clear offline students | Switch a student off, then use Clear offline students | Its icon disappears | | | |
| C9 | Synchronize time | Set a student's clock 5 min wrong, then use Synchronize system time | The student clock is corrected | | | |

## D. Toolbar tools

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| D1 | Broadcast | Click Broadcast and speak | Clear voice in both student headsets. Stops when clicked again. | | | |
| D2 | Voice Demo | Select W, click Voice Demo. W speaks. | T and U hear W | | | |
| D3 | Store voice | Oral training ▾ → Store voice with an MP3 | The file appears in the student's Study folder | | | |
| D4 | Repeat practice | Oral training ▾ → Repeat practice, start for all | Player with waveform, A-B repeat, bookmarks, record and play own voice all work | | | |
| D5 | Sound practice | Oral training ▾ → Sound practice | Sentence-by-sentence playback and recording work | | | |
| D6 | Voice compare | Oral training ▾ → Voice compare | Blue/orange waveforms, "Play both" works | | | |
| D7 | Listen to student | During D4, select W → Listen to selected student | T hears W. W does not hear T. | | | |
| D8 | Group chat | Group chat → Random, 2 per group → Make groups → Start all groups | W and U hear each other. Monitor / Join / Cycle work. End all groups stops it. | | | |
| D9 | Topic discussion | Create a topic, assign both, Load material, Start discussion | Students see the topic and material and can write. T can read and write. | | | |
| D10 | Group management | Create a group, add both students, auto-create from seat order | Groups saved and reused in D8 (fixed) and D11 | | | |
| D11 | Group teaching | Make W the leader with all permissions, Start all groups | W gets the leader toolbar. W's screen broadcast, voice, message and files reach U. Leaders' desktops rotate on T. | | | |
| D12 | Multi Broadcast | Group 1 = W with MP4, group 2 = U with MP3, Start broadcasting | Each student gets only their own file. Teacher join works. | | | |
| D13 | Simultaneous translation | Media file, W = interpreter, Interpretation begins | W hears the original. U hears W. Teacher comments pauses and U hears T. | | | |
| D14 | Role playing | Open MP4, select both as actors, Play to students, Start role play | Clip sound muted. Actors hear each other. "Your turn" banner. Release information sends a notice. | | | |
| D15 | Video (cinema) | Video → MP4 → start, then pause and seek on T | Plays full screen on both, in sync. Input locked. Stop closes it. | | | |
| D16 | Camera broadcast | Click Camera broadcast | Webcam picture (and voice) on both students | | | |
| D17 | Screen Broadcast | Full screen, then windowed (Settings), with and without input lock | Teacher screen visible and smooth on both. Settings respected. | | | |
| D18 | Class exercise: Choice | Import a .txt question file, Start exercise, answer on students, End and show results | Answers counted per option. Correct ones marked. Score on icons. | | | |
| D19 | Class exercise: Writing / Oral answer / Buzzer | Run each kind once | Answers arrive. Buzzer: only the first buzz counts when the setting is on. | | | |
| D20 | Self-learning | Add 3 files, Start for all; student saves one; End self-learning | Library opens. Saved copy is in the Study folder. End closes it. | | | |
| D21 | Messages: Send message | Chat with W, reply from W | Two-way messages. Unread mark on T. | | | |
| D22 | Messages: Send notice | Send a notice to all | Pop-up on both | | | |
| D23 | Submit file / View submitted files | Student → Submit file. T → View submitted files → Open folder | File in `Documents\LanLab\Submitted`. Notification on T. | | | |
| D24 | Internet access control: URL | Black list `example.com`, Apply. Then white list mode. | Blocked site does not load in the student's browser. White list allows only listed sites. Rules apply to a student that connects later. | | | |
| D25 | Internet access control: process | Black list `notepad.exe` (W) / `gedit` (U) | The program is closed or cannot start | | | |
| D26 | Device Control: USB | Forbid, then Read only, then Allow; re-plug the stick each time | W: all three work. U: Allow and Forbid work (read-only not supported, expected). | | | |
| D27 | Device Control: no-exec and CD-ROM | Forbid running from removable drives. Forbid CD-ROM. | Program on the stick does not start. CD drive is blocked. | | | |
| D28 | Web Demo | Open `https://example.com` | The page opens in the student's default browser | | | |
| D29 | Tools: Screen recording | Start, wait 10 s, Stop screen recording | WebM file in `Documents\LanLab\ScreenRecordings` plays | – | – | T only: __ |
| D30 | Tools: Student login / logout | Student login, students sign in. Then Student logout. | Names appear on icons. "Logged in" count updates. Logout message shown. | | | |
| D31 | Tools: Lock / unlock keyboard and mouse | Lock, try typing and moving the mouse, unlock | Input blocked, then free again (Ctrl+Alt+Del cannot be blocked, expected) | | | |
| D32 | Tools: Lock / unlock screen | Lock screen with a custom message (Settings → Students) | Message shown full screen and input blocked. Unlock restores. | | | |
| D33 | Tools: Remote setting | Set volume 30 %, mic volume, display off after 5 min / sleep 10 min, resolution 1280×720 | Values applied on the students | | | |
| D34 | Tools: Remote logon | Remote logon | LanLab sign-in prompt appears on the students | | | |
| D35 | Stop | Start Broadcast + Screen Broadcast + lock, then click Stop | Everything stops and unlocks | | | |
| D36 | Customize toolbar / permissions | Hide two tools. Create a non-admin account with limited tools and sign in with it. | Hidden tools are gone. The limited account sees only the allowed tools. | – | – | T only: __ |

## E. Right panel and audio dock

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| E1 | Screen Monitoring | Open it with 1/4/9/16 per page, auto-rotate on | Live screens. Pages rotate at the set interval. | | | |
| E2 | Remote Control | Select a student → Remote Control. Type and click. | Mouse and keyboard work on the student. Closing the window ends it. | | | |
| E3 | Remote Command | Run `notepad.exe` (W) / `gedit` (U) | Program starts on the student | | | |
| E4 | Remote Command disabled | On the student, untick "Allow the teacher to run programs" (tray Settings), then repeat E3 | Refused with "disabled on this computer" | | | |
| E5 | ePointer | Open, draw with each tool, freeze screen, whiteboard, undo, save picture, Esc | All tools work. With Screen Broadcast on, students see the drawing. | | | |
| E6 | Roll Call | Start roll call (60 s), students sign in, Export | Present count correct. CSV opens in Excel/LibreOffice with correct characters (also Cyrillic). | | | |
| E7 | Transfer Files | Send the 50 MB file and a folder to the default and a custom folder, with "open" on | Files arrive complete in `Downloads\LanLab` / the custom folder. Progress shown. | | | |
| E8 | Start & Shutdown | Restart with a 10 s countdown. Log off. Shut down. Power on (Wake-on-LAN). | Each action works. WoL wakes a switched-off student (if WoL is enabled in BIOS). | | | |
| E9 | Show / Hide Panel | Click both | Student window appears / hides | | | |
| E10 | Intercom | Context menu → Intercom with W. Then with listen-in on. | T and W talk privately. With listen-in, U hears too. | | | |
| E11 | Student demo | Context menu → Student demo (W) → Show to class | U and T see W's screen and hear W | | | |
| E12 | Dock: Record / Play | Record 10 s, Stop, Play | WAV in `Documents\LanLab\Recordings`, plays back | – | – | T only: __ |
| E13 | Dock: Devices and sliders | Change the microphone. Move the speaker and mic sliders. | Level meter reacts. Volume changes heard by the students. | – | – | T only: __ |
| E14 | Reset student admin password | Management ▾ → Reset student admin password… for both | The new password is required on the students for Settings / Exit | | | |
| E15 | Synchronize students' system time | Management ▾ → Synchronize students' system time | Clocks match T | | | |

## F. Exams

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| F1 | Exam editor | Create a paper with every question type, groups, attachments, random order. Save, reopen, Import exam (txt and Word), Preview/Print. | All work. Paper reopens unchanged. | – | – | T only: __ |
| F2 | Start exam | Paper A for W, paper B for everyone else, media file at 0 min, 10 min limit, hand-in after 1 min | Each student gets the right paper. Media plays. Hand-in blocked for the first minute ("Not yet allowed"). | | | |
| F3 | Hand in | Students answer and click Hand in | Submitted count on T updates | | | |
| F4 | Suspend / continue | Suspend with a reason. Restart T. Exam → Continue pending exam. | The exam resumes with answers kept | | | |
| F5 | Time limit | Let the time run out | Exam ends and is collected automatically | | | |
| F6 | Analysis | Answer analysis, Score analysis, Question analysis | Correct scores, bands and per-option counts | – | – | T only: __ |
| F7 | Display answer / Save exam / Re-collect | Use each | Students see correct answers. HTML results file opens. Re-collect gets the answers again. | | | |
| F8 | Oral exam | Test record, then Exam begins with a media file (2 min), End and collect, then the same with Teacher's voice | Answers saved as audio in the chosen folder. "✓ received". Playback works. | | | |

## G. Settings, licensing, updates, support

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| G1 | Settings persistence | Change one option in each tab, restart T | All kept | – | – | T only: __ |
| G2 | Hide tray icon | Settings → Students → Hide the student tray icon | Tray icon disappears on the students | | | |
| G3 | Lock on connection loss | Enable, then close T | Student screens lock. Unlock when T returns. | | | |
| G4 | Room name | Change the room name, open Add computers | The new name is shown on unpaired students | | | |
| G5 | Load license | Generate a `.lic` for T's machine code with 1 student in the License Manager. Load it. | Mode Licensed, customer and limit shown | – | – | T only: __ |
| G6 | Student limit | With the 1-student license, connect both students | The second is refused. "Student limit reached" banner on T. | | | |
| G7 | Wrong-machine license | Load a license made for another machine code | Mode "License is for another computer", limit 5 | – | – | T only: __ |
| G8 | Clock rollback | Set T's date back 3 days, restart T | Mode "System clock was set back", limit 5. Fixing the date restores it. | – | – | T only: __ |
| G9 | Update check | Settings → Updates → Check now | Correct latest version shown. "Download teacher update" opens the file. | – | – | T only: __ |
| G10 | Update students | Install an older student version on W and U. Download student updates, then Tools → Update students. | Both update silently, restart and reconnect with the new version | | | |
| G11 | Bad update refused | Replace a student installer in `Documents\LanLab\Updates` with a modified copy (keep the old `.sig`), then Update students | Refused and reported as failed. The student stays on its version. | | | |
| G12 | Teacher diagnostics | About → Export diagnostics… | The zip has teacher.log, config.json (no key/salt/hash, no nicknames), versions.txt, network.txt, students.txt (no names) | – | – | T only: __ |
| G13 | Student diagnostics | Tray → Export diagnostics… (admin password) | The zip has studentd.log, agent.log, config.json without key/salt/admin | | | |
| G14 | Student exit | Tray → Exit… | Wrong password refused. With the right password the app closes. Windows: the service restarts the window. | | | |
| G15 | Remote uninstall | Tools → Remote uninstall on W and U | LanLab Student is removed and the service is gone | | | |
| G16 | Manual uninstall | Windows: Apps → uninstall. Ubuntu: `sudo apt remove lanlab-student`. | Service and firewall rules removed. On Ubuntu, ufw rules still needed by an installed teacher package stay. | | | |

## H. Documents

| # | Feature | Steps | Expected result | W | U | Notes |
|---|---|---|---|---|---|---|
| H1 | Install guide | Follow `docs/manual/install-guide.en.md` on a fresh machine | Every step matches the real installer and UI | | | |
| H2 | Teacher manual | Spot-check 10 features against `docs/manual/teacher-manual.en.md` | Names and behaviour match | – | – | T only: __ |
| H3 | Russian documents | Native speaker reviews `docs/manual/*.ru.md` against the Russian UI | Natural wording. UI names match the Russian interface. Remove the "draft" notes. | – | – | |

---

## Summary

| Area | Pass | Fail | Hidden until fixed |
|---|---|---|---|
| A. Installation | | | |
| B. Pairing and connection | | | |
| C. Student area | | | |
| D. Toolbar tools | | | |
| E. Right panel and dock | | | |
| F. Exams | | | |
| G. Settings, license, updates | | | |
| H. Documents | | | |
