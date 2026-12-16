import { loadConfig, log } from "./config.ts";
import { startGateway } from "./gateway.ts";

const gateway = await startGateway(loadConfig());
const { config } = gateway;
log(`argonium gateway listening on ws://${config.host}:${config.port}  model=${gateway.model}  home=${config.home}`);
if (config.webRoot)
	log(`open http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}/#token=${config.token}`);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, async () => {
		if (closing) return;
		closing = true;
		await gateway.close();
		process.exit(0);
	});
}
