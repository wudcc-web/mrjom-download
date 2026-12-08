"use strict";
const { app, BrowserWindow, Tray, Menu, dialog, shell, nativeImage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFile } = require("node:child_process");
const { startServer } = require("./server");

const APP_NAME = "MR.JOM Download";
app.setName(APP_NAME);
if (process.platform === "win32") app.setAppUserModelId("th.ac.wu.mrjomdownload");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null, tray = null, engine = null, quitting = false;
  const startHidden = process.argv.includes("--hidden") || app.getLoginItemSettings().wasOpenedAsHidden;

  const res = (...p) => app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, "..", ...p);
  const resBin = app.isPackaged ? path.join(process.resourcesPath, "bin") : path.join(__dirname, "..", "bin", "current");
  const uiDir = app.isPackaged ? path.join(process.resourcesPath, "ui") : path.join(__dirname, "..", "ui");
  const iconPath = res("build", "icon.png");

  function showWindow() {
    if (!win) createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (process.platform === "darwin") app.dock?.show();
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1440, height: 980, minWidth: 980, minHeight: 700,
      title: APP_NAME, backgroundColor: "#0b0c10", show: false,
      icon: process.platform === "darwin" ? undefined : iconPath,
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.loadURL(engine.url);
    win.once("ready-to-show", () => { if (!startHidden || win.__shown) win.show(); });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    win.on("close", (e) => {
      if (!quitting) {
        e.preventDefault();
        win.hide();
        if (process.platform === "darwin") app.dock?.hide();
      }
    });
    win.on("closed", () => { win = null; });
  }

  function createTray() {
    let img = nativeImage.createFromPath(res("build", "tray.png"));
    if (process.platform === "darwin") img = img.resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip(APP_NAME);
    const menu = Menu.buildFromTemplate([
      { label: `เปิด ${APP_NAME}`, click: showWindow },
      { type: "separator" },
      { label: "เปิดเมื่อเปิดเครื่อง", type: "checkbox", checked: getLoginItem(), click: (m) => setLoginItem(m.checked) },
      { type: "separator" },
      { label: "ออกจากโปรแกรม", click: () => quit() },
    ]);
    tray.setContextMenu(menu);
    tray.on("click", showWindow);
  }

  function getLoginItem() {
    return app.getLoginItemSettings().openAtLogin;
  }
  function setLoginItem(on) {
    app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true, args: ["--hidden"] });
  }

  async function quit() {
    const busy = engine?.activeCount() ?? 0;
    if (busy > 0) {
      const r = await dialog.showMessageBox(win ?? undefined, {
        type: "question", buttons: ["ออกเลย", "ยกเลิก"], defaultId: 1, cancelId: 1,
        message: `ยังมีงานดาวน์โหลด ${busy} รายการ`, detail: "ถ้าออกตอนนี้ งานที่ค้างจะหยุด",
      });
      if (r.response !== 0) return;
    }
    quitting = true;
    engine?.stop();
    app.quit();
  }

  // Older script-based install (v1/v2) ran a background service on macOS. Stop it so they don't run twice,
  // and bring its settings/history across.
  function migrateFromScriptVersion(dataDir) {
    if (process.platform !== "darwin") return;
    const label = "th.ac.wu.clipdownloader";
    const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
    if (fs.existsSync(plist)) {
      execFile("launchctl", ["bootout", `gui/${process.getuid()}/${label}`], () => {});
      try { fs.renameSync(plist, plist + ".disabled"); } catch { /* ignore */ }
    }
    const old = path.join(os.homedir(), "Library", "Application Support", "WUClipDownloader");
    for (const f of ["settings.json", "history.json", "speedtests.json", "bandwidth.json"]) {
      const src = path.join(old, f), dst = path.join(dataDir, f);
      if (fs.existsSync(src) && !fs.existsSync(dst)) { try { fs.copyFileSync(src, dst); } catch { /* ignore */ } }
    }
  }

  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("before-quit", (e) => {
    if (!quitting) { e.preventDefault(); quit(); }
  });

  app.whenReady().then(async () => {
    const dataDir = app.getPath("userData");
    fs.mkdirSync(dataDir, { recursive: true });
    migrateFromScriptVersion(dataDir);

    const firstRun = !fs.existsSync(path.join(dataDir, ".initialized"));
    if (firstRun) {
      setLoginItem(true); // ready to use all the time
      fs.writeFileSync(path.join(dataDir, ".initialized"), new Date().toISOString());
    }

    engine = await startServer({
      dataDir, resBin, uiDir, version: app.getVersion(),
      defaultOut: path.join(app.getPath("videos"), "MR.JOM Downloads"),
      hooks: {
        chooseFolder: async (cur) => {
          const r = await dialog.showOpenDialog(win ?? undefined, { title: "เลือกโฟลเดอร์เก็บไฟล์", defaultPath: cur, properties: ["openDirectory", "createDirectory"] });
          return r.canceled ? null : r.filePaths[0];
        },
        reveal: (p) => shell.showItemInFolder(p),
        openFolder: (p) => shell.openPath(p),
        openExternal: (u) => shell.openExternal(u),
        getLoginItem, setLoginItem,
      },
    });

    if (process.platform === "darwin") {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: APP_NAME, submenu: [{ role: "about", label: `เกี่ยวกับ ${APP_NAME}` }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { type: "separator" }, { label: "ออกจากโปรแกรม", accelerator: "Cmd+Q", click: () => quit() }] },
        { role: "editMenu" },
        { label: "มุมมอง", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
        { role: "windowMenu" },
      ]));
    }

    createTray();
    createWindow();
    if (!startHidden) { win.__shown = true; showWindow(); }
    else if (process.platform === "darwin") app.dock?.hide();
  });
}
