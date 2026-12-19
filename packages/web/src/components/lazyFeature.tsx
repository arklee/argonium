import { type ComponentType, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RenderBoundary } from "@/components/RenderBoundary";

/** Keep a slow or missing chunk local to its panel. */
export function lazyFeature<P extends object>(load: () => Promise<ComponentType<P>>) {
	// React.lazy suspends even on a preloaded promise, delaying the first reveal by ~300 ms.
	// Read a warm module synchronously and publish a cold load as an ordinary state update.
	type Module = { Content: ComponentType<P> };
	let ready: Module | undefined;
	let pending: Promise<Module | Error> | undefined;
	const fetchModule = () =>
		(pending ??= load().then(
			(Content) => {
				ready = { Content };
				return ready;
			},
			(error: unknown) => {
				pending = undefined;
				return error instanceof Error ? error : new Error(String(error));
			},
		));
	// biome-ignore lint/correctness/noComponentHookFactories: Registered once at module scope like React.lazy.
	function Feature(props: P) {
		const { t } = useTranslation();
		const [result, setResult] = useState<Module | Error | undefined>(() => ready);
		const [attempt, setAttempt] = useState(0);
		useEffect(() => {
			if (result) return;
			let live = true;
			void fetchModule().then((next) => {
				if (live) setResult(next);
			});
			return () => {
				live = false;
			};
		}, [result]);
		const retry = () => {
			setResult(ready);
			setAttempt((n) => n + 1);
		};
		const fallback = (error: Error) => (
			<div className="p-3 text-sm text-muted-foreground">
				<p className="wrap-anywhere">{error.message}</p>
				<button type="button" className="underline" onClick={retry}>
					{t("common.retry")}
				</button>
			</div>
		);
		if (result instanceof Error) return fallback(result);
		const loading = <p className="p-3 text-sm text-muted-foreground">{t("common.loading")}</p>;
		if (!result) return loading;
		return (
			<RenderBoundary resetKey={attempt} fallback={fallback}>
				<Suspense fallback={loading}>
					<result.Content {...props} />
				</Suspense>
			</RenderBoundary>
		);
	}
	Feature.preload = async () => {
		await fetchModule();
	};
	return Feature;
}
