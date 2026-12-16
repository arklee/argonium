import type { ConversationProps } from "@argonium/gui-sdk";
import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RenderBoundary } from "@/components/RenderBoundary";
import { ReadonlyTranscript } from "@/components/Transcript";
import { Button } from "@/components/ui/button";
import { type ConversationView, watchConversation } from "../runtime/conversation";
import type { Bindings } from "./bindings";

let sequence = 0;

function SourceView({ source, scope, compact }: ConversationProps) {
	const { t } = useTranslation();
	const [attempt, retry] = useState(0);
	const [state, setState] = useState<{ source: typeof source; id: string; view?: ConversationView }>();
	useLayoutEffect(() => {
		const id = `gui-view:${++sequence}:${attempt}`;
		const clear = () => setState(undefined);
		scope.signal.addEventListener("abort", clear, { once: true });
		const stop = watchConversation(source, scope.signal, (view) => setState({ source, id, view }));
		return () => {
			scope.signal.removeEventListener("abort", clear);
			stop();
		};
	}, [scope, source, attempt]);
	const failed = () => (
		<div role="alert" className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
			{t("chat.renderFailed")}
			<Button size="xs" variant="outline" onClick={() => retry((value) => value + 1)}>
				{t("common.retry")}
			</Button>
		</div>
	);
	if (!state || state.source !== source || scope.signal.aborted) return null;
	if (!state.view) return failed();
	return (
		<RenderBoundary resetKey={state.id} fallback={failed} onError={() => console.warn("[GUI] conversation failed")}>
			<ReadonlyTranscript key={state.id} id={state.id} {...state.view} compact={compact} />
		</RenderBoundary>
	);
}

/** Only accept session scopes issued to this activation, including read-only sessions. */
export function createConversation(bindings: Bindings) {
	// biome-ignore lint/correctness/noComponentHookFactories: Stable for this activation and bound to its issued scopes.
	return function Conversation(props: ConversationProps) {
		bindings.ownerId(props.scope);
		if (props.scope.signal.aborted) return null;
		return <SourceView key={props.scope.key} {...props} />;
	};
}
