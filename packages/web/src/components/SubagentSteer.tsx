import { CornerDownLeft } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface SteerDraft {
	read(): { text: string; sending: boolean };
	subscribe(notify: () => void): () => void;
	update(text: string, sending: boolean): void;
}

/** A move can happen during a send. Keep the pending state with the original draft. */
export function SubagentSteer({
	draft,
	running,
	steer,
	compact,
}: {
	draft: SteerDraft;
	running: boolean;
	steer(text: string): Promise<boolean>;
	compact: boolean;
}) {
	const { t } = useTranslation();
	const { text, sending } = useSyncExternalStore(draft.subscribe, draft.read);
	const send = async () => {
		const message = text.trim();
		if (!message || draft.read().sending) return;
		draft.update(text, true);
		const sent = await steer(message);
		draft.update(sent ? "" : text, false);
	};
	const placeholder = running ? t("tools.subagent.steerPlaceholder") : t("subagents.continuePlaceholder");
	return (
		<form
			className={cn("flex w-full items-center", compact ? "gap-1.5" : "gap-2")}
			onSubmit={(e) => {
				e.preventDefault();
				void send();
			}}
		>
			<Input
				value={text}
				onChange={(e) => draft.update(e.target.value, false)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
				}}
				placeholder={placeholder}
				aria-label={placeholder}
				disabled={sending}
				className={compact ? "h-7 text-xs" : "h-8 text-sm"}
			/>
			<Button type="submit" size={compact ? "xs" : "sm"} variant="outline" disabled={!text.trim() || sending}>
				<CornerDownLeft className={cn(compact ? "size-3" : "mr-1.5 size-3.5")} />
				{!compact && (running ? t("tools.subagent.steer") : t("subagents.continue"))}
			</Button>
		</form>
	);
}
