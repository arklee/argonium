/** Whether a name is one safe filesystem path segment. */
export function isValidFileName(name: string, windows: boolean): boolean {
	if (
		typeof name !== "string" ||
		!name ||
		name === "." ||
		name === ".." ||
		/[/\\]/.test(name) ||
		[...name].some((char) => {
			const code = char.charCodeAt(0);
			return code < 32 || (code >= 127 && code <= 159);
		})
	)
		return false;
	if (
		windows &&
		(/[<>:"|?*]/.test(name) || /[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
	)
		return false;
	return true;
}
