import { toBase64 } from "./base64";
import { hostFeatures } from "./host-features";

type Download = { name: string; data: string; mimeType: string } | { name: string; data: Blob };

export function decodeBase64(data: string) {
	const binary = atob(data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

// A native cancellation or write error must never start a second, browser-managed download.
export async function saveDownload(file: Download): Promise<"saved" | "cancelled" | "started"> {
	const save = hostFeatures().saveFile;
	if (save) {
		const data = typeof file.data === "string" ? file.data : toBase64(new Uint8Array(await file.data.arrayBuffer()));
		return (await save(file.name, data)) ? "saved" : "cancelled";
	}
	const blob = "mimeType" in file ? new Blob([decodeBase64(file.data)], { type: file.mimeType }) : file.data;
	const anchor = document.createElement("a");
	const url = URL.createObjectURL(blob);
	try {
		anchor.href = url;
		anchor.download = file.name;
		document.body.appendChild(anchor);
		anchor.click();
		return "started";
	} finally {
		anchor.remove();
		// Immediate revocation cancels the download in some browsers.
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
	}
}
