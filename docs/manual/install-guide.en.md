# LanLab — Installation Guide

For school IT staff and teachers who set up a LanLab classroom.

Seller: [Company name] · [Website] · [Support email] · [Support phone]

---

## Contents

1. [What you need](#1-what-you-need)
2. [Check the network first](#2-check-the-network-first)
3. [Install the teacher computer](#3-install-the-teacher-computer)
4. [Install the student computers](#4-install-the-student-computers)
5. [Connect students to the classroom (pairing)](#5-connect-students-to-the-classroom-pairing)
6. [Unsigned installers: SmartScreen, Defender and antivirus](#6-unsigned-installers-smartscreen-defender-and-antivirus)
7. [Firewall and ports](#7-firewall-and-ports)
8. [Ubuntu: the Xorg session](#8-ubuntu-the-xorg-session)
9. [Updating the student computers over the network](#9-updating-the-student-computers-over-the-network)
10. [License](#10-license)
11. [Troubleshooting](#11-troubleshooting)
12. [Export diagnostics for support](#12-export-diagnostics-for-support)

---

## 1. What you need

**Computers**

| | Teacher computer | Student computers |
|---|---|---|
| Operating system | Windows 10 (22H2) or Windows 11, 64-bit; or Ubuntu 22.04 / 24.04 | same |
| Headset | Headset with a microphone (USB headsets work best) | One headset with a microphone per student |
| Rights to install | Administrator (Windows) or `sudo` (Ubuntu) | same |

macOS is not supported. You can mix Windows and Ubuntu in one room. For example, the teacher can use Windows
and the students can use Ubuntu.

**Files.** Your supplier gives you four installers (`<version>` is the version number, for example `1.0.0`):

| File | Install it on |
|---|---|
| `LanLab Teacher_<version>_x64-setup.exe` | Windows teacher computer |
| `LanLab Student_<version>_x64-setup.exe` | Windows student computers |
| `LanLab Teacher_<version>_amd64.deb` | Ubuntu teacher computer |
| `LanLab Student_<version>_amd64.deb` | Ubuntu student computers |

**Network.** Use wired Ethernet. Wi-Fi is not supported. See the next section.

---

## 2. Check the network first

LanLab sends voice and screen pictures to all students at once using *multicast*. Multicast works well on a
normal wired school network, but the switch must be set up correctly. Go through this list before installing:

- [ ] Every computer in the room (teacher and students) is connected **by cable** to the same switch, or to
      switches in the same network (VLAN). The teacher and students must be in the **same IP subnet**.
      Students find the teacher by a broadcast message, and broadcasts do not pass through routers.
- [ ] **Managed switch:** turn **IGMP snooping on**. Without it, the switch sends every voice and screen stream
      to every port, which can slow down the whole network.
- [ ] **IGMP querier:** if there is no multicast router on this network (usual in schools), turn on the
      **IGMP querier** on one switch in the VLAN. Without a querier, many switches with IGMP snooping stop
      forwarding the streams after a few minutes. Students then lose sound or picture in the middle of a lesson.
- [ ] **Unmanaged (simple) switch:** this works for one room. Multicast just goes to every port.
- [ ] If several LanLab classrooms share one VLAN, that is fine. Each teacher automatically picks a free channel.
- [ ] Multicast addresses used: `239.77.x.x` (audio) and `239.78.x.x` (video). Do not block them on the switch.
- [ ] Wired speed: 100 Mbit/s works. 1 Gbit/s is better for rooms with more than 20 students or frequent
      screen broadcasts.

After installing, run **Tools → Network test** on the teacher computer (see [section 11](#network-test)).
It shows straight away whether every student receives the streams.

---

## 3. Install the teacher computer

### Windows

1. Copy `LanLab Teacher_<version>_x64-setup.exe` to the teacher computer.
2. Right-click it and choose **Run as administrator**.
3. If Windows shows "Windows protected your PC", click **More info → Run anyway** (see [section 6](#6-unsigned-installers-smartscreen-defender-and-antivirus)).
4. Follow the installer. It installs into `C:\Program Files\LanLab Teacher` and adds Windows Firewall rules.
5. Start **LanLab Teacher** from the Start menu.

### Ubuntu

1. Copy the `.deb` file to the teacher computer.
2. Open a terminal in that folder and run:

   ```sh
   sudo apt install "./LanLab Teacher_<version>_amd64.deb"
   ```

   If the ufw firewall is active, the package opens the LanLab ports automatically.
3. Start **LanLab Teacher** from the applications menu.

### First sign-in

![Teacher sign-in window](img/teacher-sign-in.png)

1. Sign in with user name **admin** and an **empty password**.
2. Type the **Teacher name** and the **Course** (for example "English B1"). Students see these.
3. Click **Sign in**. LanLab spends a few seconds looking for a free channel, then opens the classroom.
4. Set a password for the admin account straight away: **Settings** (the sliders icon at the top of the right panel) →
   **Accounts** → **Password**, then **Save accounts**. You can also add accounts for other teachers there.
5. Give the room a clear name: **Settings → Classroom → Room name** (for example "Room 204"). Students pick
   this name when they join.

> **Important.** The teacher computer holds the *classroom key*, a secret that ties the students to this room.
> If you reinstall the operating system on the teacher computer or delete LanLab's settings
> (`%APPDATA%\LanLabTeacher` on Windows, `~/.config/LanLabTeacher` on Ubuntu), you must pair all students again.

---

## 4. Install the student computers

Install students **one computer at a time**, or several in parallel if you have helpers. Each student needs the
student app and its background service. The installer sets up both.

### Windows

1. Copy `LanLab Student_<version>_x64-setup.exe` to the student computer (a USB stick or a network share).
2. Right-click → **Run as administrator**. Get past SmartScreen if it appears (see [section 6](#6-unsigned-installers-smartscreen-defender-and-antivirus)).
3. The installer:
   - installs into `C:\Program Files\LanLab Student`;
   - creates and starts the Windows service **LanLabStudent** (it starts automatically with Windows and restarts
     itself if it stops);
   - adds Windows Firewall rules for `lanlab-student.exe` and `lanlab-studentd.exe`.
4. A moment later the student window opens with **Join a classroom**. Pair the computer now (section 5).

### Ubuntu

1. Copy the `.deb` file to the student computer.
2. In a terminal:

   ```sh
   sudo apt install "./LanLab Student_<version>_amd64.deb"
   ```

   The package:
   - installs and starts the system service `lanlab-studentd`;
   - starts the student window at every login;
   - switches the login screen to the **Xorg** session (see [section 8](#8-ubuntu-the-xorg-session));
   - opens the LanLab ports in ufw if ufw is active.
3. **Log out and back in (or restart)** once, so that the Xorg session takes effect.
4. After login the student window opens with **Join a classroom**. Pair the computer (section 5).

### Silent install (optional, for IT)

The Windows installers are standard NSIS installers. You can deploy them silently from an elevated command
prompt or a software deployment tool with the `/S` switch:

```bat
"LanLab Student_<version>_x64-setup.exe" /S
```

Each student must still be paired once in person (section 5), because pairing needs the PIN from the teacher.

---

## 5. Connect students to the classroom (pairing)

Pairing tells a student computer which classroom it belongs to. You do it **once per student computer**.
After that, the student connects to its teacher automatically every time both computers are on.

**On the teacher computer**

1. Sign in to LanLab Teacher.
2. Click **Add computers** in the blue status bar at the bottom (or go to **Management ▾ → Add computers…**
   above the right panel).
3. A window shows the **room name** and a large **6-digit PIN**. Keep this window open while you go round
   the room.

**On each student computer**

![Join a classroom](img/student-join.png)

1. In the **Join a classroom** window, click your room in the list. A room that is accepting computers right now
   shows **Adding computers** in green. If your room is missing, click **Refresh**.
2. Type the PIN from the teacher screen and click **Join**.
3. The student shows "Joined …" and appears in the teacher's list "Added in this session".

**Good to know**

- The PIN changes **every time** "Add computers" is opened, and after **3 wrong attempts**. Students can join
  only while the window is open. Close it when you are done.
- To move a student computer to another classroom: right-click the LanLab icon in the student's system tray →
  **Change classroom…** (needs the student administrator password, see below), then pair it again.
- **Student administrator password.** Changing the classroom, the student settings, exporting diagnostics and
  closing the student app all ask for this password. It is **empty** by default. Set one, so that pupils cannot
  leave the class:
  - for many computers at once: on the teacher, select the students, then **Management ▾ → Reset student admin
    password…**;
  - on one computer: tray icon → **Settings…** → **New administrator password**.

---

## 6. Unsigned installers: SmartScreen, Defender and antivirus

The LanLab installers are **not code-signed** with a commercial certificate. Windows and some antivirus programs
are more careful with unsigned programs. This does not mean the files are dangerous, but you have to confirm them
once. Only use installers that came directly from your supplier.

### Windows SmartScreen ("Windows protected your PC")

1. Click **More info**.
2. Click **Run anyway**.

If there is no **Run anyway** button, the file may still be marked as downloaded from the internet. Right-click
the file → **Properties** → tick **Unblock** at the bottom → **OK**, then run it again.

### Smart App Control (Windows 11)

On some new Windows 11 computers, **Smart App Control** blocks unsigned programs completely, with no "Run anyway"
button. Check it in **Windows Security → App & browser control → Smart App Control**. If it is **On**, LanLab
cannot run. Turning it off is up to your IT administrator. Note that on current Windows versions it can only
be turned back on by resetting Windows.

### Microsoft Defender Antivirus

If Defender removes or blocks a LanLab file:

1. Open **Windows Security → Virus & threat protection → Protection history**.
2. Find the LanLab entry, then choose **Actions → Allow** (or **Restore**).
3. To prevent this in future, add folder exclusions: **Virus & threat protection → Manage settings →
   Exclusions → Add or remove exclusions → Add an exclusion → Folder**:
   - teacher: `C:\Program Files\LanLab Teacher`
   - students: `C:\Program Files\LanLab Student`

In a managed school network (Group Policy, Intune or similar), IT can add the same folder exclusions centrally.

### Other antivirus programs (Kaspersky, ESET, Dr.Web, Avast/AVG and others)

Menu names differ between products and versions. In every product, do the same two things:

1. **Trust the programs** (add them to "trusted applications" or "exclusions"):
   - teacher: `C:\Program Files\LanLab Teacher\lanlab-teacher.exe`
   - students: `C:\Program Files\LanLab Student\lanlab-student.exe` and
     `C:\Program Files\LanLab Student\lanlab-studentd.exe`
2. **Allow network access** for the same programs if the antivirus has its own firewall. Allow incoming and
   outgoing connections on the **local network**, including UDP. See section 7 for the ports.

Some antivirus programs flag the student app because it can lock the keyboard, take screenshots for the teacher
and control the computer remotely. Those are normal language-lab functions. Trusting the programs as described
above solves this.

---

## 7. Firewall and ports

The installers set up the firewall for you:

- **Windows:** inbound Windows Firewall rules for the LanLab programs, for all network profiles.
- **Ubuntu:** `ufw allow` rules for the ports below, **if ufw is active during installation**.

LanLab uses these ports:

| Port | Protocol | Direction | What it is for |
|---|---|---|---|
| 47811 | UDP (broadcast) | teacher → students | The teacher announces the classroom. Students use this to find rooms. |
| 47812 | TCP | students → teacher | Control channel (encrypted): commands, messages, files |
| 47813 | TCP | students → teacher | Teacher media server: students stream videos, audio and exam files from it |
| 47820 | UDP multicast `239.77.x.x` | both ways | Voice (teacher to class, group chats, student speech) |
| 47821 | UDP multicast `239.78.x.x` | both ways | Screen and camera pictures |

### If you need to open the ports by hand

**Ubuntu**, for example if you turned on ufw after installing LanLab:

```sh
sudo ufw allow 47811/udp
sudo ufw allow 47812/tcp
sudo ufw allow 47813/tcp
sudo ufw allow 47820/udp
sudo ufw allow 47821/udp
```

**Windows**, if the rules are missing. Run in an elevated command prompt:

```bat
netsh advfirewall firewall add rule name="LanLab Teacher" dir=in action=allow profile=any program="C:\Program Files\LanLab Teacher\lanlab-teacher.exe"
netsh advfirewall firewall add rule name="LanLab Student" dir=in action=allow profile=any program="C:\Program Files\LanLab Student\lanlab-student.exe"
netsh advfirewall firewall add rule name="LanLab Student Service" dir=in action=allow profile=any program="C:\Program Files\LanLab Student\lanlab-studentd.exe"
```

**Domain networks:** if Group Policy does not allow local firewall rules ("Apply local firewall rules: No"),
the rules created by the installer are ignored. Ask your domain administrator to add the same program rules, or
the port rules from the table above, in a Group Policy.

---

## 8. Ubuntu: the Xorg session

Screen monitoring, screen broadcast, remote control and keyboard/mouse locking **need the Xorg session** on
Ubuntu. They do not work under Wayland, which is Ubuntu's default.

- The student package turns Wayland off on the login screen (it sets `WaylandEnable=false` in
  `/etc/gdm3/custom.conf`). After **one logout or restart**, Ubuntu uses Xorg automatically.
- To check: open a terminal and run `echo $XDG_SESSION_TYPE`. It must print `x11`.
- If a student still runs a Wayland session, the student window shows **"Xorg session needed"** and the teacher
  sees a yellow warning triangle on that student's icon. On that computer: log out, click the gear icon at the
  bottom right of the login screen, choose **Ubuntu on Xorg**, and log in again.
- An Ubuntu **teacher** computer must also use Xorg if you want to broadcast its screen. Pick
  **Ubuntu on Xorg** on the login screen the same way.

---

## 9. Updating the student computers over the network

You do not need to visit every student computer to update LanLab. The teacher computer passes the update to the
students over the classroom network. Students only install packages signed by the LanLab vendor. A file that has
been changed or does not come from the vendor is refused.

**Step 1: get the update onto the teacher computer** (needs internet on the teacher computer)

1. **Settings → Updates → Check now.** If a new version exists, you see "Update available".
2. To update the teacher app itself, click **Download teacher update** and install it like the first time.
3. Click **Download student updates**. The signed student installers are saved to `Documents\LanLab\Updates`.

*No internet on the teacher computer?* Your supplier can give you the update files. Copy `latest.json`, the
student installers and their `.sig` files into `Documents\LanLab\Updates` on the teacher computer.

**Step 2: send it to the students**

1. Make sure the students are switched on and online.
2. **Tools → Update students.** The list shows every online student with its system, version and what will
   happen ("will update", "up to date").
3. Click **Update N students**. Each student downloads the package from the teacher, checks the signature,
   installs it silently and restarts LanLab. The **Result** column shows the progress.

The teacher app also checks quietly for updates when it starts and shows a short message if a new version is
available.

---

## 10. License

LanLab is licensed **per teacher computer**.

| Situation | Students that can connect |
|---|---|
| **Trial**: first 30 days after the first start | Unlimited |
| Trial over, no license | 5 |
| Valid license | The number in your license |
| License expired | 5 |
| License made for a different computer | 5 |
| The computer clock was set back | 5, until the clock is correct again |

The status bar shows the state, for example **"Trial: 21 days left"**. When more students try to connect than
allowed, the extra computers are refused and a banner says **"Student limit reached"**.

### Getting and loading a license

1. On the teacher computer, open **About** (the ⓘ icon at the top right) → **License**.
2. Click **Copy** next to the **Machine code** (it looks like `ABCD-1234-EF56-7890`).
3. Send the machine code to your supplier ([Support email]) with your order details.
4. You receive a license file ending in **`.lic`**. Save it on the teacher computer.
5. **About → License → Load license file…**, then choose the file. The mode changes to **Licensed** and shows
   the customer name, the student limit and the expiry date.

**Replacing the teacher computer, or reinstalling Windows/Ubuntu on it?** The machine code changes. Send the new
machine code to your supplier to get a re-issued license.

**Keep the computer clock correct.** If the date is moved backwards, LanLab notices and limits the class to
5 students until the date is right again.

---

## 11. Troubleshooting

### Network test

On the teacher computer: **Tools → Network test → Start test.** LanLab sends 200 test packets on the audio and
video channels and every student reports how many arrived:

| Result | Meaning | What to do |
|---|---|---|
| **OK** (98 % or more) | Fine | — |
| **weak** (90–97 %) | Some loss. Sound may crackle or the picture may stutter. | Check the cable and switch port. Lower the screen broadcast frame rate in Settings. |
| **fails — check IGMP / cable** | Streams do not arrive | Check IGMP snooping and the querier (section 2), the firewall (section 7) and the cable |
| **no answer** | Student did not reply | The student is not really connected. See below. |

### Common problems

| Problem | Likely cause and fix |
|---|---|
| The student does not see the room in "Join a classroom" | The teacher is not signed in. Or the student is in a different subnet/VLAN (broadcasts do not cross routers). Or the student firewall blocks UDP 47811. Click **Refresh** after fixing. |
| The room is listed but the PIN is refused | "Add computers" must be open on the teacher. The PIN changes after 3 wrong tries and each time the window opens, so read it again. Check that TCP 47812 is allowed on the teacher. |
| A paired student stays grey (offline) on the teacher | Check that the student service runs. Windows: open `services.msc` and find **LanLabStudent** (Running, Automatic). Ubuntu: `systemctl status lanlab-studentd`. Restart the computer if needed. |
| The student window says "LanLab service is not running" | Same as above: start the service, or reinstall LanLab Student. |
| Commands work but there is no sound or no picture | Multicast problem: run the Network test. Check IGMP snooping and the querier, and UDP 47820/47821 in the firewall. |
| Sound stops after a few minutes | Typical sign of IGMP snooping without a querier. Turn on the IGMP querier on the switch. |
| Yellow triangle on an Ubuntu student icon | The student uses Wayland. See section 8. |
| "Student limit reached" banner | The license allows fewer students. See section 10. |
| A video does not play on students | Use MP4 (H.264), WebM, MP3, WAV or OGG. On Ubuntu, the GStreamer plugins must be installed (`sudo apt install gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav`). |
| Remote command reports "disabled on this computer" | Someone turned off **Allow the teacher to run programs on this computer** in the student settings (tray icon → Settings…). |
| USB "Read only" has no effect on Ubuntu | On Ubuntu, Device Control can only allow or forbid USB storage. |
| "Update students" reports a failure | Make sure the files in `Documents\LanLab\Updates` are complete and came from the vendor. A package with a bad signature is always refused. |
| Ctrl+Alt+Del still works on a locked student | Windows does not let any program block Ctrl+Alt+Del. This is expected. |
| A pupil closed or hid the student app | Closing needs the student administrator password. Set one (section 5). On Windows, the service restarts the student window within a few seconds. |

### Where the log files are

| Program | Log file |
|---|---|
| Teacher (Windows) | `%APPDATA%\LanLabTeacher\teacher.log` |
| Teacher (Ubuntu) | `~/.config/LanLabTeacher/teacher.log` |
| Student service (Windows) | `%ProgramData%\LanLab\studentd.log` (administrators only) |
| Student service (Ubuntu) | `/var/lib/lanlab/studentd.log` (root only) |
| Student window (Windows) | `%APPDATA%\LanLabStudent\agent.log` |
| Student window (Ubuntu) | `~/.config/LanLabStudent/agent.log` |

---

## 12. Export diagnostics for support

If you contact support, please attach a diagnostics file. It does **not** contain passwords, the classroom key or
the names of your students.

**Teacher computer:** **About → Export diagnostics…** → choose where to save the `.zip`. It contains the teacher
log, the settings without passwords or keys, version information, network information and the number and
operating systems of online students (no names).

**Student computer:** right-click the LanLab tray icon → **Export diagnostics…** → type the student administrator
password → save the `.zip`. It contains the service and student logs and the settings without the key or password.

Send the file to **[Support email]** with a short description: what you did, what you expected and what happened.

LanLab sends no data to the internet except the optional update check (Settings → Updates).
