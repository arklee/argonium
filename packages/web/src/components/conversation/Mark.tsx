/** Monochrome version of public/favicon.svg, cropped for the rail and transcript. */
export function Mark({ className }: { className: string }) {
	return (
		<svg aria-hidden="true" className={className} viewBox="10 10 80 80" fill="currentColor">
			<path opacity=".65" d="M44 28 61 26 74 54H54L46 37Z" />
			<path d="M16 75 39 26Q42.75 18 50 18T61 26L63 30.3Q56 27.4 51 39L34 76Q32 80 28 80H19Q13.65 80 16 75Z" />
			<path d="M41 77 46.6 65Q48 62 51 62H77.75L84 75Q86.35 80 81 80H43Q39.6 80 41 77Z" />
		</svg>
	);
}
