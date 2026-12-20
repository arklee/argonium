import { loadConfig, log } from "./config.ts";
import { startGateway } from "./gateway.ts";

// Consume this before loading the environment so tools never inherit ownership of the pipe.
const desktopPipe = process.env.ARGONIUM_DESKTOP_STDIN === "1";
delete process.env.ARGONIUM_DESKTOP_STDIN;
let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
let closing = false;
async function shutdown() {
	if (closing) return;
	closing = true;
	if (gateway) await gateway.close();
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, shutdown);

// The owning desktop holds the write end until it quits, including an unexpected exit.
if (desktopPipe) {
	process.stdin.once("error", shutdown);
	process.stdin.once("end", shutdown);
	process.stdin.resume();
}

gateway = await startGateway({ ...loadConfig(), desktopPipe });
const { config } = gateway;
const address = gateway.server.http.address();
const port = address && typeof address !== "string" ? address.port : config.port;
process.send?.({ type: "gateway-ready", port });
log(`argonium gateway listening on ws://${config.host}:${port}  model=${gateway.model}  home=${config.home}`);
if (config.webRoot)
	log(`open http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${port}/#token=${config.token}`);
