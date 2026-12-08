// Downloads yt-dlp + ffmpeg/ffprobe for the target platform into bin/current
// usage: node scripts/fetch-bins.js [arch]   (platform = the machine running it)
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const platform = process.env.TARGET_PLATFORM || process.platform;
const arch = process.argv[2] || process.arch;
const out = path.join(__dirname, "..", "bin", "current");
const tmp = path.join(__dirname, "..", "bin", "tmp");
fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(tmp, { recursive: true });

async function download(url, dest) {
  console.log("↓", url);
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log("  ", (fs.statSync(dest).size / 1e6).toFixed(1), "MB");
}
const unzip = (zip, dir) => { fs.mkdirSync(dir, { recursive: true }); execFileSync("tar", ["-xf", zip, "-C", dir], { stdio: "inherit" }); };
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
    else if (e.name === name) return p;
  }
  return null;
}

(async () => {
  const YT = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
  if (platform === "darwin") {
    await download(YT + "yt-dlp_macos", path.join(out, "yt-dlp"));
    const ff = arch === "arm64" ? "arm64" : "amd64";
    for (const tool of ["ffmpeg", "ffprobe"]) {
      const z = path.join(tmp, tool + ".zip");
      await download(`https://ffmpeg.martin-riedl.de/redirect/latest/macos/${ff}/release/${tool}.zip`, z);
      unzip(z, path.join(tmp, tool));
      fs.copyFileSync(findFile(path.join(tmp, tool), tool), path.join(out, tool));
    }
    for (const f of fs.readdirSync(out)) fs.chmodSync(path.join(out, f), 0o755);
  } else if (platform === "win32") {
    await download(YT + "yt-dlp.exe", path.join(out, "yt-dlp.exe"));
    const z = path.join(tmp, "ffmpeg.zip");
    await download("https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip", z);
    unzip(z, path.join(tmp, "ff"));
    const binDir = path.dirname(findFile(path.join(tmp, "ff"), "ffmpeg.exe"));
    for (const f of fs.readdirSync(binDir)) if (/\.(exe|dll)$/i.test(f) && f !== "ffplay.exe") fs.copyFileSync(path.join(binDir, f), path.join(out, f));
  } else {
    await download(YT + "yt-dlp_linux", path.join(out, "yt-dlp"));
    for (const tool of ["ffmpeg", "ffprobe"]) {
      const sys = execFileSync("which", [tool]).toString().trim();
      fs.symlinkSync(sys, path.join(out, tool));
    }
    fs.chmodSync(path.join(out, "yt-dlp"), 0o755);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("bin/current:", fs.readdirSync(out).join(", "));
})().catch((e) => { console.error(e); process.exit(1); });
