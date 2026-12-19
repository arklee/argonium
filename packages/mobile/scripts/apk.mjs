import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { root, staging } from "../../../scripts/build.mjs";

// A standalone phone build, without a connected device, Metro or an Expo account.
if (process.platform === "darwin") {
	process.env.ANDROID_HOME ??= process.env.ANDROID_SDK_ROOT ?? join(homedir(), "Library/Android/sdk");
}
const mobile = join(root, "packages/mobile");
const android = join(mobile, "android");
await $`expo prebuild --platform android --no-clean --no-install`.cwd(mobile);

// Use a local test identity instead of Expo's shared template key. Not for distribution.
const cache = join(staging, "mobile-android");
const key = join(cache, "preview.p12");
if (!existsSync(key)) {
	mkdirSync(cache, { recursive: true, mode: 0o700 });
	await $`keytool -genkeypair -storetype PKCS12 -keystore ${key} -storepass android -alias argonium-preview -dname "CN=Argonium Local Android Test" -keyalg RSA -keysize 3072 -validity 3650`;
}
const gradle = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
const options = [
	"-PreactNativeArchitectures=arm64-v8a,armeabi-v7a",
	`-Pandroid.injected.signing.store.file=${key}`,
	"-Pandroid.injected.signing.store.password=android",
	"-Pandroid.injected.signing.key.alias=argonium-preview",
	"-Pandroid.injected.signing.key.password=android",
];
await $`NODE_ENV=production ${gradle} :app:assembleRelease ${options}`.cwd(android);

const output = join(root, "dist", "argonium-mobile-preview.apk");
mkdirSync(join(root, "dist"), { recursive: true });
copyFileSync(join(android, "app/build/outputs/apk/release/app-release.apk"), output);
console.log("Android test APK:", output);
