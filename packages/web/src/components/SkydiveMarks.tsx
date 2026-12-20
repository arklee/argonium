import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Mark } from "@/lib/skydive-commands";

// Only local styles and plain text cross the desktop overlay boundary.
function Marks({ marks }: { marks: Mark[] }) {
	return (
		<div aria-hidden style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
			<svg
				width="100%"
				height="100%"
				viewBox="0 0 1000 1000"
				preserveAspectRatio="none"
				fill="none"
				stroke="#17e5ca"
				strokeWidth={3}
				style={{ filter: "drop-shadow(0 1px 2px #062b3d)" }}
			>
				<title>Skydive</title>
				{marks.map((m) => {
					if (m.kind === "label") return null;
					if (m.kind === "target")
						return (
							<circle
								key={m.id}
								cx={1000 * m.at.x}
								cy={1000 * m.at.y}
								r={10}
								stroke="#ff972e"
								vectorEffect="non-scaling-stroke"
							/>
						);
					const x = m.from.x * 1000;
					const y = m.from.y * 1000;
					const endX = m.to.x * 1000;
					const endY = m.to.y * 1000;
					return m.kind === "box" ? (
						<rect
							key={m.id}
							vectorEffect="non-scaling-stroke"
							x={Math.min(x, endX)}
							y={Math.min(y, endY)}
							width={Math.abs(x - endX)}
							height={Math.abs(y - endY)}
						/>
					) : (
						<line key={m.id} vectorEffect="non-scaling-stroke" x1={x} y1={y} x2={endX} y2={endY} />
					);
				})}
			</svg>
			{marks.map(
				(m) =>
					m.kind === "label" && (
						<span
							key={m.id}
							style={{
								position: "absolute",
								left: `${100 * m.at.x}%`,
								top: `${100 * m.at.y}%`,
								transform: `translate(${m.at.x > 0.5 ? "-100%" : "0"}, ${m.at.y > 0.5 ? "-100%" : "0"})`,
								width: "max-content",
								maxWidth: "min(46%, 340px)",
								background: "#062b3df5",
								color: "white",
								font: "500 14px/1.4 system-ui",
								overflowWrap: "anywhere",
								borderRadius: 8,
								padding: "6px 10px",
							}}
						>
							<b style={{ color: "#17e5ca" }}>Skydive · </b>
							<bdi>{m.text}</bdi>
						</span>
					),
			)}
		</div>
	);
}

export function SkydiveMarks({ marks, stream, popup }: { marks: Mark[]; stream: MediaStream; popup?: Window }) {
	const video = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const node = video.current;
		if (!node) return;
		node.srcObject = stream;
		return () => {
			node.srcObject = null;
		};
	}, [stream]);
	if (popup) return createPortal(<Marks marks={marks} />, popup.document.body);
	return (
		<div className="relative overflow-hidden rounded-lg bg-black">
			<video ref={video} autoPlay muted playsInline className="block w-full" />
			<Marks marks={marks} />
		</div>
	);
}
