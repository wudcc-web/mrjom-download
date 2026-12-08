// MR.JOM Download — local engine (runs inside the Electron main process)
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const dns = require("node:dns");
const crypto = require("node:crypto");
const readline = require("node:readline");
const { spawn, execFile } = require("node:child_process");

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const EXE = IS_WIN ? ".exe" : "";

/**
 * @param {object} o
 * @param {string} o.dataDir   writable app data folder
 * @param {string} o.resBin    folder with bundled yt-dlp / ffmpeg / ffprobe
 * @param {string} o.uiDir     folder with index.html / icon.png
 * @param {string} o.version   app version
 * @param {string} o.defaultOut default download folder
 * @param {object} o.hooks     { chooseFolder, reveal, openFolder, setLoginItem, getLoginItem }
 */
async function startServer(o) {
  const VERSION = o.version;
  const SUP = o.dataDir;
  const BIN = path.join(SUP, "bin"); // yt-dlp lives here so it can self-update
  await fsp.mkdir(BIN, { recursive: true });
  const YTDLP = path.join(BIN, "yt-dlp" + EXE);
  const FFMPEG = path.join(o.resBin, "ffmpeg" + EXE);
  const FFPROBE = path.join(o.resBin, "ffprobe" + EXE);

  // first run: copy bundled yt-dlp to the writable folder
  const bundledYt = path.join(o.resBin, "yt-dlp" + EXE);
  if (!fs.existsSync(YTDLP) && fs.existsSync(bundledYt)) {
    await fsp.copyFile(bundledYt, YTDLP);
    if (!IS_WIN) await fsp.chmod(YTDLP, 0o755);
  }

  const ENV = { ...process.env, PYTHONIOENCODING: "utf-8", ELECTRON_RUN_AS_NODE: "1" };
  ENV.PATH = [o.resBin, BIN, process.env.PATH || ""].join(path.delimiter);
  const JS_RUNTIME = `node:${process.execPath}`; // Electron acts as Node for yt-dlp's YouTube challenge solver

  const SETTINGS_FILE = path.join(SUP, "settings.json");
  const HISTORY_FILE = path.join(SUP, "history.json");
  const DEFAULTS = { outDir: o.defaultOut, mode: "best", browser: "none", parallel: 2, organize: true };

  const readJson = async (p, fb) => {
    try { return JSON.parse(await fsp.readFile(p, "utf8")); } catch { return fb; }
  };
  const exists = (p) => fsp.stat(p).then(() => true, () => false);

  let settings = { ...DEFAULTS, ...(await readJson(SETTINGS_FILE, {})) };
  const jobs = (await readJson(HISTORY_FILE, [])).map((j) =>
    ["queued", "running", "processing"].includes(j.status)
      ? { ...j, status: "error", error: "โปรแกรมถูกปิดระหว่างดาวน์โหลด — กดลองใหม่ได้", stage: "" }
      : j);
  const procs = new Map();
  let versions = {};

  let saveTimer;
  const saveHistory = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => fsp.writeFile(HISTORY_FILE, JSON.stringify(jobs.slice(0, 500))).catch(() => {}), 800);
  };

  // ---------- helpers ----------
  function run(cmd, args, timeoutMs = 120000) {
    return new Promise((resolve) => {
      execFile(cmd, args, { env: ENV, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
        (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: stdout || "", stderr: stderr || "" }));
    });
  }
  function spawnLines(cmd, args, onLine) {
    const child = spawn(cmd, args, { env: ENV, windowsHide: true });
    const done = new Promise((resolve) => {
      let open = 2;
      const end = () => { if (--open === 0) resolve(); };
      for (const s of [child.stdout, child.stderr]) {
        s.setEncoding("utf8");
        let buf = "";
        s.on("data", (d) => {
          buf += d;
          const parts = buf.split(/\r\n|\n|\r/);
          buf = parts.pop() || "";
          for (const p of parts) if (p.trim()) onLine(p, s === child.stderr);
        });
        s.on("end", () => { if (buf.trim()) onLine(buf, s === child.stderr); end(); });
      }
    });
    const status = new Promise((resolve) => {
      child.on("error", () => resolve(-1));
      child.on("close", (code) => resolve(code ?? -1));
    });
    return { child, status: Promise.all([done, status]).then(([, c]) => c) };
  }
  const num = (s) => { const n = parseFloat(s ?? ""); return Number.isFinite(n) ? n : null; };
  const resLabel = (h, fps) => {
    if (!h) return "";
    const r = h >= 4320 ? "8K" : h >= 2160 ? "4K" : h >= 1440 ? "1440p" : `${h}p`;
    return fps && fps > 30 ? `${r} ${Math.round(fps)}fps` : r;
  };
  const baseArgs = (browser) => {
    const a = ["--ffmpeg-location", o.resBin, "--js-runtimes", JS_RUNTIME, "--color", "never"];
    if (browser && browser !== "none") a.push("--cookies-from-browser", browser);
    return a;
  };
  const cleanErr = (s) => String(s).replace(/^ERROR:\s*/, "").replace(/\[[^\]]+\]\s*[\w-]+:\s*/, "").trim();

  // ---------- info ----------
  async function getInfo(url, browser) {
    const r = await run(YTDLP, [...baseArgs(browser), "-J", "--flat-playlist", "--no-warnings", url], 90000);
    if (r.code !== 0) {
      const err = r.stderr.split("\n").filter((l) => l.startsWith("ERROR")).pop() ?? r.stderr.trim().split("\n").pop();
      throw new Error(cleanErr(err || "อ่านข้อมูลลิงก์ไม่สำเร็จ"));
    }
    const j = JSON.parse(r.stdout);
    const isList = j._type === "playlist";
    let h = null, fps = null;
    for (const f of j.formats ?? []) {
      if (f.vcodec && f.vcodec !== "none" && (f.height ?? 0) >= (h ?? 0)) {
        h = f.height ?? h;
        fps = Math.max(fps ?? 0, f.fps ?? 0) || fps;
      }
    }
    h = h ?? j.height ?? null;
    const thumbs = (j.thumbnails ?? []).filter((t) => t.url);
    return {
      url,
      title: j.title ?? j.id ?? url,
      thumbnail: j.thumbnail ?? thumbs.at(-1)?.url ?? (isList ? j.entries?.[0]?.thumbnails?.at(-1)?.url : "") ?? "",
      uploader: j.uploader ?? j.channel ?? j.uploader_id ?? "",
      platform: j.extractor_key ?? j.ie_key ?? "",
      duration: j.duration ?? null,
      resolution: isList ? "" : resLabel(h, fps),
      playlist: isList,
      count: isList ? (j.entries?.length ?? j.playlist_count ?? 0) : 1,
    };
  }

  // ---------- jobs ----------
  function guessPlatform(u) {
    try {
      const h = new URL(u).hostname.replace(/^www\.|^m\./, "");
      if (/youtu/.test(h)) return "Youtube";
      if (/facebook|fb\.watch/.test(h)) return "Facebook";
      if (/tiktok/.test(h)) return "TikTok";
      if (/instagram/.test(h)) return "Instagram";
      if (/twitter|x\.com/.test(h)) return "Twitter";
      return h;
    } catch { return ""; }
  }
  function newJob(p) {
    return {
      id: crypto.randomUUID().slice(0, 8), url: p.url, title: p.title || p.url, thumbnail: p.thumbnail ?? "",
      uploader: p.uploader ?? "", platform: p.platform || guessPlatform(p.url), duration: p.duration ?? null,
      resolution: p.resolution ?? "", playlist: !!p.playlist, mode: p.mode ?? settings.mode, browser: p.browser ?? settings.browser,
      status: "queued", stage: "รอคิว", percent: 0, speed: null, eta: null, item: "", files: [], bytes: 0, error: "",
      createdAt: Date.now(), finishedAt: null,
    };
  }
  const isCanceled = (j) => j.status === "canceled";
  function pump() {
    const running = jobs.filter((j) => j.status === "running" || j.status === "processing").length;
    const free = Math.max(0, settings.parallel - running);
    for (const j of jobs.filter((x) => x.status === "queued").reverse().slice(0, free)) {
      runJob(j).catch((e) => fail(j, String(e?.message ?? e)));
    }
  }
  function fail(j, msg) {
    if (isCanceled(j)) return;
    Object.assign(j, { status: "error", error: msg, stage: "", finishedAt: Date.now() });
    saveHistory();
    pump();
  }

  async function runJob(job) {
    Object.assign(job, { status: "running", stage: "กำลังเชื่อมต่อ", percent: 0, error: "" });
    await fsp.mkdir(settings.outDir, { recursive: true });
    const doneFile = path.join(os.tmpdir(), `mrjom-${job.id}-${Date.now()}.txt`);
    const tpl = job.playlist
      ? "%(playlist_title|Playlist).80B/%(playlist_index)03d - %(title).100B [%(id)s].%(ext)s"
      : "%(title).120B [%(id)s].%(ext)s";
    const args = [
      ...baseArgs(job.browser), "--newline", "--progress", "--progress-template",
      "download:WUP|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s",
      "--no-mtime", "--embed-metadata", "--retries", "10", "--fragment-retries", "10", "--concurrent-fragments", "4",
      "--windows-filenames", "-P", settings.outDir, "-o", settings.organize ? `%(extractor_key)s/${tpl}` : tpl,
      "--print-to-file", "after_move:filepath", doneFile, job.playlist ? "--yes-playlist" : "--no-playlist",
    ];
    if (job.mode === "audio") args.push("-f", "ba/b", "-x", "--audio-format", "wav");
    else if (job.mode === "edit") args.push("-f", "bv*+ba/b", "-S", "res,fps,vcodec:h264,acodec:aac", "--merge-output-format", "mp4/mkv");
    else args.push("-f", "bv*+ba/b", "--merge-output-format", "mp4/mkv");
    args.push(job.url);

    let phase = 0;
    const errors = [];
    const onLine = (l) => {
      if (l.startsWith("WUP|")) {
        const [, st, dl, tot, sp, eta, fi, fc] = l.split("|");
        const d = num(dl), t = num(tot), fIdx = num(fi), fCnt = num(fc);
        let p = t && d ? (d / t) * 100 : fIdx && fCnt ? (fIdx / fCnt) * 100 : null;
        if (st === "finished") p = 100;
        if (p !== null) {
          p = Math.min(100, p);
          job.percent = job.mode === "audio" ? p * 0.95 : phase <= 1 ? p * 0.9 : 90 + p * 0.07;
        }
        job.speed = num(sp);
        job.eta = num(eta);
        return;
      }
      const m = l.match(/Downloading item (\d+) of (\d+)/);
      if (m) { job.item = `${m[1]}/${m[2]}`; phase = 0; return; }
      if (l.includes("[download] Destination:")) {
        phase++;
        job.stage = job.mode === "audio" ? "กำลังดาวน์โหลดเสียง" : phase <= 1 ? "กำลังดาวน์โหลดภาพ" : "กำลังดาวน์โหลดเสียง";
      } else if (l.includes("has already been downloaded")) {
        job.percent = 97; job.stage = "มีไฟล์นี้อยู่แล้ว";
      } else if (l.startsWith("[Merger]")) {
        job.stage = "กำลังรวมภาพและเสียง (ไม่บีบอัดซ้ำ)"; job.percent = Math.max(job.percent, 97);
      } else if (l.startsWith("[ExtractAudio]")) {
        job.stage = "กำลังแปลงเป็น WAV"; job.percent = Math.max(job.percent, 96);
      } else if (l.startsWith("[Metadata]")) job.stage = "ใส่ข้อมูลไฟล์";
      else if (l.startsWith("ERROR")) errors.push(cleanErr(l));
    };

    const { child, status } = spawnLines(YTDLP, args, onLine);
    procs.set(job.id, child);
    const code = await status;
    procs.delete(job.id);
    if (isCanceled(job)) return;

    const txt = await fsp.readFile(doneFile, "utf8").catch(() => "");
    await fsp.rm(doneFile, { force: true }).catch(() => {});
    job.files = [];
    for (const f of [...new Set(txt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))]) if (await exists(f)) job.files.push(f);
    if (!job.files.length) return fail(job, errors.at(-1) ?? (code === 0 ? "ไม่พบไฟล์ที่ดาวน์โหลด" : "ดาวน์โหลดไม่สำเร็จ"));

    if (job.mode === "edit") {
      job.status = "processing";
      for (const f of [...job.files]) {
        const out = await makeEditable(job, f);
        if (isCanceled(job)) return;
        if (out && out !== f) job.files.push(out);
      }
    }
    if (!job.title || job.title === job.url) {
      job.title = path.basename(job.files[0]).replace(/\.[^.]+$/, "").replace(/ \[[^\]]+\]$/, "");
    }
    job.bytes = 0;
    for (const f of job.files) job.bytes += (await fsp.stat(f).catch(() => ({ size: 0 }))).size;
    Object.assign(job, {
      status: "done", percent: 100, speed: null, eta: null, finishedAt: Date.now(),
      stage: errors.length && code !== 0 ? `เสร็จบางส่วน — ${errors.at(-1)}` : "เสร็จแล้ว",
    });
    saveHistory();
    pump();
  }

  async function probe(f) {
    const r = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,codec_name:format=duration", "-of", "json", f]);
    let j = {};
    try { j = JSON.parse(r.stdout || "{}"); } catch { /* ignore */ }
    const st = j.streams ?? [];
    return {
      v: st.find((s) => s.codec_type === "video")?.codec_name ?? "",
      a: st.find((s) => s.codec_type === "audio")?.codec_name ?? "",
      dur: parseFloat(j.format?.duration ?? "0") || 0,
    };
  }
  async function ffmpegJob(job, args, dur) {
    const { child, status } = spawnLines(FFMPEG, ["-hide_banner", "-nostats", "-loglevel", "error", "-progress", "pipe:1", "-y", ...args], (l) => {
      const m = l.match(/^out_time_us=(\d+)/);
      if (m && dur > 0) job.percent = Math.min(99, (Number(m[1]) / 1e6 / dur) * 100);
    });
    procs.set(job.id, child);
    const code = await status;
    procs.delete(job.id);
    return code === 0;
  }
  async function makeEditable(job, f) {
    const { v, a, dur } = await probe(f);
    if (!v) return null;
    const out = `${f.replace(/\.[^.\\/]+$/, "")} [EDIT].mov`;
    const audio = a ? ["-c:a", "pcm_s16le"] : [];
    const maps = ["-map", "0:v:0", "-map", "0:a:0?"];
    if (/^(h264|hevc)$/.test(v)) {
      if (f.endsWith(".mp4") && (!a || a === "aac")) return f;
      job.stage = "จัดไฟล์ให้โปรแกรมตัดต่ออ่านได้ (ภาพเดิม 100%)";
      job.percent = 0;
      return (await ffmpegJob(job, ["-i", f, ...maps, "-c:v", "copy", ...audio, out], dur)) ? out : null;
    }
    job.stage = `ต้นทางเป็น ${v.toUpperCase()} → แปลงเป็น ProRes 422 HQ (ความละเอียดเท่าเดิม)`;
    job.percent = 0;
    let ok = IS_MAC && await ffmpegJob(job, ["-i", f, ...maps, "-c:v", "prores_videotoolbox", "-profile:v", "hq", ...audio, out], dur);
    if (!ok && !isCanceled(job)) {
      ok = await ffmpegJob(job, ["-i", f, ...maps, "-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0", "-pix_fmt", "yuv422p10le", ...audio, out], dur);
    }
    return ok ? out : null;
  }

  // ---------- versions / update ----------
  async function loadVersions() {
    const v = async (cmd, args, re) => {
      const r = await run(cmd, args, 20000);
      if (r.code !== 0) return "ไม่พบ";
      return (r.stdout.match(re)?.[1] ?? r.stdout.split("\n")[0]).trim();
    };
    versions = {
      app: VERSION,
      ytdlp: await v(YTDLP, ["--version"], /(\S+)/),
      ffmpeg: await v(FFMPEG, ["-version"], /ffmpeg version (\S+)/),
      runtime: `Electron ${process.versions.electron ?? "-"} · Node ${process.versions.node}`,
    };
  }
  async function autoUpdate() {
    const stamp = path.join(SUP, ".last-update");
    const st = await fsp.stat(stamp).catch(() => null);
    if (st && Date.now() - st.mtimeMs < 20 * 3600e3) return;
    await run(YTDLP, ["-U"], 120000);
    await fsp.writeFile(stamp, new Date().toISOString()).catch(() => {});
    await loadVersions();
  }
  let appUpdate = null;
  async function checkAppUpdate() {
    try {
      const r = await fetch("https://api.github.com/repos/wudcc-web/mrjom-download/releases/latest",
        { headers: { accept: "application/vnd.github+json", "user-agent": "mrjom-download" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return;
      const j = await r.json();
      const latest = (String(j.tag_name || "").match(/\d+(\.\d+){0,2}/)?.[0] ?? "");
      const cmp = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
      appUpdate = latest && cmp(latest, VERSION) > 0 ? { version: latest, url: j.html_url } : null;
    } catch { /* offline */ }
  }

  // ---------- network ----------
  const netHist = [];
  const BW_FILE = path.join(SUP, "bandwidth.json");
  const netMin = (await readJson(BW_FILE, [])).filter((x) => Date.now() - x.t < 24 * 3600e3);
  let minAcc = { t: 0, rx: 0, tx: 0, n: 0 };
  let netIface = "";
  let lastCounters = null;

  function addMinute(sm) {
    const m = Math.floor(sm.t / 60000) * 60000;
    if (minAcc.t && m !== minAcc.t && minAcc.n) {
      netMin.push({ t: minAcc.t, rx: minAcc.rx / minAcc.n, tx: minAcc.tx / minAcc.n });
      while (netMin.length && Date.now() - netMin[0].t > 24 * 3600e3) netMin.shift();
      fsp.writeFile(BW_FILE, JSON.stringify(netMin)).catch(() => {});
      minAcc = { t: m, rx: 0, tx: 0, n: 0 };
    }
    if (!minAcc.t) minAcc.t = m;
    minAcc.rx += sm.rx; minAcc.tx += sm.tx; minAcc.n++;
  }
  function series(range) {
    const now = Date.now();
    if (range === "24h") {
      const cur = minAcc.n ? [{ t: minAcc.t, rx: minAcc.rx / minAcc.n, tx: minAcc.tx / minAcc.n }] : [];
      return { from: now - 24 * 3600e3, to: now, step: 60000, pts: [...netMin, ...cur] };
    }
    const span = range === "1h" ? 3600e3 : 300e3;
    const raw = netHist.filter((x) => now - x.t <= span);
    if (range !== "1h") return { from: now - span, to: now, step: 1000, pts: raw };
    const B = 5000, out = [];
    let acc = { t: 0, rx: 0, tx: 0, n: 0 };
    for (const x of raw) {
      const b = Math.floor(x.t / B) * B;
      if (acc.n && b !== acc.t) { out.push({ t: acc.t, rx: acc.rx / acc.n, tx: acc.tx / acc.n }); acc = { t: 0, rx: 0, tx: 0, n: 0 }; }
      acc.t = b; acc.rx += x.rx; acc.tx += x.tx; acc.n++;
    }
    if (acc.n) out.push({ t: acc.t, rx: acc.rx / acc.n, tx: acc.tx / acc.n });
    return { from: now - span, to: now, step: B, pts: out };
  }

  function primaryIface() {
    const all = os.networkInterfaces();
    const cands = Object.entries(all).filter(([n, a]) => a.some((x) => x.family === "IPv4" && !x.internal) && !/^(utun|awdl|llw|bridge|vmnet|vboxnet|docker|veth|lo)/i.test(n));
    return cands[0]?.[0] ?? "";
  }
  async function defaultIface() {
    if (IS_MAC) {
      const r = await run("route", ["-n", "get", "default"], 5000);
      return r.stdout.match(/interface:\s*(\S+)/)?.[1] ?? primaryIface();
    }
    if (IS_WIN) return primaryIface();
    const r = await fsp.readFile("/proc/net/route", "utf8").catch(() => "");
    return r.split("\n").slice(1).map((l) => l.split(/\s+/)).find((c) => c[1] === "00000000")?.[0] ?? primaryIface();
  }
  async function readCounters(iface) {
    if (IS_MAC) {
      const r = await run("netstat", ["-ibn", "-I", iface], 5000);
      const row = r.stdout.split("\n").find((l) => l.includes("<Link#"));
      if (!row) return null;
      const c = row.trim().split(/\s+/), n = c.length;
      return { rx: Number(c[n - 5]), tx: Number(c[n - 2]) };
    }
    if (IS_WIN) {
      const r = await run("netstat", ["-e"], 5000);
      const line = r.stdout.split(/\r?\n/).find((l) => /^\s*\S+\s+\d+\s+\d+\s*$/.test(l));
      if (!line) return null;
      const c = line.trim().split(/\s+/);
      return { rx: Number(c[c.length - 2]), tx: Number(c[c.length - 1]) };
    }
    const t = await fsp.readFile("/proc/net/dev", "utf8").catch(() => "");
    const line = t.split("\n").find((l) => l.trim().startsWith(iface + ":"));
    if (!line) return null;
    const c = line.split(":")[1].trim().split(/\s+/).map(Number);
    return { rx: c[0], tx: c[8] };
  }
  let sampling = false;
  async function sampleNet() {
    if (sampling) return;
    sampling = true;
    try {
      if (!netIface) netIface = await defaultIface();
      const c = await readCounters(netIface);
      const now = Date.now();
      if (c && lastCounters) {
        const dt = (now - lastCounters.t) / 1000;
        if (dt > 0 && dt < 10) {
          const sm = { t: now, rx: Math.max(0, (c.rx - lastCounters.rx) / dt), tx: Math.max(0, (c.tx - lastCounters.tx) / dt) };
          netHist.push(sm);
          if (netHist.length > 3700) netHist.shift();
          addMinute(sm);
        }
      }
      if (c) lastCounters = { t: now, ...c };
    } catch { /* ignore */ } finally { sampling = false; }
  }
  setInterval(sampleNet, 1000);
  setInterval(async () => {
    const i = await defaultIface().catch(() => netIface);
    if (i && i !== netIface) { netIface = i; lastCounters = null; }
  }, 30000);

  let netInfo = {}, netInfoAt = 0;
  async function getNetInfo(force) {
    if (!force && Date.now() - netInfoAt < 5 * 60e3 && netInfo.publicIp) return netInfo;
    const info = {};
    const to = (ms) => AbortSignal.timeout(ms);
    try {
      const m = await (await fetch("https://speed.cloudflare.com/meta", { signal: to(6000) })).json();
      if (m.clientIp) Object.assign(info, { publicIp: m.clientIp, isp: m.asOrganization, asn: m.asn ? `AS${m.asn}` : "", city: m.city, region: m.region, country: m.country, colo: m.colo });
    } catch { /* fall through */ }
    if (!info.publicIp) {
      try {
        const j = await (await fetch("https://ipinfo.io/json", { signal: to(6000) })).json();
        Object.assign(info, { publicIp: j.ip, isp: String(j.org ?? "").replace(/^AS\d+\s*/, ""), asn: String(j.org ?? "").match(/^AS\d+/)?.[0] ?? "", city: j.city, region: j.region, country: j.country });
      } catch { /* offline */ }
    }
    try {
      const t = await (await fetch("https://speed.cloudflare.com/cdn-cgi/trace", { signal: to(5000) })).text();
      const kv = Object.fromEntries(t.trim().split("\n").map((l) => l.split("=")));
      info.publicIp ??= kv.ip; info.colo ??= kv.colo; info.country ??= kv.loc;
    } catch { /* ignore */ }
    try {
      const v6 = await (await fetch("https://api64.ipify.org?format=json", { signal: to(5000) })).json();
      if (String(v6.ip).includes(":")) info.publicIpv6 = v6.ip;
    } catch { /* ignore */ }

    const iface = netIface || await defaultIface();
    info.iface = iface;
    const addrs = os.networkInterfaces()[iface] ?? [];
    const v4 = addrs.find((a) => a.family === "IPv4");
    info.localIp = v4?.address ?? "";
    info.netmask = v4?.netmask ?? "";
    info.localIpv6 = addrs.find((a) => a.family === "IPv6" && !a.address.startsWith("fe80"))?.address ?? "";
    info.mac = addrs[0]?.mac ?? "";
    info.dns = [...new Set(dns.getServers())].slice(0, 4);
    if (IS_MAC) {
      const r = await run("route", ["-n", "get", "default"], 5000);
      info.gateway = r.stdout.match(/gateway:\s*(\S+)/)?.[1] ?? "";
      const hw = await run("networksetup", ["-listallhardwareports"], 5000);
      const block = hw.stdout.split(/\n\s*\n/).find((b) => new RegExp(`Device:\\s*${iface}\\s*(\\n|$)`).test(b));
      info.ifaceType = block?.match(/Hardware Port:\s*(.+)/)?.[1] ?? "";
      const sc = await run("scutil", ["--dns"], 5000);
      const d = [...new Set([...sc.stdout.matchAll(/nameserver\[\d+\]\s*:\s*(\S+)/g)].map((m) => m[1]))];
      if (d.length) info.dns = d.slice(0, 4);
      const ic = await run("ifconfig", [iface], 5000);
      info.link = ic.stdout.match(/media:\s*(.+)/)?.[1]?.trim() ?? "";
    } else if (IS_WIN) {
      const r = await run("route", ["print", "-4", "0.0.0.0"], 5000);
      info.gateway = r.stdout.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((c) => c[0] === "0.0.0.0" && c[1] === "0.0.0.0")?.[2] ?? "";
      info.ifaceType = /wi-?fi|wireless|wlan/i.test(iface) ? "Wi-Fi" : "Ethernet";
    } else {
      const rt = await fsp.readFile("/proc/net/route", "utf8").catch(() => "");
      const gw = rt.split("\n").map((l) => l.split(/\s+/)).find((c) => c[1] === "00000000")?.[2];
      if (gw) info.gateway = gw.match(/../g).reverse().map((h) => parseInt(h, 16)).join(".");
      info.ifaceType = /^wl/.test(iface) ? "Wi-Fi" : "Ethernet";
    }
    netInfo = info;
    netInfoAt = Date.now();
    return info;
  }

  // ---------- speed test ----------
  const SPEED_FILE = path.join(SUP, "speedtests.json");
  const speed = { running: false, phase: "", live: 0, last: null, history: await readJson(SPEED_FILE, []) };
  const CF = "https://speed.cloudflare.com";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function measureLatency(n) {
    const rtts = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      try {
        const r = await fetch(`${CF}/__down?bytes=0&r=${Math.random()}`, { signal: AbortSignal.timeout(4000) });
        await r.arrayBuffer();
        rtts.push(performance.now() - t0);
      } catch { /* drop */ }
    }
    rtts.splice(0, Math.min(2, rtts.length - 1)); // first requests include connection setup
    if (!rtts.length) return { ping: null, jitter: null };
    const sorted = [...rtts].sort((a, b) => a - b);
    const jit = rtts.slice(1).reduce((s, v, i) => s + Math.abs(v - rtts[i]), 0) / Math.max(1, rtts.length - 1);
    return { ping: sorted[Math.floor(sorted.length / 2)], jitter: jit };
  }
  async function measureDown(seconds, streams, onLive) {
    let bytes = 0;
    const start = performance.now(), end = start + seconds * 1000;
    const tick = setInterval(() => onLive((bytes * 8) / ((performance.now() - start) / 1000)), 250);
    const worker = async () => {
      while (performance.now() < end) {
        try {
          const r = await fetch(`${CF}/__down?bytes=50000000&r=${Math.random()}`, { signal: AbortSignal.timeout(Math.max(1000, end - performance.now() + 500)) });
          const reader = r.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
            if (performance.now() > end) { await reader.cancel().catch(() => {}); break; }
          }
        } catch { if (performance.now() < end) await sleep(200); }
      }
    };
    await Promise.all(Array.from({ length: streams }, worker));
    clearInterval(tick);
    return (bytes * 8) / ((performance.now() - start) / 1000);
  }
  async function measureUp(seconds, streams, onLive) {
    let bytes = 0;
    const chunk = crypto.randomBytes(4 * 1024 * 1024);
    const start = performance.now(), end = start + seconds * 1000;
    const tick = setInterval(() => onLive((bytes * 8) / ((performance.now() - start) / 1000)), 250);
    const worker = async () => {
      while (performance.now() < end) {
        try {
          const r = await fetch(`${CF}/__up?r=${Math.random()}`, { method: "POST", body: chunk, signal: AbortSignal.timeout(15000) });
          await r.arrayBuffer();
          if (r.ok) bytes += chunk.length;
        } catch { await sleep(200); }
      }
    };
    await Promise.all(Array.from({ length: streams }, worker));
    clearInterval(tick);
    return (bytes * 8) / ((performance.now() - start) / 1000);
  }
  async function runSpeedTest() {
    if (speed.running) return;
    Object.assign(speed, { running: true, live: 0 });
    try {
      speed.phase = "ping";
      const lat = await measureLatency(12);
      speed.phase = "down";
      let loaded = null;
      const probe = (async () => { await sleep(2500); loaded = (await measureLatency(5)).ping; })();
      const down = await measureDown(10, 6, (b) => (speed.live = b));
      await probe;
      speed.phase = "up";
      speed.live = 0;
      const up = await measureUp(8, 4, (b) => (speed.live = b));
      const res = { at: Date.now(), down: down > 0 ? down : null, up: up > 0 ? up : null, ping: lat.ping, jitter: lat.jitter, loaded, server: String(netInfo.colo ?? "Cloudflare") };
      speed.last = res;
      speed.history = [res, ...speed.history].slice(0, 20);
      fsp.writeFile(SPEED_FILE, JSON.stringify(speed.history)).catch(() => {});
    } finally {
      Object.assign(speed, { running: false, phase: "", live: 0 });
    }
  }

  // ---------- system ----------
  let sysStatic = null;
  async function sysInfo() {
    if (!sysStatic) {
      const cpus = os.cpus();
      const s = { hostname: os.hostname(), cpu: cpus[0]?.model?.trim() ?? "", cores: cpus.length, arch: process.arch };
      if (IS_MAC) {
        const v = await run("sw_vers", ["-productVersion"], 5000);
        s.os = `macOS ${v.stdout.trim()}`;
        const model = await run("sysctl", ["-n", "hw.model"], 5000);
        s.model = model.stdout.trim();
      } else if (IS_WIN) {
        s.os = `${os.version()} (${os.release()})`;
      } else {
        s.os = `${os.type()} ${os.release()}`;
      }
      sysStatic = s;
    }
    let used = os.totalmem() - os.freemem();
    if (IS_MAC) {
      // macOS free memory excludes reclaimable cache — use vm_stat for a realistic figure
      const vm = await run("vm_stat", [], 5000);
      const page = Number(vm.stdout.match(/page size of (\d+)/)?.[1] ?? 16384);
      const g = (k) => Number(vm.stdout.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? 0);
      const u = (g("Pages active") + g("Pages wired down") + g("Pages occupied by compressor")) * page;
      if (u > 0) used = u;
    }
    return { ...sysStatic, memTotal: os.totalmem(), memUsed: used, load: IS_WIN ? null : os.loadavg(), uptime: os.uptime() };
  }

  async function diskFree(p) {
    try {
      await fsp.mkdir(p, { recursive: true });
      const s = await fsp.statfs(p);
      return s.bavail * s.bsize;
    } catch { return null; }
  }
  const allowedPath = (p) => p.startsWith(settings.outDir) || jobs.some((j) => j.files.includes(p));

  // ---------- http ----------
  let PORT = 0;
  const send = (res, code, data, type = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const readBody = (req) => new Promise((resolve) => {
    let b = "";
    req.on("data", (d) => { b += d; if (b.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
  });

  async function handle(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    const p = url.pathname;
    if (req.method === "GET" && (p === "/" || p === "/index.html")) return send(res, 200, await fsp.readFile(path.join(o.uiDir, "index.html")), "text/html; charset=utf-8");
    if (req.method === "GET" && p === "/icon.png") return send(res, 200, await fsp.readFile(path.join(o.uiDir, "icon.png")), "image/png");
    if (p === "/api/ping") return send(res, 200, { ok: true, app: "mrjom", version: VERSION });

    if (req.method !== "GET") {
      const origin = req.headers.origin;
      const okOrigins = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
      if (req.headers["x-wu-client"] !== "1" || (origin && !okOrigins.includes(origin))) return send(res, 403, { error: "forbidden" });
    }

    if (req.method === "GET" && p === "/api/state") {
      const today = new Date().setHours(0, 0, 0, 0);
      return send(res, 200, {
        platform: process.platform,
        jobs, settings: { ...settings, openAtLogin: o.hooks.getLoginItem?.() ?? false }, versions, appUpdate,
        net: {
          iface: netIface, now: netHist.at(-1) ?? { rx: 0, tx: 0 }, series: series(url.searchParams.get("range") ?? "5m"),
          jobSpeed: jobs.reduce((s, j) => s + (j.status === "running" && j.speed ? j.speed : 0), 0),
        },
        speed: { running: speed.running, phase: speed.phase, live: speed.live, last: speed.last ?? speed.history[0] ?? null, history: speed.history.slice(0, 8) },
        stats: {
          active: jobs.filter((j) => ["running", "processing", "queued"].includes(j.status)).length,
          today: jobs.filter((j) => j.status === "done" && (j.finishedAt ?? 0) >= today).length,
          total: jobs.filter((j) => j.status === "done").length,
          bytes: jobs.reduce((s, j) => s + (j.status === "done" ? j.bytes : 0), 0),
          free: await diskFree(settings.outDir),
        },
      });
    }
    if (req.method === "GET" && p === "/api/netinfo") return send(res, 200, { net: await getNetInfo(url.searchParams.has("refresh")), sys: await sysInfo() });
    if (req.method === "POST" && p === "/api/speedtest") { if (!speed.running) runSpeedTest().catch(() => {}); return send(res, 200, { ok: true }); }
    if (req.method === "POST" && p === "/api/info") {
      const b = await readBody(req);
      try { return send(res, 200, await getInfo(b.url, b.browser ?? settings.browser)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (req.method === "POST" && p === "/api/download") {
      const b = await readBody(req);
      const created = (b.items ?? []).filter((i) => /^https?:\/\//.test(i.url ?? "")).map((i) => newJob({ ...i, mode: b.mode ?? settings.mode, browser: b.browser ?? settings.browser }));
      jobs.unshift(...created.reverse());
      saveHistory();
      pump();
      return send(res, 200, { ok: true, ids: created.map((j) => j.id) });
    }
    const jm = p.match(/^\/api\/jobs\/([\w-]+)\/(cancel|retry|remove)$/);
    if (req.method === "POST" && jm) {
      const j = jobs.find((x) => x.id === jm[1]);
      if (!j) return send(res, 404, { error: "not found" });
      if (jm[2] === "cancel") {
        Object.assign(j, { status: "canceled", stage: "ยกเลิกแล้ว", finishedAt: Date.now() });
        try { procs.get(j.id)?.kill(); } catch { /* exited */ }
      } else if (jm[2] === "retry") {
        Object.assign(j, { status: "queued", stage: "รอคิว", percent: 0, error: "", files: [], finishedAt: null });
      } else {
        if (procs.has(j.id)) return send(res, 400, { error: "กำลังทำงานอยู่ ยกเลิกก่อน" });
        jobs.splice(jobs.indexOf(j), 1);
      }
      saveHistory();
      pump();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/clear") {
      for (let i = jobs.length - 1; i >= 0; i--) if (["done", "error", "canceled"].includes(jobs[i].status)) jobs.splice(i, 1);
      saveHistory();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/reveal") {
      const b = await readBody(req);
      await fsp.mkdir(settings.outDir, { recursive: true }).catch(() => {});
      if (b.path && allowedPath(b.path) && (await exists(b.path))) o.hooks.reveal(b.path);
      else o.hooks.openFolder(settings.outDir);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/settings") {
      const b = await readBody(req);
      const next = { ...settings };
      if (typeof b.outDir === "string" && path.isAbsolute(b.outDir)) next.outDir = b.outDir.replace(/[\\/]+$/, "") || b.outDir;
      if (["best", "edit", "audio"].includes(b.mode)) next.mode = b.mode;
      if (typeof b.browser === "string" && /^(none|chrome|safari|edge|brave|firefox|chromium|opera|vivaldi)$/.test(b.browser)) next.browser = b.browser;
      if (b.parallel) next.parallel = Math.max(1, Math.min(5, Math.round(b.parallel)));
      if (typeof b.organize === "boolean") next.organize = b.organize;
      if (typeof b.openAtLogin === "boolean") o.hooks.setLoginItem?.(b.openAtLogin);
      settings = next;
      await fsp.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2));
      pump();
      return send(res, 200, { ok: true, settings: { ...settings, openAtLogin: o.hooks.getLoginItem?.() ?? false } });
    }
    if (req.method === "POST" && p === "/api/choose-folder") {
      const chosen = await o.hooks.chooseFolder(settings.outDir);
      return send(res, 200, chosen ? { path: chosen } : { canceled: true });
    }
    if (req.method === "POST" && p === "/api/update") {
      const r = await run(YTDLP, ["-U"], 180000);
      await loadVersions();
      return send(res, 200, { ok: r.code === 0, message: (r.stdout + r.stderr).trim().split("\n").pop(), versions });
    }
    if (req.method === "POST" && p === "/api/open-url") {
      const b = await readBody(req);
      if (typeof b.url === "string" && b.url.startsWith("https://github.com/wudcc-web/mrjom-download")) o.hooks.openExternal(b.url);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: "not found" });
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => send(res, 500, { error: String(e?.message ?? e) })));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  PORT = server.address().port;

  loadVersions();
  getNetInfo().catch(() => {});
  setTimeout(() => autoUpdate().catch(() => {}), 5000);
  setInterval(() => autoUpdate().catch(() => {}), 6 * 3600e3);
  setTimeout(checkAppUpdate, 8000);
  setInterval(checkAppUpdate, 6 * 3600e3);
  pump();

  return {
    url: `http://127.0.0.1:${PORT}`,
    activeCount: () => jobs.filter((j) => ["running", "processing", "queued"].includes(j.status)).length,
    stop: () => { for (const c of procs.values()) { try { c.kill(); } catch { /* ignore */ } } server.close(); },
  };
}

module.exports = { startServer };
