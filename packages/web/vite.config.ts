import { fileURLToPath } from "node:url";
import { code } from "@streamdown/code";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	// The UI only needs language names and aliases. Ship Shiki and its dynamic grammars in the worker.
	define: { __HIGHLIGHT_LANGUAGES__: JSON.stringify(code.getSupportedLanguages()) },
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
