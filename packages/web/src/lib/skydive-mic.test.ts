import { expect, it, vi } from "vitest";
import { audioHealth } from "./skydive-mic";

const live = { kind: "audio", enabled: true, readyState: "live" };
const outbound = { type: "outbound-rtp", kind: "audio", bytesSent: 12 };

function fixture(...stats: unknown[]) {
	const getStats = vi.fn(async () => stats);
	const sender = { track: { ...live }, getStats } as unknown as RTCRtpSender;
	return { sender, getStats };
}

it("sums only outgoing audio RTP bytes, including legacy mediaType reports", async () => {
	const { sender } = fixture(
		outbound,
		{ type: "outbound-rtp", mediaType: "audio", bytesSent: 5 },
		{ ...outbound, kind: "video" },
		{ ...outbound, type: "remote-outbound-rtp" },
		{ ...outbound, type: "transport" },
	);
	expect(await audioHealth(sender)).toBe(17);
});

it("distinguishes zero from unavailable or invalid counters", async () => {
	const { sender, getStats } = fixture({ ...outbound, bytesSent: 0 });
	expect(await audioHealth(sender)).toBe(0);
	getStats.mockResolvedValueOnce([]);
	expect(await audioHealth(sender)).toBeUndefined();
	getStats.mockResolvedValueOnce([undefined, -1, NaN, Infinity, "1"].map((bytesSent) => ({ ...outbound, bytesSent })));
	expect(await audioHealth(sender)).toBeUndefined();
	getStats.mockRejectedValueOnce(new Error("closed"));
	expect(await audioHealth(sender)).toBeUndefined();
});

it("does not query a detached, disabled, ended or non-audio track", async () => {
	const { sender, getStats } = fixture(outbound);
	for (const track of [
		null,
		{ ...live, enabled: false },
		{ ...live, readyState: "ended" },
		{ ...live, kind: "video" },
	]) {
		Object.assign(sender, { track });
		expect(await audioHealth(sender)).toBeUndefined();
	}
	expect(getStats).not.toHaveBeenCalled();
});

it("discards a sample if the mic was replaced during getStats", async () => {
	const { sender } = fixture(outbound);
	const pending = audioHealth(sender);
	Object.assign(sender, { track: { ...live } });
	expect(await pending).toBeUndefined();
});
