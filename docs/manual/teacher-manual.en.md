# LanLab Teacher — User Manual

This manual explains how to run lessons with LanLab. To set up the classroom (installing, pairing students,
network, license), see the [Installation Guide](install-guide.en.md).

Seller: [Company name] · [Website] · [Support email] · [Support phone]

> Some older pictures in this manual come from an earlier build. They may show a slightly different label
> ("Communication" instead of **Messages**) or the classroom key in the status bar. The functions are the same.

---

## Contents

1. [Starting a lesson](#1-starting-a-lesson)
2. [The main window](#2-the-main-window)
3. [The student area](#3-the-student-area)
4. [Who a command goes to](#4-who-a-command-goes-to)
5. [Toolbar tools](#5-toolbar-tools)
6. [The right panel](#6-the-right-panel)
7. [Exams](#7-exams)
8. [Oral training and the oral exam](#8-oral-training-and-the-oral-exam)
9. [Group work](#9-group-work)
10. [Watching and controlling student screens](#10-watching-and-controlling-student-screens)
11. [Settings](#11-settings)
12. [About, license and diagnostics](#12-about-license-and-diagnostics)
13. [Ending a lesson](#13-ending-a-lesson)
14. [Where LanLab saves files](#14-where-lanlab-saves-files)

---

## 1. Starting a lesson

1. Switch on the student computers. LanLab Student starts by itself.
2. Start **LanLab Teacher** and sign in:
   - **User name / Password**: your LanLab account. The first account is `admin` with an empty password.
     Please set a password (see [Settings → Accounts](#accounts)).
   - **Teacher name** and **Course**: students see these on their screen.
3. Click **Sign in**. After a few seconds the class opens, and students appear as they connect.

The student computers must have been paired with this classroom once. To add new computers, click **Add computers**
in the status bar (see the [Installation Guide, section 5](install-guide.en.md#5-connect-students-to-the-classroom-pairing)).

---

## 2. The main window

![Main window](img/teacher-main-window.png)

| Part | What it does |
|---|---|
| **Toolbar** (top, blue) | The teaching tools. A small arrow ▾ means the tool opens a menu. The ⓘ icon at the right opens **About**. The exit icon ends the class. |
| **Student area** (middle) | One icon per student computer. |
| **Right panel** | The function buttons, or the controls of the activity that is running. The audio dock is at the bottom. |
| **Status bar** (bottom) | Number of students: **Total**, **Online**, **Logged in**, **Selected**. Also the license state (for example "Trial: 21 days left"), the **Add computers** button, the room name and the channel. |

A tool that is running is highlighted in the toolbar. Click it again to stop it, or click **Stop** to stop
everything.

---

## 3. The student area

### Student icons

- **Blue screen**: the student is online.
- **Grey screen with a crossed-out monitor**: the computer is off or not connected.
- Small badges on an icon:
  - ✋ orange hand: the student is **asking for help** (you also get a pop-up message);
  - 🎤 microphone: the student is **speaking**;
  - 🔒 lock: the student's screen or keyboard is **locked**;
  - a number: the student's **score** in the last exam or exercise;
  - ⚠ yellow triangle (Ubuntu only): the student uses a Wayland session, so screen viewing, broadcasting and
    locking do not work there. See the Installation Guide, section 8.

### Selecting students

- Click an icon to select one student.
- **Ctrl+click** adds or removes a student. **Shift+click** selects a range.
- Drag a rectangle on an empty area to select several students (a "rubber band").
- Right-click an empty area → **Select all** selects all online students.

### Arranging the room

- **Drag icons** so they match where the computers stand in the room. LanLab remembers the layout.
- **Double-click** an icon to give the student a nickname (you can turn this off in Settings → General).
- Right-click an empty area for **Arrange by name**, **Arrange by status**, **Align icons**, and
  **Lock icon positions** (stops icons from being moved by accident).

### Views

At the top left of the right panel, the **Student view ▾** menu switches between:

- **Icons**: the room layout.
- **List**: a table with name, computer, user, IP address, status, group, score and operating system.
- **Screen thumbnails**: small live pictures of every student screen.

### The student context menu

Right-click a **student icon** for:

| Item | What it does |
|---|---|
| View submitted files | Opens the list of files students handed in |
| Student demo (show their screen) | Shows this student's screen (and voice, if you want) to the whole class |
| Intercom (talk with student) | A private voice conversation between you and this student |
| Remote control | Take over this student's mouse and keyboard |
| Send message | Opens a text chat with the selected students |
| Transfer files | Sends files to students (see [Transfer Files](#transfer-files)) |
| Lock screen / Unlock screen | Covers the student screen with a message and locks keyboard and mouse |
| Lock keyboard and mouse / Unlock keyboard and mouse | Locks input but leaves the screen visible |
| Student details | Computer name, user, IP address, operating system, version |

Right-click an **empty area** for:

| Item | What it does |
|---|---|
| Select all | Selects all online students |
| Clear offline students | Removes icons of computers that are switched off |
| Clear raised hands | Removes all ✋ badges |
| Synchronize system time | Sets the clock of all students to the teacher computer's time |
| Arrange by name / by status, Align icons | Tidies up the icons |
| Lock / Unlock icon positions | Stops or allows moving icons |
| Save class model… / Load class model… | Saves or loads the seating plan and student names as a file, for example one per class group |
| Reset class model | Clears student numbers, logins and scores shown in the student area |

---

## 4. Who a command goes to

Most tools follow one simple rule:

- If you **selected** students, the command goes to the **selected** students.
- If **nothing is selected**, it goes to **all online** students.

Buttons usually say which one, for example **Start for selected** or **Send to all (14)**. Some tools need a
selection, for example Voice Demo or Remote Control. If you forget, LanLab reminds you.

---

## 5. Toolbar tools

You can hide tools you do not use: **Management ▾ → Customize toolbar…** (in the right panel). Accounts that are
not administrators see only the tools an administrator allowed for them.

### Voice Demo

Select the student(s) who should speak, then click **Voice Demo**. The whole class and you hear these students.
Click again to stop.

### Broadcast

Your microphone goes to all students. Use it to talk to the whole class through their headsets. Click again to
stop. The same button is in the audio dock.

### Oral training ▾

Practice with an audio or video clip. See [section 8](#8-oral-training-and-the-oral-exam).

- **Store voice**: copies a clip into the students' practice library for later.
- **Repeat practice**: students work with the clip on their own (A-B repeat, bookmarks, waveform, recording themselves).
- **Sound practice**: students listen sentence by sentence and record themselves imitating the speaker.
- **Voice compare**: students record themselves and compare their waveform with the original.

### Group chat

Splits the class into voice groups that talk among themselves. See [section 9](#group-chat-howto).

### Group teaching ▾

- **Topic discussion**: written discussion in groups on topics you set.
- **Group management**: creates fixed groups that you can reuse.
- **Group teaching**: groups with a student leader who can show their screen and talk to the group.

See [section 9](#9-group-work).

### Multi Broadcast

![Multi Broadcast](../screenshots/03-multi-broadcast.png)

Up to four groups each hear (or see) **their own** audio or video file at the same time. Good for listening tasks
at different levels.

1. For each group: click **Browse** and choose a file. Select students in the student area and click **Specify students**.
2. **Preview** plays the file to you only.
3. Click **Start broadcasting**. While it runs, **Teacher join** lets you listen to a group's file.
4. **Stop broadcasting** ends it.

A student belongs to one group at a time. The group number appears on the student icon.

### Simultaneous translation

Practice for interpreters.

1. Choose a media file with the folder button, or tick **Use the teacher's speech as the soundtrack**.
2. Select the student who will interpret.
3. Click **Interpretation begins**. Only you and the interpreter hear the original. Everyone else hears the
   interpreter. Students can switch the original on quietly in the background.
4. **Teacher comments** pauses the clip so that the whole class hears you. **End comments** continues.
5. **Stop interpreting** ends the exercise.

### Role playing

1. Open a video or audio file (folder button).
2. Select the students who will act and click **Select students**.
3. Optional: **Release information** sends the list of roles (R1, R2…) to the students as a notice, so you can
   type who plays whom.
4. Click **Play to students**. The clip plays on all student screens.
5. Click **Start role play**. The clip's sound is muted for everyone and the actors' voices are heard instead.
   The actors see "Your turn — speak your role".
6. **Stop role play** / **Stop** end it.

### Video (network cinema)

Plays a video on every student's screen, in sync with your player.

1. Click the folder button and choose a file. Supported formats: MP4 (H.264), WebM, MP3, WAV, OGG.
2. Choose full screen or window, then start. Students' keyboards and mice are locked while it plays.
3. **Play, pause and seek in your player**. The students follow.
4. Close the window or click **Stop** to end.

### Camera broadcast

Shows your webcam to all students. Your voice is broadcast as well, unless you turn this off in
Settings → General ("Camera broadcast: also broadcast my voice"). Click again to stop.

### Screen Broadcast

Shows your screen to all students (or the selected ones). Click again to stop.
Picture quality, frame rate, which monitor, window or full screen, and whether students' keyboards are locked are
set in [Settings → Screen broadcast](#screen-broadcast-tab).

### Exam

Opens the exam panel on the right. See [section 7](#7-exams).

### Oral Exam

Students record spoken answers, and you collect the recordings. See [section 8](#oral-exam-howto).

### Class exercise

Quick questions during the lesson. In the right panel choose the kind of exercise:

- **Choice**: multiple-choice questions. Type them, or click **Import .txt** for a text file with questions
  numbered "1." and options "A.", "B."… Mark the correct answer.
- **Writing**: students type a short answer.
- **Oral answer**: students record a spoken answer.
- **Buzzer**: the first student to press **BUZZ!** answers. In Settings → General you can allow only the first buzz.

Type the question (or ask it aloud), click **Start exercise**, and use **Previous / Next** to move through
questions. **End and show results** collects the answers, shows who was right, and puts the score on the icons.

### Self-learning

Gives students a set of files (audio, video, documents) to open at their own pace.

1. **Add materials** and choose files.
2. Click **Start for selected / all**. Students see a library. They can save copies to their study folder.
3. **End self-learning** closes the library on the students' screens.

### Messages ▾

- **Send message**: a text chat with one student or several. Unread messages from students are marked.
- **Send notice**: a message that pops up on the students' screens.
- **View submitted files**: files students handed in (with **Submit file** on their side). **Open folder** shows
  them on disk.

### Internet access control

![Internet access control](../screenshots/05-internet-control.png)

Two lists that apply to **all** students, including students who join later:

- **URL filter**: web sites.
- **Process filter**: programs (for example `game.exe`).

For each list choose a mode:

| Mode | Effect |
|---|---|
| Allow all | No restriction |
| Forbid all | Blocks all web sites / all listed programs |
| Black list mode | Blocks only the entries in the list |
| White list mode | Allows only the entries in the list |

Use **New**, **Modify**, **Delete** and **Empty** to edit the list. **Import** and **Export** read and write a
text file with one entry per line. A web site entry such as `youtube.com` also covers its subdomains.
**Apply all** applies the rules and keeps the window open. **OK** applies and closes.

### Device Control

- **USB storage**: Allow, Read only, or Forbid. You can also **forbid running programs from removable drives**.
- **CD-ROM**: Allow or Forbid.

A drive that is already plugged in may need to be plugged in again. On Ubuntu only Allow and Forbid work for USB.

### Web Demo

Type a web address and click **Open**. The page opens in the default browser on the students' computers.

### Tools ▾

![Tools menu](../screenshots/07-tools-menu.png)

| Item | What it does |
|---|---|
| Screen recording / Stop screen recording | Records your screen to a video file |
| Student login | Asks the selected students to sign in with their name and student ID. The names then appear on their icons. |
| Student logout | Signs the selected students out of the class ("Your teacher has signed you out of the class") |
| Lock keyboard and mouse / Unlock keyboard and mouse | Blocks or frees student input |
| Lock screen / Unlock screen | Covers student screens with your message (set it in Settings → Students) |
| Remote setting | Sets on students: speaker volume, LanLab microphone volume, power options (turn off display / sleep after N minutes), screen resolution. Tick only the settings you want to change. |
| Remote logon | Shows a LanLab sign-in prompt on the students. This does **not** sign in to Windows or Ubuntu. |
| Remote uninstall | Removes LanLab Student from the selected computers. To bring them back you must reinstall. |
| Network test | Checks that every student receives the audio and video streams (see the Installation Guide, section 11) |
| Update students | Installs a newer LanLab Student on older computers over the network (see the Installation Guide, section 9) |

### Stop

Stops everything that is running: voice, broadcasts, demos, locks and activities. Use it whenever you are not sure
what is still active.

---

## 6. The right panel

### Header

| Button | What it does |
|---|---|
| ← | Back to the function buttons (shown while an activity panel is open) |
| **Student view ▾** | Icons / List / Screen thumbnails |
| **Management ▾** | **Add computers…** (pair new students), **Synchronize students' system time**, **Customize toolbar…**, **Reset student admin password…** (sets the password students need to exit or change LanLab settings) |
| **Settings** (sliders icon) | Opens [Settings](#11-settings) |

### Function buttons

| Button | What it does |
|---|---|
| **Screen Monitoring** | A wall of live student screens. See [section 10](#10-watching-and-controlling-student-screens). |
| **Remote Control** | Select **one** student first. You control that computer with your mouse and keyboard. |
| **Remote Command** | Starts a program on the students' computers. Save frequently used commands (name, path, arguments). The path must exist on the student computers. It can be turned off on a student PC (student Settings → "Allow the teacher to run programs on this computer"). |
| **ePointer** | A transparent drawing layer over your screen: pen, highlighter, rectangle, ellipse, line width, undo (Ctrl+Z), clear, **freeze screen** (draw on a screenshot), **whiteboard**, save picture. Esc closes it. Combine it with Screen Broadcast to annotate for the class. |
| **Roll Call** | Students sign in with name and student ID within a time limit (default 60 seconds). The table shows who is present. **Export** saves a CSV file. |
| <a id="transfer-files"></a>**Transfer Files** | Sends files or whole folders to students. Choose a folder on the students' computers (empty = `Downloads\LanLab`). You can have the files opened automatically. |
| **Start & Shutdown** | **Power on (Wake-on-LAN)** for switched-off computers (Wake-on-LAN must be enabled in the computers' BIOS), **Shut down**, **Restart**, **Log off**. There is an optional countdown (0–100 s) and a **Force** option (closes programs without asking). |
| **Show Panel / Hide Panel** | Shows or hides the student's LanLab window on their screen |

![ePointer](img/epointer.png)

### The audio dock (bottom of the right panel)

| Control | What it does |
|---|---|
| **Broadcast** | Your voice to the whole class (same as the toolbar button) |
| **Record / Stop** | Records your microphone to a file. You can then use the recording in Oral training ("Last recording"). |
| **Play** | Plays the last recording |
| **Devices** | Chooses the microphone |
| Speaker and microphone sliders | Your own volume levels |
| Level meter | Shows that your microphone is picking up sound |

---

## 7. Exams

![Exam panel](../screenshots/04-exam-panel.png)

Click **Exam** in the toolbar. The right panel shows the exam functions.

### 1. Create the exam paper: Edit exam paper

![Exam editor](../screenshots/09-exam-editor.png)

**Edit exam paper** opens the Exam Editor in its own window.

- Question types: **Choice** (one or several correct options), **Fill in** (one line per blank; accept several
  answers with `|`, for example `colour|color`; case and extra spaces are ignored), **Essay**, **Oral**,
  **Subjective question**, **Choose the wrong one**, **Picture multiple choice**, **Connection line** (match the
  left column to the right column).
- Each question has **points**. You can attach files to a question (audio, pictures).
- **Question groups** share a text shown above every question in the group, for example a reading passage.
- **Random question order** shuffles the questions for each student.
- **Import exam** reads a text or Word file. Format: `1. Question`, `A. option`, `Answer: B`.
- **Save** / **Save As** saves the paper. **Preview / Print** prints it. **Export text** saves it as text.

### 2. Start the exam

Click **Exam** in the panel to open **Set exam information**:

- **Paper A, B, …**: load one or more papers. **Specify students (selected)** gives a paper to the selected
  students. The other students get the paper marked "Everyone not given another paper".
- **Media file**: a listening file that plays on every student computer during the exam. **Start playing**
  sets after how many minutes it starts.
- **Exam duration**: **No time limit** (you stop the exam) or **Time limit** in minutes. When time is up, the
  exam ends and is collected automatically.
- **Allow handing in after** N minutes from the start.

Click **Exam begins**. Students see the paper full screen.

![Student exam screen](../screenshots/11-student-exam.png)

While the exam runs, the panel shows **Submitted** (for example 12 / 14) and **Time left**.

- **Suspend** pauses the exam and saves it with a reason. Later, **Exam → Continue pending exam** resumes it,
  even after restarting LanLab.
- **Stop exam** ends the exam and collects all papers.

### 3. Results

| Button | What it does |
|---|---|
| **Answer analysis** | Each student's answers and score, with name, student ID and IP address. You can also load saved answers here. |
| **Score analysis** | How many students scored < 60 %, 60–69, 70–79, 80–89, 90–100 % |
| **Question analysis** | For each question: how many students answered correctly and how many chose each option |
| **Display answer** | Shows students the correct answers next to their own (after the exam) |
| **Save exam** | Saves the results as a web page (HTML) that you can open, print or archive |
| **Print exam paper** | Prints the loaded paper |
| **Re-collect exam paper** | Asks students to send their answers again, for example if a computer had a problem |

Objective questions (choice, fill in, wrong one, picture, connection line) are graded automatically. Essay, oral
and subjective questions need your marking.

---

## 8. Oral training and the oral exam

### Oral training (toolbar → Oral training ▾)

All four modes use the same window:

1. Click **Browse** to choose an audio or video file, or **Last recording** to use what you just recorded with
   the audio dock.
2. Click **Start for selected / all** (or **Store** for Store voice).
3. While students practise, select a student and click **Listen to selected student** to hear them quietly.
   They do not hear you.
4. **End practice** closes the practice screen on the students.

What students see:

- **Repeat practice**: a player with a waveform, **A-B repeat**, bookmarks, **Record my voice** and
  **Play my recording**.
- **Sound practice**: the same, sentence by sentence.
- **Voice compare**: the original (blue) and their recording (orange) as waveforms, and **Play both**.
- **Store voice**: nothing pops up. The clip is added to their study folder.

### <a id="oral-exam-howto"></a>Oral exam

![Oral exam](../screenshots/06-oral-exam.png)

1. Toolbar → **Oral Exam**.
2. Choose the **question source**: a **Media file** (folder button), or **Teacher's voice (broadcast)** to ask
   live.
3. Set the **Duration** in minutes (0 = until you end it) and the folder to **save answers to**.
4. Optional: write a **Tip text** for the students and a **Test record sentence**, then click **Test record**
   so students can check their microphones.
5. Click **Exam begins**. Students record their answers.
6. Click **End and collect**. Each answer is saved as an audio file. The list on the left shows
   "✓ received". Click a name to play the answer. **Open results folder** opens the folder.

---

## 9. Group work

### Group management (Group teaching ▾ → Group management)

Create fixed groups to reuse in Group chat and Group teaching.

- **New**, **Rename**, delete (bin icon).
- Select students in the student area, then **Add selected students**. A student can be in only one group.
- **Auto-create from seat order** makes groups of N students in seat order.

### <a id="group-chat-howto"></a>Group chat

1. Toolbar → **Group chat**. Choose **How to group**:
   - **By row** or **By column** (from the seat layout in the student area);
   - **Use fixed groups** (from Group management);
   - **Random**, with **Students per group**.
2. Click **Make groups**, then **Start all groups**. Each group can talk only among itself.
3. Use the arrows to go to a group, then:
   - **Monitor current group**: listen without them hearing you;
   - **Join current group**: listen and talk;
   - **Cycle through groups**: listen to each group in turn (the time per group is set in Settings → General).
4. **End all groups** stops the group chat.

### Topic discussion

A written discussion. Each group discusses its own topic.

1. Group teaching ▾ → **Topic discussion**.
2. Add topics (+), type a title for each, select students and click **Assign students**.
3. Optional: **Load material** to share a file with a topic.
4. **Start discussion**. Students write in their topic window. You can read every topic and write into it.
5. **End discussion**.

In Settings → General you can let groups also talk by voice, and limit the length of messages.

### Group teaching

Groups with a student **leader** who helps teach the group.

1. Make groups first in **Group management**.
2. Group teaching ▾ → **Group teaching**. Choose a leader for each group.
3. Tick the **leader permissions**: **Broadcast screen to the group**, **Speak to the group**,
   **Message the group**, **Send files to the group** (or **Allow all**).
4. **Start all groups**. The leaders get a toolbar for these actions.
5. **Leaders' desktops** rotate on your screen so you can follow every group (interval in Settings → General).
6. **End all groups**.

---

## 10. Watching and controlling student screens

![Screen monitoring](../screenshots/08-screen-monitoring.png)

### Screen Monitoring

1. Right panel → **Screen Monitoring**. The student area shows a wall of live screens of the selected students,
   or of all online students.
2. **Screens per page**: 1, 4, 9 or 16.
3. **Rotate pages automatically** every N seconds (3–120) to go round a big class.
4. **Double-click** a screen, or select it and click **Remote control**, to take control.
5. **Close** returns to the normal view.

For a quick overview without leaving the room layout, use **Student view ▾ → Screen thumbnails**.

### Remote control

Select one student and click **Remote Control** (right panel or context menu). The student's screen opens in a
window, and your mouse and keyboard act on their computer. Close the window to stop.

### Student demo

Right-click a student → **Student demo (show their screen)** → **Show to class**. Everyone sees this student's
screen, and hears their voice if that option is on. **Stop demo** ends it.

### Intercom

Right-click a student → **Intercom (talk with student)**. You and the student talk privately. If you turned on
"Intercom: other students can listen in" in Settings → General, the others can hear the conversation.
Click **Stop** to end it.

---

## 11. Settings

Open **Settings** with the sliders icon at the top of the right panel. Changes are saved at once.

### General

- **Name shown on student icons**: nickname / login name, computer name, or Windows user name.
- **Double-click a student icon to rename it**.
- **Notify me when a student submits a file**.
- **Intercom: other students can listen in**.
- **Clear raised hands after** N seconds (0 = never).
- **Group chat: cycle every** N seconds. **Group teaching: rotate leaders' desktops every** N seconds.
- **Topic discussion**: groups can also talk by voice, and the maximum characters per message.
- **Buzzer: only the first student can buzz**.
- **Camera broadcast: also broadcast my voice**.
- **Language**: LanLab follows the language of Windows/Ubuntu (English or Russian). You can choose the language
  in Settings.

### <a id="screen-broadcast-tab"></a>Screen broadcast

- **Frames per second** (1–20), **Maximum width** in pixels, **Image quality** (10–95), **Monitor** (0 = primary).
- **Show in a window on students** (students can move it) instead of full screen.
- **Lock students' keyboard and mouse while broadcasting**.
- **Also broadcast my voice**.

On a slow (100 Mbit/s) network with many students, lower the frame rate and width.

### Students

- **Lock screen message** (default "Eyes on the teacher, please.").
- **Lock screen also locks the keyboard / the mouse**.
- **Lock students' screens when they lose the connection to the teacher**.
- **Hide the student tray icon**. Students then cannot open the tray menu.

### Classroom

- **Teacher name**, **Course**.
- **Room name**: students pick it when they join.
- **Folder for submitted files** (default `Documents\LanLab\Submitted`).

### <a id="accounts"></a>Accounts

A list of teacher accounts for this computer: **User**, **Description**, **Administrator**, **Disabled**,
**Password**. For accounts that are not administrators, tick which tools they may use. Click **Save accounts**.

### Updates

**Update address**, **Check now**, **Download student updates**. See the Installation Guide, section 9.

---

## 12. About, license and diagnostics

Click the **ⓘ** icon at the top right of the toolbar.

- Your IP address and channel.
- **License**: mode (Trial, Licensed, Trial ended, License expired, …), customer, student limit, expiry date and
  **Machine code** (**Copy** button). **Load license file…** loads the `.lic` file from your supplier.
  See the Installation Guide, section 10.
- **Export diagnostics…** saves a zip for support. It contains no passwords, no keys and no student names.

---

## 13. Ending a lesson

1. Click **Stop** to end anything still running.
2. Optional: **Start & Shutdown → Shut down** for all students.
3. Click the exit icon at the top right and confirm **End the class and close the teacher console?**

---

## 14. Where LanLab saves files

| What | Folder on the teacher computer |
|---|---|
| Files submitted by students | `Documents\LanLab\Submitted` (can be changed in Settings → Classroom) |
| Audio dock recordings (WAV) | `Documents\LanLab\Recordings` |
| Screen recordings (WebM video) | `Documents\LanLab\ScreenRecordings` |
| Suspended exams | `Documents\LanLab\Exams` |
| Exam results | Where you save them with **Save exam** |
| Oral exam answers | The folder set in the Oral exam window (default `Documents\LanLab\Oral`) |
| Student updates | `Documents\LanLab\Updates` |

On the student computers, files you send arrive in `Downloads\LanLab` (unless you choose another folder),
and self-learning copies go to the student's study folder.
