import { tokenize } from "./highlight-engine";
import type { HighlightRequest } from "./highlight-types";

self.onmessage = async ({ data }: MessageEvent<HighlightRequest>) => {
	const result = await tokenize(data).catch(() => undefined);
	self.postMessage(result);
};
