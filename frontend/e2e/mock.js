// Mocked Tauri backend, injected before any page script (Page.addScriptToEvaluateOnNewDocument).
// run.mjs prepends `window.__E2E = {...}` with the scenario (svc: "down" | "unpaired" | "paired").
(() => {
  const E = window.__E2E || {};
  // OS/WebView language (i18n default, stage4 §1): English unless the scenario says otherwise, whatever the host OS is
  const navLang = E.lang || "en-US";
  Object.defineProperty(Navigator.prototype, "language", { configurable: true, get: () => navLang });
  Object.defineProperty(Navigator.prototype, "languages", { configurable: true, get: () => [navLang] });
  const calls = (window.__calls = []);
  const cbs = new Map(); // callback id -> fn
  const listeners = {}; // event -> [{eventId, handler}]
  let nextId = 1;

  const cfg = {
    room: "Lab 3", channel: 7, teacher: "Ms. Carter", course: "English B1",
    accounts: [{ name: "admin", desc: "Administrator", perms: "*", disabled: false }],
    settings: {}, layout: {}, groups: [], commands: [{ name: "Notepad", path: "notepad.exe", args: "" }], urls: ["https://example.com"],
  };
  Object.assign(cfg, E.cfg || {}); // scenario overrides (e.g. saved groups)
  const svcBase = { paired: true, room: "Lab 3", teacherName: "Ms. Carter", connected: true, teacher: null, name: "PC-01", host: "PC-01", allowCommands: true, version: "0.2.0" };
  const teacher = { name: "Ms. Carter", course: "English B1", ip: "127.0.0.1", http: 47813, ch: 7 };

  const handlers = {
    // teacher
    cfg_get: () => structuredClone(cfg),
    cfg_set: ({ patch }) => void Object.assign(cfg, patch),
    login: () => ({ perms: "*", ip: "192.168.1.10", channel: 7, defaultRoom: "Room on LAB-T" }),
    pairing_open: () => ({ pin: "482913", room: "Lab 3" }),
    default_dir: ({ kind }) => `C:/Users/t/Documents/LanLab/${kind}`,
    audio_devices: () => ["Microphone (USB Audio)", "Headset Microphone"],
    audio_level: () => 0.2,
    rec_start: ({ path, name }) => E.noMic ? Promise.reject("no microphone") : path ||`C:/Users/t/Documents/LanLab/Recordings/${name || "lesson.wav"}`,
    share: ({ path }) => `/f/tok123/${String(path).split(/[\\/]/).pop()}`,
    send_files: () => "tid1",
    read_text: ({ path }) => Promise.reject(`file not found: ${path}`),
    license_get: () => ({ mode: "Trial", maxStudents: 4294967295, daysLeft: 21, customer: null, expires: null, machine: "1A2B-3C4D-5E6F-7A8B" }),
    // student
    svc_state: () => (E.svc === "down" ? Promise.reject("LanLab service is not running") : { ...svcBase, paired: E.svc !== "unpaired", connected: E.svc === "paired" }),
    svc_rooms: () => [
      { ip: "192.168.1.10", port: 47812, room: "Lab 3", teacher: "Ms. Carter", course: "English B1", kid: "0123456789abcdef", pairing: true },
      { ip: "192.168.1.11", port: 47812, room: "Lab 4", teacher: "Mr. Lee", course: "French A2", kid: "fedcba9876543210", pairing: false },
    ],
    teacher: () => (E.svc === "paired" ? teacher : null),
    rec_level: () => 0.2,
    list_study: () => [{ name: "lesson1.mp3", path: "C:/Users/s/Downloads/Study/lesson1.mp3" }, { name: "notes.pdf", path: "C:/Users/s/Downloads/Study/notes.pdf" }],
    check_admin: () => true,
    download: ({ name }) => `C:/Users/s/Downloads/Study/${name}`,
    // tauri plugins
    "plugin:event|listen": ({ event, handler }) => {
      const eventId = nextId++;
      (listeners[event] ||= []).push({ eventId, handler });
      return eventId;
    },
    "plugin:event|unlisten": ({ event, eventId }) => unregister(event, eventId),
    "plugin:event|emit": ({ event, payload }) => void window.__emit(event, payload),
  };

  function unregister(event, eventId) {
    listeners[event] = (listeners[event] || []).filter((l) => l.eventId !== eventId);
  }

  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(fn, once) {
      const id = nextId++;
      cbs.set(id, (x) => (once && cbs.delete(id), fn && fn(x)));
      return id;
    },
    unregisterCallback: (id) => cbs.delete(id),
    convertFileSrc: (p, protocol = "asset") => `http://${protocol}.localhost/${encodeURIComponent(p)}`,
    async invoke(cmd, args, options) {
      calls.push({ cmd, args: args instanceof Uint8Array ? `<${args.length} bytes>` : args, t: Date.now() });
      const h = handlers[cmd];
      return h ? h(args || {}, options) : null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: unregister };

  /** Deliver a backend event to the page's listeners (async, so handler errors surface as uncaught exceptions). */
  window.__emit = (event, payload) => {
    for (const { eventId, handler } of listeners[event] || []) setTimeout(() => cbs.get(handler)?.({ event, id: eventId, payload }));
  };
  window.__listening = (event) => (listeners[event] || []).length;
})();
