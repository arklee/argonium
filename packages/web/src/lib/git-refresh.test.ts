import type { AgentClient, GitStatus, GlobalEvent } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { commitListing, GitRefreshPaused, gitQueue, logRefresh, watchGit } from "./git-refresh";

it("bounds Git reads across repositories, merges queued reads and trails mutable invalidations once", async () => {
	let active = 0,
		peak = 0;
	const calls: string[] = [];
	const request = gitQueue({
		request: (async (_: string, { repoRoot }: { repoRoot: string }) => {
			calls.push(repoRoot);
			peak = Math.max(peak, ++active);
			await Promise.resolve();
			active--;
			return { root: repoRoot, files: [] };
		}) as AgentClient["request"],
	});
	const runs = Array.from({ length: 10 }, (_, i) => request("git.status", { repoRoot: String(i) }));
	expect(request("git.status", { repoRoot: "9" })).toBe(runs[9]);
	const trailing = request("git.status", { repoRoot: "0" });
	expect(trailing).not.toBe(runs[0]);
	expect(request("git.status", { repoRoot: "0" })).toBe(trailing);
	await Promise.all([...runs, trailing]);
	expect(peak).toBe(4);
	expect(calls).toHaveLength(11);
	expect(calls.filter((c) => c === "0")).toHaveLength(2);
});

it("uses manifests only when advertised, shares immutable reads and keeps per-path requests distinct", async () => {
	const calls = vi.fn(async () => ({ hash: "aaaa", files: [], diffs: [] }));
	const request = gitQueue({ request: calls as unknown as AgentClient["request"] });
	const params = { repoRoot: "/repo", hash: "aaaa" };
	const listing = commitListing(request, params, true);
	expect(request("git.commitFiles", { hash: params.hash, repoRoot: params.repoRoot })).toBe(listing);
	await listing;
	expect(calls).toHaveBeenCalledExactlyOnceWith("git.commitFiles", params);
	await commitListing(request, params, false);
	expect(calls).toHaveBeenLastCalledWith("git.commitDiff", params);
	await Promise.all(["a", "b"].map((path) => request("git.commitDiff", { ...params, path })));
	expect(calls).toHaveBeenCalledTimes(4);
});

it("does not start a queued poll after the panel is hidden", async () => {
	let visible = true;
	const calls = vi.fn(async () => ({ files: [] }));
	const request = gitQueue(
		{ request: calls as unknown as AgentClient["request"] },
		() => true,
		() => visible,
	);
	const tasks = Array.from({ length: 5 }, (_, i) => request("git.status", { repoRoot: String(i) }));
	visible = false;
	await expect(Promise.all(tasks)).rejects.toBeInstanceOf(GitRefreshPaused);
	expect(calls).toHaveBeenCalledTimes(4);
	visible = true;
	await request("git.status", { repoRoot: "4" });
	expect(calls).toHaveBeenCalledTimes(5);
});

it("does not dispatch queued requests through a reconnected client", async () => {
	let connected = true;
	const calls = vi.fn(async () => ({ files: [] }));
	const request = gitQueue({ request: calls as unknown as AgentClient["request"] }, () => connected);
	const tasks = Array.from({ length: 5 }, (_, i) => request("git.status", { repoRoot: String(i) }));
	connected = false;
	await expect(Promise.all(tasks)).rejects.toThrow("Disconnected");
	expect(calls).toHaveBeenCalledTimes(4);
});

it("drops status results from a previous connection before they can trigger a log read", async () => {
	let connected = true;
	const calls = vi.fn(async () => ({ root: "/repo", files: [] }));
	const request = gitQueue({ request: calls as unknown as AgentClient["request"] }, () => connected);
	const followUp = vi.fn();
	const refresh = request("git.status", { repoRoot: "/repo" }).then(followUp);
	expect(calls).toHaveBeenCalledOnce();
	connected = false;
	await expect(refresh).rejects.toBeInstanceOf(GitRefreshPaused);
	expect(followUp).not.toHaveBeenCalled();
	await expect(request("git.log", { repoRoot: "/repo" })).rejects.toBeInstanceOf(GitRefreshPaused);
	expect(calls).toHaveBeenCalledOnce();
});

it("refreshes status and open work diffs every 10s, skips hidden reads, and remembers same-HEAD invalidations", () => {
	vi.useFakeTimers();
	const visibility = Object.assign(new EventTarget(), { hidden: false });
	let emit!: (event: GlobalEvent) => void;
	const off = vi.fn();
	const refresh = vi.fn();
	const stop = watchGit(
		{
			onGlobalEvent(fn) {
				emit = fn;
				return off;
			},
		},
		"/repo",
		refresh,
		visibility,
	);
	try {
		emit({ type: "git_changed", repoRoot: "/other" });
		vi.advanceTimersByTime(20_000);
		expect(refresh.mock.calls).toEqual([[false], [false], [false]]);
		visibility.hidden = true;
		emit({ type: "git_changed", repoRoot: "/repo" });
		vi.advanceTimersByTime(60_000);
		expect(refresh).toHaveBeenCalledTimes(3);
		visibility.hidden = false;
		visibility.dispatchEvent(new Event("visibilitychange"));
		expect(refresh).toHaveBeenLastCalledWith(true);
		stop();
		vi.advanceTimersByTime(20_000);
		expect(refresh).toHaveBeenCalledTimes(4);
		expect(off).toHaveBeenCalledOnce();
	} finally {
		vi.useRealTimers();
	}
});

it("does not poll logs on ordinary status changes, but tracks HEAD, branch, upstream, refs and the 60s fallback", () => {
	const log = logRefresh();
	const status: GitStatus = { root: "/repo", head: "a", files: [] };
	log.update(status);
	expect(log.due(0)).toBe(true);
	log.update({ ...status, files: [{ path: "a", unstaged: "modified" }] });
	expect(log.due(59_999)).toBe(false);
	expect(log.due(60_000)).toBe(true);
	for (const patch of [{ head: "b" }, { branch: "topic" }, { upstream: "origin/topic" }, { behind: 1 }]) {
		Object.assign(status, patch);
		log.update(status);
		expect(log.due(60_001)).toBe(true);
		expect(log.due(60_002)).toBe(false);
	}
	log.invalidate();
	log.update(status);
	expect(log.due(60_003)).toBe(true);
});
