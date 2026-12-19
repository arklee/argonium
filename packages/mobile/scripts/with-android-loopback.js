const { cp } = require("node:fs/promises");
const { join } = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

// Keep Metro's debug manifest untouched. Standalone APKs need HTTP on loopback for `adb reverse`.
module.exports = (config) =>
	withDangerousMod(config, [
		"android",
		async (mod) => {
			await cp(join(__dirname, "android-release"), join(mod.modRequest.platformProjectRoot, "app/src/release"), {
				recursive: true,
			});
			return mod;
		},
	]);
