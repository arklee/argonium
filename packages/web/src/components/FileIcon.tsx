import {
	Astro,
	Audio,
	Biome,
	BracketsBlue,
	BracketsGray,
	BracketsOrange,
	BracketsPurple,
	BracketsYellow,
	Bun,
	CLang,
	CodeBlue,
	CodeOrange,
	Cplus,
	Csharp,
	Csv,
	Dart,
	Database,
	Docker,
	Dts,
	EditorConfig,
	Eslint,
	Font,
	Gear,
	Gif,
	Git,
	Go,
	Graphql,
	H,
	Ignore,
	Image,
	Java,
	Js,
	Kotlin,
	License,
	Lock,
	Lua,
	Markdown,
	MDX,
	NPM,
	PDF,
	PHP,
	PNPM,
	Prettier,
	Prisma,
	Proto,
	Python,
	Reactjs,
	Reactts,
	Ruby,
	Rust,
	Sass,
	Shell,
	SVG,
	Svelte,
	Text,
	Tsconfig,
	TypeScript,
	Video,
	Vite,
	Vitest,
	Vue,
	XML,
	Yaml,
	Yarn,
	Zig,
	Zip,
} from "@react-symbols/icons/files";
import { File } from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { cn } from "@/lib/utils";

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const ICONS = {
	astro: Astro,
	audio: Audio,
	biome: Biome,
	bracketsBlue: BracketsBlue,
	bracketsGray: BracketsGray,
	bracketsOrange: BracketsOrange,
	bracketsPurple: BracketsPurple,
	bracketsYellow: BracketsYellow,
	bun: Bun,
	c: CLang,
	codeBlue: CodeBlue,
	codeOrange: CodeOrange,
	cpp: Cplus,
	csharp: Csharp,
	csv: Csv,
	dart: Dart,
	database: Database,
	docker: Docker,
	dts: Dts,
	editorconfig: EditorConfig,
	eslint: Eslint,
	font: Font,
	gear: Gear,
	gif: Gif,
	git: Git,
	go: Go,
	graphql: Graphql,
	h: H,
	ignore: Ignore,
	image: Image,
	java: Java,
	js: Js,
	kotlin: Kotlin,
	license: License,
	lock: Lock,
	lua: Lua,
	markdown: Markdown,
	mdx: MDX,
	npm: NPM,
	pdf: PDF,
	php: PHP,
	pnpm: PNPM,
	prettier: Prettier,
	prisma: Prisma,
	proto: Proto,
	python: Python,
	reactjs: Reactjs,
	reactts: Reactts,
	ruby: Ruby,
	rust: Rust,
	sass: Sass,
	shell: Shell,
	svelte: Svelte,
	svg: SVG,
	text: Text,
	tsconfig: Tsconfig,
	ts: TypeScript,
	video: Video,
	vite: Vite,
	vitest: Vitest,
	vue: Vue,
	xml: XML,
	yaml: Yaml,
	yarn: Yarn,
	zig: Zig,
	zip: Zip,
} as const satisfies Record<string, IconComponent>;

export type FileIconId = keyof typeof ICONS;

const EXACT_FILES: Record<string, FileIconId> = {
	"package.json": "npm",
	"package-lock.json": "npm",
	".npmrc": "npm",
	"pnpm-lock.yaml": "pnpm",
	"pnpm-workspace.yaml": "pnpm",
	"yarn.lock": "yarn",
	".yarnrc": "yarn",
	".yarnrc.yml": "yarn",
	"bun.lock": "bun",
	"bun.lockb": "bun",
	"bunfig.toml": "bun",
	"cargo.lock": "lock",
	"uv.lock": "lock",
	"poetry.lock": "lock",
	"gemfile.lock": "lock",
	"composer.lock": "lock",
	"tsconfig.json": "tsconfig",
	"jsconfig.json": "tsconfig",
	"biome.json": "biome",
	"biome.jsonc": "biome",
	".eslintrc": "eslint",
	".eslintrc.js": "eslint",
	".eslintrc.cjs": "eslint",
	".eslintrc.json": "eslint",
	".eslintrc.yml": "eslint",
	".prettierrc": "prettier",
	".prettierrc.json": "prettier",
	".prettierrc.yml": "prettier",
	".prettierrc.js": "prettier",
	".prettierignore": "ignore",
	".eslintignore": "ignore",
	".gitignore": "git",
	".gitattributes": "git",
	".gitmodules": "git",
	".dockerignore": "docker",
	dockerfile: "docker",
	"docker-compose.yml": "docker",
	"docker-compose.yaml": "docker",
	"compose.yml": "docker",
	"compose.yaml": "docker",
	".editorconfig": "editorconfig",
	license: "license",
	"license.md": "license",
	"license.txt": "license",
	copying: "license",
	makefile: "gear",
	justfile: "gear",
	".env": "gear",
	"readme.md": "markdown",
	"changelog.md": "markdown",
};

const EXTENSIONS: Record<string, FileIconId> = {
	// TypeScript & JavaScript
	ts: "ts",
	mts: "ts",
	cts: "ts",
	tsx: "reactts",
	js: "js",
	mjs: "js",
	cjs: "js",
	jsx: "reactjs",

	// Web & UI
	html: "codeOrange",
	htm: "codeOrange",
	css: "codeBlue",
	scss: "sass",
	sass: "sass",
	less: "codeBlue",
	vue: "vue",
	svelte: "svelte",
	astro: "astro",
	svg: "svg",

	// Backend & Systems languages
	py: "python",
	pyi: "python",
	go: "go",
	rs: "rust",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	c: "c",
	h: "h",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "h",
	hh: "h",
	cs: "csharp",
	rb: "ruby",
	php: "php",
	swift: "codeOrange",
	lua: "lua",
	dart: "dart",
	zig: "zig",

	// Data & Config
	json: "bracketsYellow",
	jsonc: "bracketsYellow",
	json5: "bracketsYellow",
	yml: "yaml",
	yaml: "yaml",
	toml: "bracketsGray",
	xml: "xml",
	ini: "gear",
	conf: "gear",
	cfg: "gear",
	properties: "gear",
	csv: "csv",
	tsv: "csv",

	// Docs
	md: "markdown",
	mdx: "mdx",
	txt: "text",
	log: "text",
	pdf: "pdf",

	// Database & API
	sql: "database",
	sqlite: "database",
	db: "database",
	graphql: "graphql",
	gql: "graphql",
	prisma: "prisma",
	proto: "proto",

	// Shell & Scripts
	sh: "shell",
	bash: "shell",
	zsh: "shell",
	fish: "shell",
	ps1: "shell",
	bat: "shell",
	cmd: "shell",

	// Media
	png: "image",
	jpg: "image",
	jpeg: "image",
	webp: "image",
	ico: "image",
	avif: "image",
	bmp: "image",
	tiff: "image",
	gif: "gif",
	mp3: "audio",
	wav: "audio",
	ogg: "audio",
	flac: "audio",
	aac: "audio",
	mp4: "video",
	mov: "video",
	webm: "video",
	mkv: "video",
	avi: "video",

	// Archives, Fonts & Misc
	zip: "zip",
	tar: "zip",
	gz: "zip",
	tgz: "zip",
	bz2: "zip",
	xz: "zip",
	"7z": "zip",
	rar: "zip",
	woff: "font",
	woff2: "font",
	ttf: "font",
	otf: "font",
	eot: "font",
	lock: "lock",
	wasm: "bracketsPurple",
};

/**
 * Resolves a filename or path to a curated `@react-symbols/icons` key, or `null` to use the
 * neutral fallback icon.
 */
export function resolveFileIconId(name: string): FileIconId | null {
	const file = name.split(/[/\\]/).pop()?.toLowerCase() ?? "";
	if (!file) return null;

	const exact = EXACT_FILES[file];
	if (exact) return exact;

	if (file.endsWith(".d.ts") || file.endsWith(".d.mts") || file.endsWith(".d.cts")) return "dts";
	if (file.startsWith(".env.")) return "gear";
	if (file.startsWith("dockerfile.")) return "docker";
	if (file.startsWith("tsconfig.") && (file.endsWith(".json") || file.endsWith(".jsonc"))) return "tsconfig";
	if (file.startsWith("vite.config.")) return "vite";
	if (file.startsWith("vitest.config.")) return "vitest";
	if (file.startsWith("eslint.config.")) return "eslint";

	const dot = file.lastIndexOf(".");
	if (dot <= 0) return null;
	const ext = file.slice(dot + 1);
	return EXTENSIONS[ext] ?? null;
}

/**
 * Renders a filetype icon for `name` using a curated subset of `@react-symbols/icons`, falling back
 * to Lucide's neutral `<File />` for unknown extensions.
 */
export function FileIcon({ name, className }: { name: string; className?: string }) {
	const id = resolveFileIconId(name);
	if (!id) return <File aria-hidden="true" className={cn("text-muted-foreground", className)} />;
	const Icon = ICONS[id];
	return <Icon className={className} aria-hidden="true" />;
}
