import { fileURLToPath } from "node:url";
import { code } from "@streamdown/code";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { featureDefines, profile } from "../../scripts/features.ts";

export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		{
			name: "argonium-profile",
			transformIndexHtml() {
				return [{ tag: "meta", attrs: { name: "argonium-profile", content: profile } }];
			},
		},
	],
	// The UI only needs language names and aliases. Ship Shiki and its dynamic grammars in the worker.
	define: { ...featureDefines, __HIGHLIGHT_LANGUAGES__: JSON.stringify(code.getSupportedLanguages()) },
	worker: { format: "es" },
	resolve: {
		alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
	},
	server: {
		port: 5173,
		strictPort: true,
		host: "127.0.0.1",
	},
});
