import type { SessionState } from "@argonium/shared";
import { Clock3, Pencil, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

interface ComposerQueueProps {
	queue: SessionState["queue"];
	canSendPending: boolean;
	disabled: boolean;
	onSend(id: string, runId: string | null): void;
	onEdit(): void;
	onDiscard(): void;
}

export function ComposerQueue({ queue, canSendPending, disabled, onSend, onEdit, onDiscard }: ComposerQueueProps) {
	const { t } = useTranslation();
	const messages = [...queue.steering, ...queue.followUp];
	if (!messages.length) return null;

	const pending = canSendPending ? queue.pending : undefined;
	const idle = pending?.runId === null;
	const multiple = messages.length > 1;
	// Edit and discard always affect the entire queue, not just the selected submission.
	const actions = (
		<div className="flex items-center text-muted-foreground">
			{!pending?.hasImages && (
				<Button
					variant="ghost"
					size={multiple ? "xs" : "icon-sm"}
					disabled={disabled}
					title={t("composer.restoreQueue")}
					aria-label={multiple ? t("composer.editAll") : t("composer.editQueue")}
					onClick={onEdit}
				>
					<Pencil className="size-3.5" />
					{multiple && t("composer.editAll")}
				</Button>
			)}
			<Button
				variant="ghost"
				size={multiple ? "xs" : "icon-sm"}
				disabled={disabled}
				title={t("composer.discardQueue")}
				aria-label={multiple ? t("composer.discardAll") : t("composer.discardQueue")}
				onClick={onDiscard}
			>
				<X className="size-4" />
				{multiple && t("composer.discardAll")}
			</Button>
		</div>
	);

	return (
		<div className="@container mb-2 divide-y rounded-xl border bg-muted/40 px-2">
			{messages.map((message, i) => {
				const id = pending?.ids[i];
				const steering = i < queue.steering.length;
				const hint = idle
					? t("composer.pendingIdle")
					: steering
						? t("composer.queuedSteering")
						: t("composer.queuedFollowUp");
				return (
					<div key={id ?? i} className="flex min-h-9 items-center gap-1 py-1 pl-1">
						<span className="mr-1 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={hint}>
							<Clock3 className="size-3.5" />
							<span className="sr-only">{hint}</span>
							<span aria-hidden="true" className="hidden @sm:inline">
								{idle ? t("composer.pendingIdle") : steering ? t("composer.steering") : t("composer.queued")}
							</span>
						</span>
						<span className="min-w-0 flex-1 truncate text-sm" title={message}>
							{message || t("composer.imageInput")}
						</span>
						{pending && id && (
							<Button variant="ghost" size="xs" disabled={disabled} onClick={() => onSend(id, pending.runId)}>
								{idle ? t("common.send") : t("composer.stopAndSend")}
							</Button>
						)}
						{!multiple && actions}
					</div>
				);
			})}
			{multiple && <div className="flex justify-end py-1">{actions}</div>}
		</div>
	);
}
