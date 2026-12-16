import { expect, it } from "vitest";
import { protocolMismatch } from "../src/version-negotiation.ts";

it.each([
	[
		{ min: 2, version: 2 },
		{ min: 2, version: 2 },
	],
	[
		{ min: 2, version: 3 },
		{ min: 1, version: 2 },
	],
	[
		{ min: 1, version: 2 },
		{ min: 2, version: 3 },
	],
])("accepts overlapping inclusive ranges %j and %j", (backend, client) => {
	expect(protocolMismatch(backend, client)).toBeUndefined();
});
it.each([
	[{ min: 2, version: 2 }, { min: 3, version: 4 }, "backend"],
	[{ min: 2, version: 3 }, { min: 1, version: 1 }, "client"],
])("identifies the older peer", (backend, client, upgrade) => {
	expect(protocolMismatch(backend, client)).toEqual({ backend, client, upgrade });
});
