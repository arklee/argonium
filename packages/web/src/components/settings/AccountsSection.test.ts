import type { AuthFlow, ProviderInfo } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { isProviderShown, type ProviderTree } from "./AccountsSection";

function makeProvider(overrides: Partial<ProviderInfo> = {}): ProviderInfo {
	return {
		id: "anthropic",
		name: "Anthropic",
		origin: "builtin",
		auth: { configured: false },
		methods: [
			{ type: "oauth", name: "Claude Pro/Max" },
			{ type: "api_key", name: "API Key" },
		],
		modelCount: 0,
		...overrides,
	};
}

function makeTree(baseOverrides: Partial<ProviderInfo> = {}, accounts: ProviderInfo[] = []): ProviderTree {
	return { base: makeProvider(baseOverrides), accounts };
}

function makeFlow(overrides: Partial<AuthFlow> = {}): AuthFlow {
	return {
		flowId: "flow-1",
		providerId: "anthropic",
		providerName: "Anthropic",
		type: "oauth",
		status: "running",
		events: [],
		startedAt: 1000,
		...overrides,
	};
}

describe("isProviderShown", () => {
	it("hides an unconfigured provider with no active flow", () => {
		expect(isProviderShown(makeTree(), {})).toBe(false);
	});

	it("shows a provider with a running or failed flow, but not a cancelled flow alone", () => {
		const tree = makeTree();
		expect(isProviderShown(tree, { "flow-1": makeFlow({ status: "running" }) })).toBe(true);
		expect(isProviderShown(tree, { "flow-1": makeFlow({ status: "failed" }) })).toBe(true);
		expect(isProviderShown(tree, { "flow-1": makeFlow({ status: "cancelled" }) })).toBe(false);
	});

	it("shows signed-in, custom, endpoint-overridden, and multi-account providers", () => {
		expect(isProviderShown(makeTree({ auth: { configured: true } }), {})).toBe(true);
		expect(isProviderShown(makeTree({ origin: "custom" }), {})).toBe(true);
		expect(isProviderShown(makeTree({ config: { baseUrl: "https://example.com" } }), {})).toBe(true);
		expect(
			isProviderShown(makeTree({}, [makeProvider({ id: "anthropic@abc123", baseProvider: "anthropic" })]), {}),
		).toBe(true);
	});
});
