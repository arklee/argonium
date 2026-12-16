import type { ComposerMenuItemView, SessionScope } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { cn } from "cn";
import { Compass, X } from "lucide-react";
import { useState } from "react";
import { reportError } from "../common/report-error.ts";

export default function activate(host: BuiltinHost) {
	// The toolbar pill shows only while plan mode is on; the "+" menu row turns it on and off.
	const disposeAction = host.gui.add("composer.action", {
		id: "plan-mode",
		order: 10,
		component: ({ scope }) => <PlanModeToggle host={host} scope={scope} />,
	});
	const disposeMenu = host.gui.add("composer.menu", {
		id: "plan-mode",
		order: 20,
		useMenuItem: (scope) => usePlanModeMenuItem(host, scope),
	});
	return () => {
		disposeMenu();
		disposeAction();
	};
}

function usePlanModeMenuItem(host: BuiltinHost, scope: SessionScope): ComposerMenuItemView | null {
	const t = host.gui.useT();
	const active = host.planMode!.useActive(scope);
	if (active === undefined || scope.owner.readOnly) return null;
	return {
		label: t("planMode.label"),
		description: active ? t("planMode.menu.turnOff") : t("planMode.menu.turnOn"),
		icon: "compass",
		checked: active,
		onSelect: () => {
			host.planMode!.setActive(scope, !active).catch((error: unknown) => reportError(host, t, scope, error));
		},
	};
}

/** The D50 policy remains in the backend. */
function PlanModeToggle({ host, scope }: { host: BuiltinHost; scope: SessionScope }) {
	const t = host.gui.useT();
	const { Button } = host.ui;
	const active = host.planMode!.useActive(scope);
	const [pending, setPending] = useState(false);
	if (active !== true || scope.owner.readOnly) return null;

	const toggle = async () => {
		if (pending) return;
		setPending(true);
		try {
			await host.planMode!.setActive(scope, !active);
		} catch (error) {
			reportError(host, t, scope, error);
		} finally {
			setPending(false);
		}
	};

	return (
		<Button
			variant="secondary"
			size="xs"
			disabled={pending}
			aria-pressed={true}
			title={t("planMode.disableTooltip")}
			onClick={() => void toggle()}
			className={cn(
				"h-7 gap-1 rounded-full border border-primary/25 bg-primary/12 px-2.5 text-xs font-medium text-primary hover:bg-primary/18",
			)}
		>
			<Compass className="size-3.5" />
			<span>{t("planMode.label")}</span>
			<X className="size-3 opacity-70" />
		</Button>
	);
}
