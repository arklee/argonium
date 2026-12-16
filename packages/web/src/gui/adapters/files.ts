import type { GuiFiles, OpenFileOptions } from "@argonium/gui-sdk";
import { workSessionId } from "@/slots/hooks";
import { useApp } from "@/stores/app";
import { GuiError } from "../runtime/lifecycle";
import type { Bindings } from "./bindings";
import { getFileNavigation } from "./file-navigation";

function validateOptions(options: OpenFileOptions): void {
	if (!options || typeof options !== "object") throw new GuiError("invalid");
	if (typeof options.path !== "string" || !options.path.trim() || options.path.includes("\0")) {
		throw new GuiError("invalid", "File path must be a non-empty string");
	}
	if (options.line !== undefined && (!Number.isSafeInteger(options.line) || options.line < 1)) {
		throw new GuiError("invalid", "Line number must be a positive integer");
	}
	if (options.endLine !== undefined) {
		if (options.line === undefined || !Number.isSafeInteger(options.endLine) || options.endLine < options.line) {
			throw new GuiError("invalid", "endLine must be >= line");
		}
	}
}

export function createFiles(bindings: Bindings): GuiFiles {
	const api: GuiFiles = {
		async open(scope, options) {
			validateOptions(options);
			bindings.requireAlive(scope);
			if (scope.kind !== "session") throw new GuiError("forbidden");
			const app = useApp.getState();
			if (scope.display.id !== app.activeSessionId && scope.owner.id !== workSessionId(app)) {
				throw new GuiError("stale");
			}
			const nav = getFileNavigation();
			if (!nav) throw new GuiError("unavailable");
			const target =
				options.line !== undefined
					? options.endLine !== undefined
						? `${options.path}#L${options.line}-L${options.endLine}`
						: `${options.path}:${options.line}`
					: options.path;
			// Omit literal so backend resolveDisplayTarget resolves both relative/absolute paths and :line anchors.
			if (!nav.open({ target, relativeTo: scope.owner.cwd }, scope.signal)) {
				throw new GuiError("unavailable");
			}
		},
	};
	return Object.freeze(api);
}
