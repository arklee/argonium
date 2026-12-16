import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getClient } from "@/stores/app";
import { useMe, useUsers } from "@/stores/users";

/** First start: the gateway's owner has no name yet. Whoever is signed in as them sets the administrator up. */
export function AdminSetup() {
	const { t } = useTranslation();
	const me = useMe();
	const refresh = useUsers((s) => s.refresh);
	const [name, setName] = useState<string>();
	const [error, setError] = useState<string>();
	if (!me?.owner || !me.needsSetup) return null;
	const value = name ?? me.name;
	const save = async () => {
		try {
			await getClient().request("users.rename", { userId: me.id, name: value });
			await refresh(getClient());
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	};
	return (
		<Dialog open>
			<DialogContent showCloseButton={false} className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("adminSetup.title")}</DialogTitle>
					<DialogDescription>{t("adminSetup.description")}</DialogDescription>
				</DialogHeader>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (value.trim()) void save();
					}}
				>
					<Input
						autoFocus
						value={value}
						maxLength={40}
						aria-label={t("adminSetup.name")}
						placeholder={t("adminSetup.name")}
						onChange={(event) => setName(event.target.value)}
					/>
					{error && <p className="text-sm text-destructive">{error}</p>}
					<div className="flex justify-end">
						<Button type="submit" disabled={!value.trim()}>
							{t("adminSetup.continue")}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
