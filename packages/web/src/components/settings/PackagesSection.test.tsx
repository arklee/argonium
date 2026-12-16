import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vitest";
import "@/i18n";
import { OperationCard, PackageNotice, type Packages } from "./PackagesSection";

beforeAll(async () => {
	await i18n.changeLanguage("en");
});

const packages: Packages = { supported: true, busy: false, change: vi.fn(), refresh: vi.fn() };

it("distinguishes unsupported backends from pending and failed status requests", () => {
	expect(renderToStaticMarkup(<PackageNotice packages={{ ...packages, supported: false }} />)).toContain(
		"does not support",
	);
	expect(renderToStaticMarkup(<PackageNotice packages={packages} />)).toContain("Checking installed packages");
	const failure = renderToStaticMarkup(<PackageNotice packages={{ ...packages, loadError: "offline" }} />);
	expect(failure).toContain("offline");
	expect(failure).toContain("Retry");
});

it("shows a terminal failure rather than a stale reload progress label", () => {
	const html = renderToStaticMarkup(
		<OperationCard
			operation={{
				id: "1",
				source: "npm:example",
				action: "install",
				state: "failed",
				phase: "reload",
				messages: [],
				error: "offline",
			}}
		/>,
	);
	expect(html).toContain("Install failed");
	expect(html).toContain("offline");
});
