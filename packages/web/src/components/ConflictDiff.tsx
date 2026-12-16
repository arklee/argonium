import { MergeView } from "@codemirror/merge";
import { Compartment } from "@codemirror/state";
import { useEffect, useRef } from "react";
import { loadLanguage, viewerExtensions } from "@/lib/code-editor";

/**
 * The disk copy beside the unsaved buffer, read-only, for the editor's conflict banner (decisions D42).
 * Built from snapshots: it does not follow later edits.
 */
export function ConflictDiff({
	path,
	disk,
	draft,
	diskLabel,
	draftLabel,
}: {
	path: string;
	disk: string;
	draft: string;
	diskLabel: string;
	draftLabel: string;
}) {
	const host = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!host.current) return;
		let live = true;
		const aLang = new Compartment();
		const bLang = new Compartment();
		const view = new MergeView({
			a: { doc: disk, extensions: [...viewerExtensions(), aLang.of([])] },
			b: { doc: draft, extensions: [...viewerExtensions(), bLang.of([])] },
			parent: host.current,
			gutter: true,
			highlightChanges: true,
			collapseUnchanged: { margin: 3, minSize: 6 },
		});
		void loadLanguage(path).then((language) => {
			if (!live || !language) return;
			view.a.dispatch({ effects: aLang.reconfigure(language) });
			view.b.dispatch({ effects: bLang.reconfigure(language) });
		});
		return () => {
			live = false;
			view.destroy();
		};
	}, [path, disk, draft]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="grid shrink-0 grid-cols-2 border-b text-xs text-muted-foreground">
				<div className="truncate border-r px-3 py-1">{diskLabel}</div>
				<div className="truncate px-3 py-1">{draftLabel}</div>
			</div>
			<div ref={host} className="min-h-0 flex-1 overflow-auto select-text" />
		</div>
	);
}
