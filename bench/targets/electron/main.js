// The smallest Electron app that follows the launch contract in docs/prototypes.md.
// It exists to test bench itself; `faults` means the same as in ../minwk/main.swift.
"use strict";
const { app, BaseWindow, Menu, WebContentsView, session } = require("electron");
const fs = require("node:fs");
const crypto = require("node:crypto");

const config = JSON.parse(fs.readFileSync(app.commandLine.getSwitchValue("config") || process.argv[process.argv.indexOf("--config") + 1], "utf8"));
const faults = config.faults || {};
fs.writeFileSync(config.log, "");
const write = (event, fields = {}) =>
  fs.appendFileSync(config.log, JSON.stringify({ event, t: performance.timeOrigin + performance.now(), ...fields }) + "\n");

app.setPath("userData", config.dataDir);
// Without this, the first run asks for a keychain item to encrypt cookies.
app.commandLine.appendSwitch("use-mock-keychain");

let ballast = null;
function burn(percent) {
  const start = performance.now();
  while (performance.now() - start < percent) {}
  setTimeout(burn, 100 - percent, percent);
}

app.whenReady().then(() => {
  write("launched", { pid: process.pid });
  if (faults.extraMb) ballast = crypto.randomBytes(faults.extraMb * 1048576);
  if (faults.burnPercent) burn(faults.burnPercent);
  if (faults.exitAfterMs) setTimeout(() => process.kill(process.pid, "SIGKILL"), faults.exitAfterMs);
  if (faults.launchDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, faults.launchDelayMs);
  const window = new BaseWindow({ x: 60, y: 60, width: 1280, height: 800, useContentSize: true, title: "MinElectron" });
  const views = config.services.map((service, index) => {
    const partition = session.fromPartition(`persist:${service.id}`);
    partition.setPermissionRequestHandler((_contents, _permission, allow) => allow(true));
    const view = new WebContentsView({ webPreferences: { session: partition, backgroundThrottling: false } });
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    view.setVisible(index === 0);
    view.webContents.on("did-finish-load", () => write("loaded", { service: service.id }));
    view.webContents.on("render-process-gone", (_event, details) => write("gone", { service: service.id, reason: details.reason }));
    view.webContents.loadURL(service.url);
    return view;
  });
  const choose = (index) => {
    write("switch", { service: config.services[index].id });
    setTimeout(() => views.forEach((view, other) => view.setVisible(other === index)), faults.switchDelayMs || 0);
  };
  if (!faults.ignoreKeys) Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "App", submenu: config.services.map((service, index) =>
    ({ label: service.name, accelerator: `Cmd+${index + 1}`, click: () => choose(index) })) }]));
});
app.on("window-all-closed", () => app.quit());
process.on("exit", () => ballast?.length);
