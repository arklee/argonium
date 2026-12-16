/** A new BrowserWindow does not share sessionStorage; localStorage survives title-bar changes. */
const KEY = "argon.onboarding.resumeAppearance";

export function resumeAppearance(): boolean {
	try {
		return localStorage.getItem(KEY) === "1";
	} catch {
		return false;
	}
}

export function setResumeAppearance(resume: boolean): void {
	try {
		if (resume) localStorage.setItem(KEY, "1");
		else localStorage.removeItem(KEY);
	} catch {}
}
