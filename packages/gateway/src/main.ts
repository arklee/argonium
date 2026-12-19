import { loadConfig, log } from "./config.ts";
import { startGateway } from "./gateway.ts";

const gateway = await startGateway(loadConfig());
const { config } = gateway;
const address = gateway.server.http.address();
const port = address && typeof address !== "string" ? address.port : config.port;
process.send?.({ type: "gateway-ready", port });
log(`argonium gateway listening on ws://${config.host}:${port}  model=${gateway.model}  home=${config.home}`);
if (config.webRoot)
	log(`open http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${port}/#token=${config.token}`);

let closing = false;
async function shutdown() {
	if (closing) return;
	closing = true;
	await gateway.close();
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, shutdown);

// Windows has no graceful SIGTERM. Only the owning desktop process holds this pipe open.
if (process.platform === "win32" && process.env.ARGONIUM_DESKTOP_STDIN === "1") {
	delete process.env.ARGONIUM_DESKTOP_STDIN;
	process.stdin.once("end", shutdown);
	process.stdin.resume();
}
