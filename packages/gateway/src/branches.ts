/**
 * Branches of one session. Editing a user message moves the session onto a fork of its conversation that ends just
 * before that message; the conversation it left stays in storage as another branch. A branch is known by where it
 * left its parent: the ordinal of the edited user message (0 for the first user message of the transcript).
 *
 * Two branches show the same user message at ordinal `n` when they part ways after `n`; where they part is the
 * smallest `at` on the path between them in the tree of forks.
 */

import type { BranchPoint } from "@argonium/shared";

export interface Branch {
	conversationId: number | string;
	/** The branch it was forked from; the session's first conversation when it is not in the list. */
	parent: number | string;
	at: number;
}

const same = (a: number | string, b: number | string) => String(a) === String(b);

/** Ancestors of a conversation, nearest first, each with the ordinal at which the step toward it was forked. */
function lineage(branches: readonly Branch[], id: number | string): { id: number | string; at: number }[] {
	const steps: { id: number | string; at: number }[] = [];
	let current = id;
	for (;;) {
		const branch = branches.find((candidate) => same(candidate.conversationId, current));
		if (!branch) return steps;
		steps.push({ id: branch.parent, at: branch.at });
		current = branch.parent;
	}
}

/** The first user message ordinal at which two conversations differ; Infinity for the same conversation. */
export function partAt(branches: readonly Branch[], a: number | string, b: number | string): number {
	if (same(a, b)) return Number.POSITIVE_INFINITY;
	// The smallest `at` on each side up to the nearest common ancestor.
	const up = (from: number | string) => [{ id: from, at: Number.POSITIVE_INFINITY }, ...lineage(branches, from)];
	const left = up(a);
	const right = up(b);
	let lowest = Number.POSITIVE_INFINITY;
	for (const step of left) {
		lowest = Math.min(lowest, step.at);
		let other = Number.POSITIVE_INFINITY;
		for (const candidate of right) {
			other = Math.min(other, candidate.at);
			if (same(candidate.id, step.id)) return Math.min(lowest, other);
		}
	}
	return Number.POSITIVE_INFINITY;
}

/** Every conversation of the session, oldest first: the first one, then the forks in the order they were made. */
export function conversationsOf(branches: readonly Branch[], current: number | string): (number | string)[] {
	const root = lineage(branches, current).at(-1)?.id ?? branches[0]?.parent ?? current;
	return [root, ...branches.map((branch) => branch.conversationId)];
}

/**
 * The versions of the user message at ordinal `n` that share the current conversation's history before it: one group
 * of conversations per version, oldest first.
 */
export function versionsAt(branches: readonly Branch[], current: number | string, n: number): (number | string)[][] {
	const groups: (number | string)[][] = [];
	for (const id of conversationsOf(branches, current)) {
		if (partAt(branches, current, id) < n) continue;
		const group = groups.find((members) => partAt(branches, members[0]!, id) > n);
		if (group) group.push(id);
		else groups.push([id]);
	}
	return groups;
}

/** `SessionState.userBranches` for a transcript with `userMessages` user messages. */
export function branchPoints(
	branches: readonly Branch[] | undefined,
	current: number | string,
	userMessages: number,
): (BranchPoint | null)[] | undefined {
	if (!branches?.length) return undefined;
	return Array.from({ length: userMessages }, (_, n) => {
		const versions = versionsAt(branches, current, n);
		if (versions.length < 2) return null;
		return { index: versions.findIndex((members) => members.some((id) => same(id, current))), count: versions.length };
	});
}

/** The conversation to show for the previous or next version of user message `n`: that version's newest branch. */
export function neighbour(
	branches: readonly Branch[],
	current: number | string,
	n: number,
	direction: -1 | 1,
): number | string | undefined {
	const versions = versionsAt(branches, current, n);
	const index = versions.findIndex((members) => members.some((id) => same(id, current)));
	return versions[index + direction]?.at(-1);
}
