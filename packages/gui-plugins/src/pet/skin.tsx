import { useId } from "react";
import type { PetState } from "./package/index.ts";

// Inline only the built-in artwork: it inherits the same tokens in the settings preview,
// the app and the mirrored desktop document. Imported SVGs stay isolated in <img>.
export function Argon({
	state,
	width,
	height,
	className,
}: {
	state: PetState;
	width: number;
	height: number;
	className?: string;
}) {
	const gradient = useId();
	const sleeping = state === "sleep";
	const happy = state === "done" || state === "poke";
	const alert = state === "attention";
	const error = state === "error";
	return (
		<svg aria-hidden="true" viewBox="0 0 96 96" width={width} height={height} className={className}>
			<defs>
				<radialGradient id={gradient} cx="35%" cy="22%" r="80%">
					<stop stopColor="color-mix(in oklab, var(--primary), white 25%)" />
					<stop offset=".65" stopColor="var(--primary)" />
					<stop offset="1" stopColor="color-mix(in oklab, var(--primary), black 16%)" />
				</radialGradient>
			</defs>
			<ellipse cx="48" cy="85" rx="17" ry="2.5" fill="var(--foreground)" opacity=".12" />
			{state === "working" && (
				<g className="origin-center motion-safe:animate-spin [animation-duration:2.5s]">
					<circle cx="48" cy="48" r="36" fill="none" stroke="var(--primary)" strokeOpacity=".24" />
					<circle cx="12" cy="48" r="3.5" fill="var(--primary)" />
					<circle cx="84" cy="48" r="2.5" fill="var(--primary)" />
				</g>
			)}
			<g className={sleeping ? undefined : "argon-float"}>
				<circle
					cx="48"
					cy="48"
					r="28"
					fill={`url(#${gradient})`}
					stroke="var(--primary-foreground)"
					strokeOpacity=".4"
				/>
				<path d="M31 33Q35 28 42 27" fill="none" stroke="white" opacity=".32" strokeWidth="2.5" strokeLinecap="round" />
				<g fill="none" stroke="var(--primary-foreground)" strokeLinecap="round" strokeWidth="2.5">
					{sleeping || happy ? (
						<path d={sleeping ? "M34 49q4 4 8 0m12 0q4 4 8 0" : "M34 47q4-7 8 0m12 0q4-7 8 0"} />
					) : (
						<path className="argon-blink" strokeWidth="5" d="M38 43v6m20-6v6" />
					)}
					{alert || state === "drag" ? (
						<circle cx="48" cy="58" r="2.5" />
					) : (
						<path d={error ? "M43 60q5-6 10 0" : sleeping ? "M46 59h4" : "M43 57q5 5 10 0"} />
					)}
				</g>
				{sleeping && <path d="M69 22h7l-7 8h7m2-17h6l-6 6h6" fill="none" stroke="var(--foreground)" strokeWidth="2" />}
				{happy && (
					<path fill="var(--primary)" d="M20 13l2 7 7 2-7 2-2 7-2-7-7-2 7-2zm56 47 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />
				)}
				{(alert || error) && (
					<g>
						<circle cx="22" cy="27" r="9" className={error ? "fill-destructive" : "fill-amber-400"} />
						<path d="M22 22v5m0 4v.1" stroke={error ? "white" : "#451a03"} strokeWidth="2.5" strokeLinecap="round" />
					</g>
				)}
			</g>
			<style>{`
				@media (prefers-reduced-motion: no-preference) {
					.argon-float { animation: argon-float 4s ease-in-out infinite }
					.argon-blink { transform-origin: 48px 46px; animation: argon-blink 5s infinite }
				}
				@keyframes argon-float { 50% { transform: translateY(-3px) } }
				@keyframes argon-blink { 0%,94%,100% { transform: scaleY(1) } 97% { transform: scaleY(.08) } }
			`}</style>
		</svg>
	);
}
