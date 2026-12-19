import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { animateFold } from "@/lib/fold-motion";

/** Commit the height just once, retaining the contents only until the exit finishes. */
export function Collapse({
	open,
	className,
	children,
	moveRows = false,
}: {
	open: boolean;
	className?: string;
	children: ReactNode | (() => ReactNode);
	moveRows?: boolean;
}) {
	const [mounted, setMounted] = useState(open);
	const target = useRef(open);
	const motion = useRef<ReturnType<typeof animateFold>>(undefined);
	const ref = useRef<HTMLDivElement>(null);
	if (open && !mounted) setMounted(true);

	useLayoutEffect(() => {
		if (!mounted) return;
		return () => {
			motion.current?.cancel();
			motion.current = undefined;
		};
	}, [mounted]);

	useLayoutEffect(() => {
		if (!ref.current) return;
		if (target.current === open) {
			// A hidden React Activity can restore this mounted subtree mid-exit.
			if (!open && !motion.current) setMounted(false);
			return;
		}
		target.current = open;
		if (motion.current) return motion.current.reverse();
		const finish = () => {
			if (!target.current) {
				setMounted(false);
				return;
			}
			motion.current?.cancel();
			motion.current = undefined;
		};
		motion.current = animateFold(ref.current, open, moveRows, finish);
		if (!motion.current) finish();
	}, [open, moveRows]);

	if (!mounted) return null;
	return (
		<div ref={ref} inert={!open} className="flow-root min-w-0">
			<div className={className}>{typeof children === "function" ? children() : children}</div>
		</div>
	);
}
