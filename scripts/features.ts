// Read once in the build process. Only a literal opt-in may ship experimental code.
export const experimental = process.env.ARGONIUM_EXPERIMENTAL === "1";
// Exercise the new runtime independently of the experimental UI and tools.
export const withWorker = process.env.ARGONIUM_EXECUTION === "worker" || process.env.ARGONIUM_EXECUTION === "chord";
export const profile = experimental ? "experimental" : "stable";
export const featureDefines = {
	__ARGONIUM_EXPERIMENTAL__: String(experimental),
	__ARGONIUM_WITH_WORKER__: String(withWorker),
};
export const webMeta = { "argonium-profile": profile, "argonium-with-worker": String(withWorker) };
