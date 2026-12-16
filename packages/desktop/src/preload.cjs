/**
 * What the page can ask of the desktop shell (`window.argonDesktop`): system notifications, which the page's own
 * Notification API cannot show from argonium://app, and the theme of native menus. CommonJS because a sandboxed
 * preload cannot be an ES module.
 */

const { contextBridge, ipcRenderer } = require("electron");

const clickListeners = new Set();
ipcRenderer.on("notification:click", (_event, id, target) => {
	for (const listener of clickListeners) listener(id, target);
});

// Files and folders of this computer are the gateway's only when the page is on this computer's gateway. Asked once
// per page load: switching gateways reloads the page.
const local = ipcRenderer.sendSync("gateway:is-local") === true;
const localFiles = local
	? {
			// The system's own folder dialog; null when cancelled.
			pickDirectory: (defaultPath) => ipcRenderer.invoke("files:pick-directory", defaultPath),
			openPath: (path) => ipcRenderer.invoke("files:open", path),
			showItemInFolder: (path) => ipcRenderer.invoke("files:reveal", path),
			trashItem: (path) => ipcRenderer.invoke("files:trash", path),
		}
	: {};

contextBridge.exposeInMainWorld("argonDesktop", {
	...localFiles,
	setTheme: (theme) => ipcRenderer.send("theme:set", theme),
	// The page switched to another saved gateway: start there next time (the local one is started by this app).
	setGatewayMode: (mode) => ipcRenderer.send("gateway:mode", mode),
	notifications: {
		isSupported: () => ipcRenderer.invoke("notification:supported"),
		show: (input) => ipcRenderer.invoke("notification:show", input),
		close: (id) => ipcRenderer.invoke("notification:close", id),
		onClick(listener) {
			clickListeners.add(listener);
			return () => clickListeners.delete(listener);
		},
	},
});
