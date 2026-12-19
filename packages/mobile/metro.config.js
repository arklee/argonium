const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// The desktop workspace can resolve a newer React patch than RN's bundled renderer.
// Resolve hooks, JSX and React DOM from the app even for hoisted dependencies.
config.resolver.resolveRequest = (context, name, platform) => {
	if (/^react(-dom)?(\/|$)/.test(name)) {
		return context.resolveRequest({ ...context, originModulePath: require.resolve("./package.json") }, name, platform);
	}
	return context.resolveRequest(context, name, platform);
};
module.exports = config;
