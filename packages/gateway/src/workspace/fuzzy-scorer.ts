// Ported from VS Code src/vs/base/common/fuzzyScorer.ts (MIT, Copyright Microsoft Corporation)

export interface Match {
	start: number;
	end: number;
}
export interface Item {
	label: string;
	description: string;
	path: string;
}
export interface ItemScore {
	score: number;
	labelMatch?: Match[];
	descriptionMatch?: Match[];
}
interface Piece {
	normalized: string;
	normalizedLowercase: string;
	expectContiguousMatch: boolean;
}
export interface Query extends Piece {
	pathNormalized: string;
	containsPathSeparator: boolean;
	values?: Piece[];
}

export function prepareQuery(original: string): Query {
	const piece = (value: string): Piece => {
		const normalized = value
			.replace(/\\/g, "/")
			.replace(/[*\u2026\s"]/g, "")
			.replace(/(?<=.)#$/, "");
		return {
			normalized,
			normalizedLowercase: normalized.toLowerCase(),
			expectContiguousMatch: value.startsWith('"') && value.endsWith('"'),
		};
	};
	const pathNormalized = original.replace(/\\/g, "/");
	const values = original
		.split(" ")
		.map(piece)
		.filter((p) => p.normalized);
	return {
		...piece(original),
		pathNormalized,
		containsPathSeparator: pathNormalized.includes("/"),
		values: values.length > 1 ? values : undefined,
	};
}
const isSep = (c: string | undefined) => c === "/" || c === "\\";
export function scoreFuzzy(target: string, query: string, lower: string, noncontiguous = true): [number, number[]] {
	const n = target.length,
		m = query.length,
		t = target.toLowerCase();
	if (!n || !m || n < m) return [0, []];
	// Cheap subsequence check first: most targets cannot match, so skip the matrix for them (as VS Code does).
	let seen = 0;
	for (let i = 0; i < n && seen < m; i++) if (lower[seen] === t[i] || (isSep(lower[seen]) && isSep(t[i]))) seen++;
	if (seen < m) return [0, []];
	const scores = new Float64Array(n * m),
		matches = new Int32Array(n * m);
	for (let q = 0; q < m; q++)
		for (let i = 0; i < n; i++) {
			const k = q * n + i,
				left = i ? scores[k - 1]! : 0,
				diag = q && i ? scores[k - n - 1]! : 0;
			scores[k] = left;
			if (!(lower[q] === t[i] || (isSep(lower[q]) && isSep(t[i]))) || (q > 0 && !diag)) continue;
			const seq = q && i ? matches[k - n - 1]! : 0;
			let s = 1 + Math.min(seq, 3) * 6 + Math.max(0, seq - 3) * 3 + (query[q] === target[i] ? 1 : 0);
			if (!i) s += 8;
			else if (isSep(target[i - 1])) s += 5;
			else if ("_-. '\":".includes(target[i - 1]!)) s += 4;
			else if (!seq && target.charCodeAt(i) >= 65 && target.charCodeAt(i) <= 90) s += 2;
			if (diag + s >= left && (noncontiguous || q > 0 || t.startsWith(lower, i))) {
				scores[k] = diag + s;
				matches[k] = seq + 1;
			}
		}
	const positions: number[] = [];
	let q = m - 1,
		i = n - 1;
	while (q >= 0 && i >= 0) {
		if (!matches[q * n + i]) i--;
		else {
			positions.push(i);
			q--;
			i--;
		}
	}
	return [scores[n * m - 1]!, positions.reverse()];
}
function ranges(positions: number[]): Match[] {
	const out: Match[] = [];
	for (const p of positions) {
		const last = out.at(-1);
		if (last && p <= last.end) last.end = Math.max(last.end, p + 1);
		else out.push({ start: p, end: p + 1 });
	}
	return out;
}
function merge(matches: Match[]): Match[] {
	const out: Match[] = [];
	for (const m of matches.sort((a, b) => a.start - b.start)) {
		const last = out.at(-1);
		if (last && m.start <= last.end) last.end = Math.max(last.end, m.end);
		else out.push({ ...m });
	}
	return out;
}
export function scoreItemFuzzy(item: Item, query: Query): ItemScore {
	const { label, description, path } = item;
	if (!label || !query.normalized) return { score: 0 };
	if (query.pathNormalized === path)
		return {
			score: 1 << 18,
			labelMatch: [{ start: 0, end: label.length }],
			descriptionMatch: description ? [{ start: 0, end: description.length }] : [],
		};
	const single = (p: Piece): ItemScore => {
		if (!query.containsPathSeparator || !description) {
			const [s, pos] = scoreFuzzy(label, p.normalized, p.normalizedLowercase, !p.expectContiguousMatch);
			if (s) {
				const prefix = label.toLowerCase().startsWith(p.normalizedLowercase);
				return {
					score: (prefix ? (1 << 17) + Math.round((p.normalized.length / label.length) * 100) : 1 << 16) + s,
					labelMatch: prefix ? [{ start: 0, end: p.normalized.length }] : ranges(pos),
				};
			}
		}
		if (description) {
			const offset = description.length + 1;
			const [s, pos] = scoreFuzzy(
				`${description}/${label}`,
				p.normalized,
				p.normalizedLowercase,
				!p.expectContiguousMatch,
			);
			if (s)
				return {
					score: s,
					labelMatch: ranges(pos.filter((i) => i >= offset).map((i) => i - offset)),
					descriptionMatch: ranges(pos.filter((i) => i < description.length)),
				};
		}
		return { score: 0 };
	};
	if (!query.values) return single(query);
	let score = 0;
	const labels: Match[] = [],
		dirs: Match[] = [];
	for (const p of query.values) {
		const result = single(p);
		if (!result.score) return { score: 0 };
		score += result.score;
		labels.push(...(result.labelMatch ?? []));
		dirs.push(...(result.descriptionMatch ?? []));
	}
	return { score, labelMatch: merge(labels), descriptionMatch: merge(dirs) };
}
function distance(matches?: Match[]): number {
	return matches?.length ? matches.at(-1)!.end - matches[0]!.start : 0;
}
function combinedDistance(item: Item, s: ItemScore): number {
	const a = s.descriptionMatch,
		b = s.labelMatch;
	const start = a?.length ? a[0]!.start : b?.length ? b[0]!.start : -1;
	const end = b?.length ? b.at(-1)!.end + (a?.length ? item.description.length : 0) : a?.length ? a.at(-1)!.end : -1;
	return end - start;
}
function compareAnything(a: string, b: string, query: string): number {
	const al = a.toLowerCase(),
		bl = b.toLowerCase(),
		q = query.toLowerCase();
	const ap = al.startsWith(q),
		bp = bl.startsWith(q);
	if (ap !== bp) return ap ? -1 : 1;
	if (ap && bp && al.length !== bl.length) return al.length - bl.length;
	const as = al.endsWith(q),
		bs = bl.endsWith(q);
	if (as !== bs) return as ? -1 : 1;
	return al.localeCompare(bl, undefined, { numeric: true, sensitivity: "base" }) || al.localeCompare(bl);
}
export function compareItemScores(a: Item, b: Item, sa: ItemScore, sb: ItemScore, query: Query): number {
	const x = sa.score,
		y = sb.score;
	if (x === 1 << 18 || y === 1 << 18) {
		if (x !== y) return x === 1 << 18 ? -1 : 1;
	}
	if (x > 1 << 16 || y > 1 << 16) {
		if (x !== y) return y - x;
		if (x < 1 << 17 && y < 1 << 17) {
			const d = distance(sa.labelMatch) - distance(sb.labelMatch);
			if (d) return d;
		}
		if (a.label.length !== b.label.length) return a.label.length - b.label.length;
	}
	if (x !== y) return y - x;
	const ah = !!sa.labelMatch?.length,
		bh = !!sb.labelMatch?.length;
	if (ah !== bh) return ah ? -1 : 1;
	const ad = combinedDistance(a, sa),
		bd = combinedDistance(b, sb);
	if (ad && bd && ad !== bd) return ad - bd;
	return (
		a.label.length + a.description.length - b.label.length - b.description.length ||
		a.path.length - b.path.length ||
		compareAnything(a.label, b.label, query.normalized) ||
		compareAnything(a.description, b.description, query.normalized) ||
		compareAnything(a.path, b.path, query.normalized)
	);
}
