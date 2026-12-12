/**
 * The Helix desktop shell.
 *
 * Helix is a local server plus a web client, and the desktop build keeps that
 * shape rather than rewriting it: this process starts the server as a real Node
 * child, waits for it to report the port it actually bound, and points a window
 * at it. Everything the harness does — spawning shells, driving Chromium,
 * holding sockets open — therefore behaves in the packaged app exactly as it
 * does from `npm start`, and a server crash takes down a child rather than the
 * window the user is reading.
 */
const { app, BrowserWindow, Menu, dialog, shell, ipcMain, nativeTheme } = require("electron");
const { fork } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const IS_DEV = !app.isPackaged;
const ROOT = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..", "..");
const SERVER_ENTRY = app.isPackaged
  ? path.join(app.getAppPath(), "server", "dist", "index.js")
  : path.resolve(__dirname, "..", "..", "server", "dist", "index.js");

/** Recent server output, so a crash dialog can say what actually happened. */
const serverLog = [];
const remember = (line) => {
  for (const l of String(line).split(/\r?\n/)) if (l.trim()) serverLog.push(l);
  if (serverLog.length > 400) serverLog.splice(0, serverLog.length - 400);
};

let server = null;
let serverUrl = "";
let win = null;
let quitting = false;

/* ------------------------------------------------------------------ */
/* The server child                                                    */
/* ------------------------------------------------------------------ */

function startServer() {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(SERVER_ENTRY)) {
      return reject(new Error(`The Helix server is missing from this build.\nExpected it at:\n${SERVER_ENTRY}`));
    }

    server = fork(SERVER_ENTRY, [], {
      // Electron's own binary is the Node runtime; this flag makes it behave
      // as plain Node so there is no second runtime to ship or keep in step.
      execPath: process.execPath,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        HELIX_PORT: process.env.HELIX_PORT || "7777",
        // Playwright is unpacked beside the asar; without this it looks inside
        // the archive, finds a path it cannot execute, and reports no browser.
        NODE_PATH: path.join(ROOT, "app.asar.unpacked", "node_modules"),
      },
      cwd: app.getPath("home"),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });

    server.stdout?.on("data", (d) => { remember(d); if (IS_DEV) process.stdout.write(d); });
    server.stderr?.on("data", (d) => { remember(d); if (IS_DEV) process.stderr.write(d); });

    const timer = setTimeout(
      () => reject(new Error("The Helix server did not start within 30 seconds.\n\n" + serverLog.slice(-12).join("\n"))),
      30_000,
    );

    server.on("message", (msg) => {
      if (msg?.type !== "ready") return;
      clearTimeout(timer);
      serverUrl = msg.url;
      resolve(msg);
    });

    server.on("exit", (code, signal) => {
      clearTimeout(timer);
      const died = server;
      server = null;
      if (quitting || died === null) return;
      onServerDied(code, signal);
      reject(new Error(`The Helix server exited (${signal || `code ${code}`}).\n\n${serverLog.slice(-12).join("\n")}`));
    });

    server.on("error", (err) => { clearTimeout(timer); reject(err); });
  });
}

/**
 * The server going away mid-session is recoverable — the workspace is on disk
 * and sessions are persisted — so offer the restart rather than closing the app
 * out from under an hour of work.
 */
async function onServerDied(code, signal) {
  if (quitting || !win) return;
  const { response } = await dialog.showMessageBox(win, {
    type: "error",
    title: "Helix stopped",
    message: "The Helix engine stopped unexpectedly.",
    detail: `${signal || `Exit code ${code}`}\n\n${serverLog.slice(-15).join("\n")}`,
    buttons: ["Restart", "Copy log and quit"],
    defaultId: 0,
    cancelId: 0,
  });

  if (response === 1) {
    require("electron").clipboard.writeText(serverLog.join("\n"));
    app.quit();
    return;
  }
  try {
    await startServer();
    win.loadURL(serverUrl);
  } catch (err) {
    dialog.showErrorBox("Helix could not restart", String(err?.message ?? err));
    app.quit();
  }
}

/** Kill the whole tree: the server owns dev servers and browsers of its own. */
function stopServer() {
  if (!server) return;
  const child = server;
  server = null;
  try {
    if (process.platform === "win32") {
      require("node:child_process").execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {
    child.kill("SIGKILL");
  }
}

/* ------------------------------------------------------------------ */
/* Window                                                              */
/* ------------------------------------------------------------------ */

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 540,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b0a09" : "#faf8f5",
    title: "Helix",
    icon: path.join(__dirname, "..", "build", "icon.ico"),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  // Painting a half-loaded app is worse than a moment of the window's own
  // background colour, which already matches the theme.
  win.once("ready-to-show", () => win.show());

  // A link to a provider's docs belongs in the user's browser, not in a
  // chromeless window with no address bar.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(serverUrl)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  win.webContents.on("render-process-gone", (_e, details) => {
    dialog.showErrorBox("Helix window crashed", `The interface stopped (${details.reason}). Reopening it.`);
    win.reload();
  });

  win.on("closed", () => { win = null; });
  return win;
}

/* ------------------------------------------------------------------ */
/* Menu                                                                */
/* ------------------------------------------------------------------ */

const toRenderer = (channel, payload) => win?.webContents.send(channel, payload);

async function chooseFolder() {
  if (!win) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Open a project folder",
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: "Open",
  });
  if (!canceled && filePaths[0]) toRenderer("helix:set-cwd", filePaths[0]);
}

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        { label: "New Session", accelerator: "CmdOrCtrl+N", click: () => toRenderer("helix:new-session") },
        { label: "Open Folder…", accelerator: "CmdOrCtrl+O", click: chooseFolder },
        { type: "separator" },
        { label: "Settings", accelerator: "CmdOrCtrl+,", click: () => toRenderer("helix:settings") },
        { type: "separator" },
        { role: "quit", label: "Quit Helix" },
      ],
    },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    {
      label: "View",
      submenu: [
        { label: "Reload Interface", accelerator: "CmdOrCtrl+R", click: () => win?.reload() },
        { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { label: "Developer Tools", accelerator: "CmdOrCtrl+Shift+I", click: () => win?.webContents.toggleDevTools() },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Where Helix keeps your data",
          click: () => shell.openPath(path.join(os.homedir(), ".helix")),
        },
        {
          label: "Copy engine log",
          click: () => { require("electron").clipboard.writeText(serverLog.join("\n")); },
        },
        { type: "separator" },
        {
          label: "About Helix",
          click: () =>
            dialog.showMessageBox(win, {
              type: "info",
              title: "About Helix",
              message: `Helix ${app.getVersion()}`,
              detail: [
                "A local coding harness. Your keys, your code and your sessions stay on this machine.",
                "",
                `Engine   ${serverUrl || "not running"}`,
                `Data     ${path.join(os.homedir(), ".helix")}`,
                `Electron ${process.versions.electron} · Node ${process.versions.node}`,
              ].join("\n"),
              buttons: ["Close"],
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

// A second launch should raise the window that is already open, not start a
// second engine competing for the same sessions on disk.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    buildMenu();
    createWindow();

    try {
      await startServer();
    } catch (err) {
      dialog.showErrorBox("Helix could not start", String(err?.message ?? err));
      app.quit();
      return;
    }
    win?.loadURL(serverUrl);
  });

  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => { quitting = true; stopServer(); });
  // A crash in the shell must not leave an orphaned engine holding a port.
  process.on("exit", stopServer);
}

ipcMain.handle("helix:choose-folder", chooseFolder);
