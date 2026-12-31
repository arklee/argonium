import { fileURLToPath } from "node:url";
import { code } from "@streamdown/code";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath } from "vite";
import { featureDefines, webMeta, withWorker } from "../../scripts/features.ts";

export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		{
			name: "argonium-profile",
			transformIndexHtml() {
				return Object.entries(webMeta).map(([name, content]) => ({ tag: "meta", attrs: { name, content } }));
			},
			generateBundle(_, bundle) {
				if (withWorker) return;
				for (const chunk of Object.values(bundle)) {
					if (chunk.type !== "chunk") continue;
					if (chunk.moduleIds.some((id) => normalizePath(id).includes("/@earendil-works/chord/")))
						this.error(`Unexpected Chord dependency in ${chunk.fileName} without Worker support`);
				}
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
