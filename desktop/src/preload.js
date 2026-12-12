/**
 * The only bridge between the desktop shell and the Helix web client.
 *
 * Deliberately tiny: the client is the same code that runs in a browser, so
 * everything it needs already goes over the local API. What a browser cannot
 * do is show a native folder picker or carry a menu bar, and that is all this
 * exposes.
 */
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (handler) => {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
};

contextBridge.exposeInMainWorld("helixDesktop", {
  version: process.versions.electron,
  /** Ask the shell for a native folder picker; the answer arrives on onSetCwd. */
  chooseFolder: () => ipcRenderer.invoke("helix:choose-folder"),
  onSetCwd: on("helix:set-cwd"),
  onNewSession: on("helix:new-session"),
  onSettings: on("helix:settings"),
});
