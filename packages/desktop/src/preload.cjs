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

contextBridge.exposeInMainWorld("argonDesktop", {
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
