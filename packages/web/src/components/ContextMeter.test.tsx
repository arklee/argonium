import { createEmptySessionState } from "@argonium/shared";
import i18n from "i18next";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "@/i18n";
import { ContextMeter, ContextMeterPanel } from "./ContextMeter";

vi.mock("@/components/ui/dropdown-menu", async () => {
	const React = await import("react");
	const OpenContext = React.createContext(false);
	return {
		DropdownMenu: ({ open = false, children }: { open?: boolean; children: ReactNode }) => (
			<OpenContext.Provider value={open}>{children}</OpenContext.Provider>
		),
		DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
		DropdownMenuContent: ({ children }: { children: ReactNode }) => {
			const open = React.useContext(OpenContext);
			return open ? <div>{children}</div> : null;
		},
		DropdownMenuItem: ({
			children,
			disabled,
			onSelect,
			className,
		}: {
			children: ReactNode;
			disabled?: boolean;
			onSelect?: () => void;
			className?: string;
		}) => (
			<button type="button" disabled={disabled} onClick={onSelect} className={className}>
				{children}
			</button>
		),
	};
});

const zeroUsage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	costTotal: 0,
};

describe("ContextMeter", () => {
	const initialPreference = getLanguagePreference();

	beforeAll(async () => {
		await i18n.changeLanguage("en");
	});

	afterEach(async () => {
		await setLanguagePreference(initialPreference);
	});

	it("renders the comparative turn/session table and narrow currency formatting", () => {
		const session = createEmptySessionState({ sessionId: "s1", cwd: "/repo" });
		session.items = [{ kind: "user", id: "u1", text: "hi", imageCount: 0, timestamp: 1 }];
		const html = renderToStaticMarkup(
			<ContextMeterPanel
				session={session}
				tokens={170_000}
				percent={62.6}
				contextWindow={272_000}
				turn={{
					input: 3_000,
					output: 756,
					cacheRead: 334_930,
					cacheWrite: 0,
					totalTokens: 338_686,
					costTotal: 0.178,
				}}
				sessionTotal={{
					input: 150_000,
					output: 34_566,
					cacheRead: 7_539_731,
					cacheWrite: 0,
					totalTokens: 7_724_297,
					costTotal: 5.728,
				}}
				hasLedger
				details
			/>,
		);

		expect(html).toContain("62.6%");
		expect(html).toContain("170K / 272K");
		expect(html).toContain("102K");
		expect(html).toContain("This turn");
		expect(html).toContain("Session");
		expect(html).toContain("338K");
		expect(html).toContain("7.7M");
		expect(html).toContain("756");
		expect(html).toContain("35K");
		expect(html).toContain("99%");
		expect(html).toContain("98%");
		expect(html).toContain("$0.178");
		expect(html).toContain("$5.728");
		expect(html).not.toContain("US$");
		expect(html).toContain("View context breakdown");
		expect(html).toContain("Compact now");
	});

	it("shows unknown usage state and running compaction hint", () => {
		const session = createEmptySessionState({ sessionId: "s2", cwd: "/repo" });
		session.status = "running";
		const html = renderToStaticMarkup(
			<ContextMeterPanel
				session={session}
				tokens={null}
				percent={null}
				contextWindow={200_000}
				turn={zeroUsage}
				sessionTotal={zeroUsage}
			/>,
		);

		expect(html).toContain("unknown until the next reply");
		expect(html).toContain("Stops the current turn first");
		expect(html).not.toContain("View context breakdown");
	});

	it("keeps the trigger quiet below 60% and shows percentage from 60%", () => {
		const quiet = createEmptySessionState({ sessionId: "s3", cwd: "/repo" });
		quiet.contextUsage = { tokens: 50_000, contextWindow: 200_000, percent: 25 };
		const quietHtml = renderToStaticMarkup(<ContextMeter session={quiet} />);
		expect(quietHtml).not.toContain(">25%<");
		expect(quietHtml).toContain("text-foreground/70");

		const filling = createEmptySessionState({ sessionId: "s4", cwd: "/repo" });
		filling.contextUsage = { tokens: 125_200, contextWindow: 200_000, percent: 62.6 };
		const fillingHtml = renderToStaticMarkup(<ContextMeter session={filling} />);
		expect(fillingHtml).toContain(">62.6%<");
		expect(fillingHtml).toContain("text-orange-600");

		filling.contextUsage = { tokens: 170_000, contextWindow: 200_000, percent: 85 };
		expect(renderToStaticMarkup(<ContextMeter session={filling} />)).toContain("text-red-600");
	});
});
