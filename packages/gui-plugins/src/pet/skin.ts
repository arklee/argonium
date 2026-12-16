/**
 * The default pet: a small glowing argon cloud (D59). One self-contained animated SVG per state, shown
 * through <img>, which is the same path a user skin takes (one image per state).
 */

export const moods = ["idle", "sleep", "working", "attention", "done", "error"] as const;
export type Mood = (typeof moods)[number];

export interface Skin {
	id: string;
	name: string;
	/** Natural size of every frame, in CSS pixels at 100%. */
	size: { width: number; height: number };
	states: Partial<Record<Mood, string>> & { idle: string };
}

type Palette = { light: string; mid: string; deep: string; glow: string; ink: string };
const violet: Palette = { light: "#f5f3ff", mid: "#c4b5fd", deep: "#7c3aed", glow: "#a78bfa", ink: "#2e1065" };
const dim: Palette = { light: "#eef2ff", mid: "#a5b4fc", deep: "#4f46e5", glow: "#818cf8", ink: "#1e1b4b" };
const flushed: Palette = { light: "#fff1f2", mid: "#f9a8d4", deep: "#be185d", glow: "#fb7185", ink: "#4c0519" };

// Shared timing. Everything animates around the body's centre (64, 70) in a 128×128 box.
const css = `
.float{animation:float 3s ease-in-out infinite}
.shadow{transform-origin:64px 118px;animation:shadow 3s ease-in-out infinite}
.blink{transform-origin:64px 68px;animation:blink 5s infinite}
.pulse{transform-origin:64px 70px;animation:pulse 3s ease-in-out infinite}
@keyframes float{50%{transform:translateY(-5px)}}
@keyframes shadow{50%{transform:scale(.82);opacity:.55}}
@keyframes blink{0%,93%,100%{transform:scaleY(1)}96%{transform:scaleY(.08)}}
@keyframes pulse{50%{transform:scale(1.08);opacity:.75}}
`;

function frame(p: Palette, body: string, extra = "", style = "") {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<radialGradient id="b" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="${p.light}"/><stop offset=".45" stop-color="${p.mid}"/><stop offset="1" stop-color="${p.deep}"/></radialGradient>
<radialGradient id="g"><stop offset=".45" stop-color="${p.glow}" stop-opacity=".55"/><stop offset="1" stop-color="${p.glow}" stop-opacity="0"/></radialGradient>
</defs>
<style>${css}${style}</style>
<ellipse class="shadow" cx="64" cy="118" rx="24" ry="4.5" fill="${p.ink}" opacity=".22"/>
${extra}
${body}
</svg>`;
}

/** The round body with its highlight; `face` and `hands` are drawn on top. */
function blob(p: Palette, face: string, hands: string, glowClass = "pulse") {
	return `<circle class="${glowClass}" cx="64" cy="70" r="54" fill="url(#g)"/>
${hands}
<circle cx="64" cy="70" r="34" fill="url(#b)"/>
<ellipse cx="51" cy="55" rx="10" ry="5.5" fill="#fff" opacity=".55" transform="rotate(-32 51 55)"/>
<ellipse cx="44" cy="81" rx="5" ry="3" fill="#f472b6" opacity=".35"/>
<ellipse cx="84" cy="81" rx="5" ry="3" fill="#f472b6" opacity=".35"/>
${face.replaceAll("INK", p.ink)}`;
}

const hand = (x: number, y: number, fill = "url(#b)") => `<circle cx="${x}" cy="${y}" r="6.5" fill="${fill}"/>`;
const restingHands = hand(31, 82) + hand(97, 82);
const openEyes = `<g class="blink"><ellipse cx="52" cy="68" rx="4.6" ry="6.2" fill="INK"/><ellipse cx="76" cy="68" rx="4.6" ry="6.2" fill="INK"/>
<circle cx="53.8" cy="65.6" r="1.7" fill="#fff"/><circle cx="77.8" cy="65.6" r="1.7" fill="#fff"/></g>`;
const smile = `<path d="M58 81 Q64 86.5 70 81" fill="none" stroke="INK" stroke-width="2.4" stroke-linecap="round"/>`;

const idle = frame(violet, `<g class="float">${blob(violet, openEyes + smile, restingHands)}</g>`);

const sleep = frame(
	dim,
	`<g class="breathe">${blob(
		dim,
		`<path d="M47 69 Q52 73 57 69 M71 69 Q76 73 81 69" fill="none" stroke="INK" stroke-width="2.4" stroke-linecap="round"/>
<ellipse cx="64" cy="83" rx="2.6" ry="2" fill="INK" opacity=".7"/>`,
		restingHands,
		"",
	)}</g>`,
	`<g fill="${dim.deep}" font-family="ui-rounded,system-ui,sans-serif" font-weight="700">
<text class="z z1" x="92" y="40" font-size="13">z</text><text class="z z2" x="92" y="40" font-size="10">z</text><text class="z z3" x="92" y="40" font-size="8">z</text></g>`,
	`.breathe{transform-origin:64px 104px;animation:breathe 4.5s ease-in-out infinite}
@keyframes breathe{50%{transform:scale(1.035,.97)}}
.z{opacity:0;animation:z 4.5s ease-out infinite}.z2{animation-delay:1.5s}.z3{animation-delay:3s}
@keyframes z{0%{opacity:0;transform:translate(0,0)}20%{opacity:.9}100%{opacity:0;transform:translate(14px,-26px)}}`,
);

// Two electrons orbit while it works.
const working = frame(
	violet,
	`<g class="float fast">${blob(
		violet,
		`<g class="blink"><ellipse cx="54" cy="69" rx="4.4" ry="4.6" fill="INK"/><ellipse cx="78" cy="69" rx="4.4" ry="4.6" fill="INK"/>
<circle cx="56" cy="67.4" r="1.5" fill="#fff"/><circle cx="80" cy="67.4" r="1.5" fill="#fff"/></g>
<path d="M60 83 L69 83" stroke="INK" stroke-width="2.4" stroke-linecap="round"/>`,
		restingHands,
		"pulse fast",
	)}</g>`,
	`<circle cx="64" cy="70" r="52" fill="none" stroke="${violet.glow}" stroke-opacity=".5" stroke-width="1.2" stroke-dasharray="3 5"/>`,
	`.fast{animation-duration:1.6s}
.orbit{transform-origin:64px 70px;animation:spin 2.4s linear infinite}.orbit.b{animation-duration:3.6s;animation-direction:reverse}
@keyframes spin{to{transform:rotate(360deg)}}`,
).replace(
	"</svg>",
	`<g class="orbit"><circle cx="64" cy="18" r="4.2" fill="#fde68a"/><circle cx="64" cy="18" r="7" fill="#fde68a" opacity=".3"/></g>
<g class="orbit b"><circle cx="64" cy="122" r="3.4" fill="#a5f3fc"/><circle cx="64" cy="122" r="6" fill="#a5f3fc" opacity=".3"/></g>
</svg>`,
);

// Waves a hand with an exclamation mark: something needs the user.
const attention = frame(
	violet,
	`<g class="hop">${blob(
		violet,
		`${openEyes}<ellipse cx="64" cy="83" rx="4.2" ry="4.8" fill="INK"/>`,
		`${hand(31, 82)}<g class="wave">${hand(100, 46)}</g>`,
		"pulse quick",
	)}</g>`,
	`<g class="bang"><circle cx="104" cy="22" r="11" fill="#fbbf24"/><rect x="102.3" y="14" width="3.4" height="10" rx="1.7" fill="#78350f"/><circle cx="104" cy="28.6" r="1.9" fill="#78350f"/></g>`,
	`.hop{animation:hop .9s ease-in-out infinite}@keyframes hop{50%{transform:translateY(-4px)}}
.quick{animation-duration:.9s}
.wave{transform-origin:94px 66px;animation:wave .45s ease-in-out infinite alternate}@keyframes wave{from{transform:rotate(-14deg)}to{transform:rotate(14deg)}}
.bang{transform-origin:104px 34px;animation:bang .9s ease-in-out infinite}@keyframes bang{50%{transform:scale(1.12) rotate(6deg)}}`,
);

const star = (x: number, y: number, s: number, cls: string) =>
	`<path class="spark ${cls}" transform="translate(${x} ${y}) scale(${s})" d="M0 -8 L2 -2 L8 0 L2 2 L0 8 L-2 2 L-8 0 L-2 -2Z" fill="#fde047"/>`;

// A happy jump with sparkles: finished.
const done = frame(
	violet,
	`<g class="jump">${blob(
		violet,
		`<path d="M47 70 Q52 63 57 70 M71 70 Q76 63 81 70" fill="none" stroke="INK" stroke-width="2.6" stroke-linecap="round"/>
<path d="M56 79 Q64 90 72 79 Z" fill="INK"/><path d="M60 84 Q64 87 68 84" fill="#fb7185"/>`,
		hand(28, 56) + hand(100, 56),
	)}</g>`,
	star(22, 30, 1, "s1") + star(108, 26, 0.8, "s2") + star(112, 72, 0.6, "s3") + star(16, 74, 0.55, "s2"),
	`.jump{transform-origin:64px 104px;animation:jump 1.2s cubic-bezier(.3,0,.3,1) infinite}
@keyframes jump{0%,100%{transform:translateY(0) scale(1.04,.96)}15%{transform:translateY(0) scale(.96,1.04)}45%{transform:translateY(-12px) scale(1)}75%{transform:translateY(0) scale(1.05,.95)}}
.spark{transform-box:fill-box;transform-origin:center;animation:twinkle 1.2s ease-in-out infinite}.s2{animation-delay:.4s}.s3{animation-delay:.8s}
@keyframes twinkle{0%,100%{opacity:0;scale:.4}50%{opacity:1;scale:1}}`,
);

// Flushed, droopy and sweating: something went wrong.
const error = frame(
	flushed,
	`<g class="droop">${blob(
		flushed,
		`<path d="M45 64 L56 59.5 M83 64 L72 59.5" stroke="INK" stroke-width="2.2" stroke-linecap="round"/>
<ellipse cx="52" cy="70" rx="4.4" ry="5.4" fill="INK"/><ellipse cx="76" cy="70" rx="4.4" ry="5.4" fill="INK"/>
<path d="M57 87 Q64 81 71 87" fill="none" stroke="INK" stroke-width="2.4" stroke-linecap="round"/>`,
		hand(33, 86) + hand(95, 86),
		"",
	)}</g>`,
	"",
	`.droop{transform-origin:64px 104px;animation:shake 2.4s ease-in-out infinite}
@keyframes shake{0%,70%,100%{transform:translateY(2px) scale(1,.97)}76%{transform:translate(-2px,2px) scale(1,.97)}82%{transform:translate(2px,2px) scale(1,.97)}88%{transform:translate(-1px,2px) scale(1,.97)}}
.drop{animation:drop 2.4s ease-in infinite}@keyframes drop{0%{opacity:0;transform:translateY(-3px)}15%{opacity:.9}80%{opacity:.9;transform:translateY(8px)}100%{opacity:0;transform:translateY(10px)}}`,
).replace(
	"</svg>",
	`<path class="drop" d="M94 44 C94 44 88 52 88 56 A6 6 0 0 0 100 56 C100 52 94 44 94 44Z" fill="#7dd3fc" stroke="#0369a1" stroke-opacity=".3"/>
</svg>`,
);

const url = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\n/g, ""))}`;

export const defaultSkin: Skin = {
	id: "argon",
	name: "Argon",
	size: { width: 128, height: 128 },
	states: {
		idle: url(idle),
		sleep: url(sleep),
		working: url(working),
		attention: url(attention),
		done: url(done),
		error: url(error),
	},
};
