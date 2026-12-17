/** The same mark anchors the project rail and an empty conversation. */
export function Mark({ className }: { className: string }) {
	return (
		<svg aria-hidden="true" className={className} viewBox="0 0 40 40" fill="currentColor">
			<path d="M4 30.7 16.3 6.4a4.15 4.15 0 0 1 7.4 0L36 30.7c1 2-.3 4.3-2.6 4.3H29L20 16.1 11 35H6.6c-2.3 0-3.6-2.3-2.6-4.3Z" />
			<path d="m20 23.5 5.4 11.4H14.6Z" opacity=".6" />
		</svg>
	);
}
