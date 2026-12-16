// Runs the gateway and the web dev server together and prints the link that carries the dev token.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.ARGONIUM_HOME ?? join(homedir(), ".argonium");
const port = process.env.ARGONIUM_PORT ?? "7979";
const children = [
	spawn("npm", ["run", "dev", "-w", "@argonium/gateway"], { stdio: ["ignore", "inherit", "pipe"] }),
	spawn("npm", ["run", "dev", "-w", "@argonium/web"], { stdio: "inherit" }),
];
let announced = false;
children[0].stderr.on("data", (chunk) => {
	process.stderr.write(chunk);
	if (announced || !String(chunk).includes("gateway listening")) return;
	announced = true;
	const token = process.env.ARGONIUM_TOKEN ?? readFileSync(join(home, "token"), "utf8").trim();
	console.log(`\n  Argonium: http://localhost:5173/#token=${token}&backend=ws://127.0.0.1:${port}\n`);
});
const stop = () => {
	for (const child of children) child.kill("SIGTERM");
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children)
	child.on("exit", () => {
		stop();
		process.exitCode ||= 0;
	});
