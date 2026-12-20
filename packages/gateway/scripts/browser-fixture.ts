/** A subprocess for browser.test.ts. Does not launch a browser or touch a real profile. */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { WebSocketServer } from "ws";

const [mode, port] = process.argv.slice(2);
const path = `/devtools/browser/${randomUUID()}`;
const server = new WebSocketServer({ host: "127.0.0.1", port: Number(port), path });
server.once("listening", () => {
	if (mode === "silent") return;
	process.stderr.write("DevTools listen");
	process.stderr.write(`ing on ws://127.0.0.1:${port}${path}\n`);
});
server.on("connection", (ws) => {
	ws.on("message", (data) => {
		const { id, method } = JSON.parse(data.toString());
		switch (method) {
			case "Browser.getVersion":
				ws.send(JSON.stringify({ id, result: { product: "Chrome/150.0" } }));
				break;
			case "SystemInfo.getProcessInfo": {
				const processInfo = [{ type: "browser", id: mode === "mismatch" ? -1 : process.pid }];
				ws.send(JSON.stringify({ id, result: { processInfo } }));
				break;
			}
			case "Browser.close":
				writeFileSync("closed", "graceful");
				process.exit(0);
		}
	});
});
