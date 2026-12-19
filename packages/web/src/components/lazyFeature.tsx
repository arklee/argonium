import { type ComponentType, lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { RenderBoundary } from "@/components/RenderBoundary";

/** Keep a slow or missing chunk local to its panel. Retry needs a fresh React.lazy instance. */
export function lazyFeature<P extends object>(load: () => Promise<ComponentType<P>>) {
	let pending: Promise<{ default: ComponentType<P> }> | undefined;
	const fetchModule = () =>
		(pending ??= load()
			.then((component) => ({ default: component }))
			.catch((error) => {
				pending = undefined;
				initial = create();
				throw error;
			}));
	const create = () => lazy(fetchModule);
	let initial = create();
	// biome-ignore lint/correctness/noComponentHookFactories: Registered once at module scope like React.lazy.
	function Feature(props: P) {
		const { t } = useTranslation();
		const [Content, setContent] = useState(() => initial);
		return (
			<RenderBoundary
				resetKey={Content}
				fallback={(error) => (
					<div className="p-3 text-sm text-muted-foreground">
						<p className="wrap-anywhere">{error.message}</p>
						<button type="button" className="underline" onClick={() => setContent(create)}>
							{t("common.retry")}
						</button>
					</div>
				)}
			>
				<Suspense fallback={<p className="p-3 text-sm text-muted-foreground">{t("common.loading")}</p>}>
					<Content {...props} />
				</Suspense>
			</RenderBoundary>
		);
	}
	Feature.preload = () => {
		void fetchModule().catch(() => {});
	};
	return Feature;
}
