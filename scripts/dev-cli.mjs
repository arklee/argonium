import { devEnv } from "./dev-env.mjs";

Object.assign(process.env, devEnv());
await import("../packages/gateway/bin/argonium.mjs");
