/** Private, versioned contracts. The public Argonium protocol stays on the gateway. */
import type { GlobalEvent, ProtocolError, ServerFrame } from "@argonium/shared";
import { hostKind, method, obj, oneOf, remote, str } from "@earendil-works/chord";

export const GatewayHost = hostKind("argonium.gateway");
export const WorkerHost = hostKind("argonium.worker");

// Preserve JSON semantics (including omitted optional properties) of the existing method payloads.
// The gateway supplies the connection id independently of any client-provided params.
export const Execution = remote("argonium.execution", {
	version: 2,
	params: {},
	hostAddress: () => WorkerHost(),
	methods: {
		initialize: method(obj({ config: str(), users: str() }), str()),
		connectClient: method(str()),
		disconnectClient: method(str()),
		updateUsers: method(str()),
		projectTarget: method(obj({ cwd: str(), userId: str(), fallback: str() }), oneOf("denied", "primary", "any")),
		temporaryTrust: method(undefined, str()),
		refresh: method(str()),
		request: method(obj({ connection: str(), name: str(), params: str() }), str()),
		shutdown: method(),
	},
});

// Events in the public protocol include ordered session deltas and terminal output. Use reliable
// method calls for these, since Chord's transient event subscriptions may drop under pressure.
export const Delivery = remote("argonium.delivery", {
	version: 2,
	params: {},
	hostAddress: () => GatewayHost(),
	methods: { deliver: method(str()) },
});

export type Push =
	{ fallback: string } | { turnEnded: string } | { global: GlobalEvent } | { recipients: string[]; frame: ServerFrame };
export type Response = { ok: true; value: unknown } | { ok: false; error: ProtocolError; internal?: boolean };
