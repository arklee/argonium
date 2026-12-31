// Read once in the build process. Only a literal opt-in may ship experimental code.
export const experimental = process.env.ARGONIUM_EXPERIMENTAL === "1";
export const profile = experimental ? "experimental" : "stable";
export const featureDefines = { __ARGONIUM_EXPERIMENTAL__: String(experimental) };
