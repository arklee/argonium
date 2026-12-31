/**
 * The workspace side of the protocol: browsing, reading and changing files, Git, uploads and terminals.
 * None of it is conversation state; everything here acts on the gateway machine's own file system and processes.
 */

import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { GlobalEvent, MethodName, MethodParams, MethodResult, SearchToolsStatus } from "@argonium/shared";
import { type ClientConnection, RequestError } from "../server.ts";
import { ChunkedUploads } from "./chunked-upload.ts";
import { completeFile, findFd } from "./file-completion.ts";
import { FileFinder, findRipgrep } from "./find-files.ts";
import {
	copyEntry,
	createDir,
	createFile,
	deleteEntry,
	downloadFile,
	listDir,
	listPlaces,
	pruneUploads,
	readFileForDisplay,
	readSessionImage,
	renameEntry,
	saveUpload,
	writeTextFile,
} from "./fs-api.ts";
import { FsOperations } from "./fs-operations.ts";
import { searchFiles } from "./fs-search.ts";
import {
	GitWatcher,
	gitCommitDiff,
	gitCommitFiles,
	gitDiff,
	gitInstalled,
	gitLog,
	gitRepositories,
	gitStatus,
} from "./git.ts";
import { gitWrite } from "./git-write.ts";
import { loadTerminalSpawn, TerminalManager, type TerminalSpawn } from "./terminals.ts";

export interface WorkspaceDeps {
	/** Session workers handle Git writes and completions but never own the shared upload queue. */
	workerSlot?: number;
	/** The gateway home directory. Uploads go to `uploads/` in it, terminal history to `terminals/`. */
	home: string;
	broadcast(event: GlobalEvent): void;
	/** cwd of a session id, or undefined when the session does not exist. */
	sessionCwd(sessionId: string): Promise<string | undefined>;
	canWriteGit?(sessionId: string, repoRoot: string): boolean;
	/** Replaces the PTY module; for tests. */
	terminalSpawn?: TerminalSpawn;
}

type Handlers = {
	[M in MethodName]?: (params: MethodParams<M>, client: ClientConnection) => Promise<MethodResult<M>> | MethodResult<M>;
};

function toolsStatus(home: string): SearchToolsStatus {
	const tool = (name: "rg" | "fd", path: string | null | undefined) => ({
		tool: name,
		state: path ? ("ready" as const) : ("missing" as const),
		...(path ? { source: path.startsWith(join(home, "bin")) ? ("managed" as const) : ("system" as const), path } : {}),
	});
	return {
		platform: `${process.platform}-${process.arch}`,
		tools: [tool("rg", findRipgrep(home)), tool("fd", findFd(home))],
	};
}

export function createWorkspace(deps: WorkspaceDeps): {
	handlers: Handlers;
	capabilities: string[];
	/** A session's run ended in `cwd`: repositories there may have changed without the watcher noticing yet. */
	turnEnded(cwd: string): void;
	dispose(): Promise<void>;
} {
	const { home } = deps;
	const empty = {} as Record<string, never>;
	const fsOperations = new FsOperations();
	const fileFinder = new FileFinder(home);
	const gitWatcher = new GitWatcher(deps.broadcast);
	const uploads = new ChunkedUploads(home);
	// Leftovers of a previous run are cleared before the first chunked upload begins.
	const uploadsReady = deps.workerSlot ? Promise.resolve() : uploads.start();
	// Old uploads go once at start and then daily; a gateway runs for weeks.
	const prune = () => void pruneUploads(home).catch(() => undefined);
	if (!deps.workerSlot) prune();
	const pruneTimer = deps.workerSlot ? undefined : setInterval(prune, 24 * 60 * 60 * 1000);
	pruneTimer?.unref();
	uploadsReady.catch(() => undefined);
	const terminals = new TerminalManager(home, deps.terminalSpawn ?? loadTerminalSpawn());
	terminals.onGlobalEvent(deps.broadcast);

	const parent = (path: string) => dirname(resolve(path.replace(/^~(?=$|[/\\])/, homedir())));
	const changed = (paths: string[]) => {
		const directories = [...new Set(paths.map(parent))];
		fileFinder.invalidate(directories);
		deps.broadcast({ type: "fs_changed", directories });
	};

	// Terminal output goes only to the clients attached to that terminal; a terminal outlives its clients.
	const attachedTerminals = new WeakMap<ClientConnection, Map<string, () => void>>();
	const terminalsOf = (client: ClientConnection) => {
		let attached = attachedTerminals.get(client);
		if (!attached) {
			const created = new Map<string, () => void>();
			attached = created;
			attachedTerminals.set(client, created);
			client.onClose(() => {
				for (const unsubscribe of created.values()) unsubscribe();
				created.clear();
			});
		}
		return attached;
	};
	const detachTerminal = (client: ClientConnection, id: string) => {
		const attached = terminalsOf(client);
		attached.get(id)?.();
		attached.delete(id);
	};
	const terminal = () => {
		terminals.requireAvailable();
		return terminals;
	};

	const handlers: Handlers = {
		// ---- files ------------------------------------------------------------------------------------------------
		"fs.listDir": (params) =>
			listDir(
				params.path,
				params.dirsOnly ?? true,
				params.tree,
				undefined,
				params.includeHidden,
				params.includeIgnored,
				params.markRepos,
			),
		"fs.places": () => listPlaces(),
		"fs.findFiles": (params) => fileFinder.find(params.root, params.query, params.limit),
		"fs.search": (params) => searchFiles(home, params),
		"fs.readFile": async (params) => {
			if (params.inlineImageSessionId !== undefined)
				return readSessionImage(params.target, await deps.sessionCwd(params.inlineImageSessionId));
			return readFileForDisplay(params.target, params.cwd, params.ifChanged, params.literal);
		},
		"fs.writeFile": (params) => writeTextFile(params.path, params.text, params.expected, params.force),
		"fs.downloadFile": (params) => downloadFile(params.path),
		"fs.createFile": (params) =>
			fsOperations.run(params.operationId, "fs.createFile", params, async () => {
				const result = await createFile(params.path);
				changed([result.path]);
				return result;
			}),
		"fs.createDir": (params) =>
			fsOperations.run(params.operationId, "fs.createDir", params, async () => {
				const result = await createDir(params.path);
				changed([result.path]);
				return result;
			}),
		"fs.rename": (params) =>
			fsOperations.run(params.operationId, "fs.rename", params, async () => {
				const result = await renameEntry(params.from, params.to, params.uniqueSuffix);
				changed([params.from, result.path]);
				return result;
			}),
		"fs.delete": (params) =>
			fsOperations.run(params.operationId, "fs.delete", params, async () => {
				const result = await deleteEntry(params.path);
				changed([params.path]);
				return result;
			}),
		"fs.copy": (params) =>
			fsOperations.run(params.operationId, "fs.copy", params, async () => {
				const result = await copyEntry(params.from, params.to, params.uniqueSuffix);
				changed([params.from, result.path]);
				return result;
			}),
		"sessions.completeFile": async ({ sessionId, textBeforeCursor }) => {
			const cwd = await deps.sessionCwd(sessionId);
			if (cwd === undefined) throw new RequestError("not_found", `No such session: ${sessionId}`);
			// Bounded: a slow fd on a huge tree must not hold the request.
			return (
				(await completeFile(textBeforeCursor, cwd, home, AbortSignal.timeout(5000), fileFinder).catch(
					() => undefined,
				)) ?? null
			);
		},

		// Search tools are found, never downloaded: the page shows where each one is, or that it is missing.
		"tools.status": () => ({ status: toolsStatus(home) }),

		// ---- uploads ----------------------------------------------------------------------------------------------
		"files.upload": (params) => saveUpload(home, params.name, params.data),
		"files.uploadBegin": async (params) => {
			await uploadsReady;
			return uploads.begin(params.name, params.size);
		},
		"files.uploadChunk": (params) => uploads.chunk(params.uploadId, params.offset, params.data),
		"files.uploadCommit": (params) => uploads.commit(params.uploadId, params.sha256),
		"files.uploadAbort": (params) => uploads.abort(params.uploadId),

		// ---- git --------------------------------------------------------------------------------------------------
		"git.repositories": (params) => gitRepositories(params),
		"git.status": (params) => gitStatus(params, gitWatcher),
		"git.write": async (params, client) => {
			const { sessionId, repoRoot } = params;
			const cwd = client.attached.has(sessionId) && (await deps.sessionCwd(sessionId));
			if (!cwd || typeof repoRoot !== "string")
				throw new RequestError("forbidden", "Git writes require an attached project session.");
			const { repositories } = await gitRepositories({ cwd });
			const available = repositories.length
				? repositories
				: (await gitRepositories({ cwd, scanSubdirs: true })).repositories;
			const allowed = () => client.attached.has(sessionId) && deps.canWriteGit?.(sessionId, repoRoot) === true;
			if (!available.some((repo) => repo.root === repoRoot) || !allowed())
				throw new RequestError("forbidden", "This repository is not trusted or outside the current project.");
			try {
				return await gitWrite(params, allowed, deps.workerSlot !== undefined);
			} finally {
				// Even a rejected commit hook can change the index.
				deps.broadcast({ type: "git_changed", repoRoot });
			}
		},
		"git.diff": (params) => gitDiff(params),
		"git.log": (params) => gitLog(params),
		"git.commitFiles": (params) => gitCommitFiles(params),
		"git.commitDiff": (params) => gitCommitDiff(params),

		// ---- terminals --------------------------------------------------------------------------------------------
		"terminal.list": (params) => ({ terminals: terminal().list(params.cwd) }),
		"terminal.create": (params) => terminal().create(params.cwd, params.cols, params.rows, params.startDir),
		"terminal.attach": (params, client) => {
			detachTerminal(client, params.terminalId);
			// Subscribing right after the replay is read (no await in between) loses no output.
			const result = terminal().attach(params.terminalId, params.sinceSeq);
			terminalsOf(client).set(
				params.terminalId,
				terminals.subscribe(params.terminalId, (event) => client.send({ kind: "terminal_event", event })),
			);
			return result;
		},
		"terminal.detach": (params, client) => {
			terminal();
			detachTerminal(client, params.terminalId);
			return empty;
		},
		"terminal.write": (params) => {
			terminal().write(params.terminalId, params.data);
			return empty;
		},
		"terminal.resize": (params) => {
			terminal().resize(params.terminalId, params.cols, params.rows);
			return empty;
		},
		"terminal.close": (params) => {
			terminal().close(params.terminalId);
			return empty;
		},
		"terminal.rename": (params) => terminal().rename(params.terminalId, params.title),
	};

	return {
		handlers,
		capabilities: [
			"upload.chunked",
			"fs.tree",
			"fs.tree.includeIgnored",
			"fs.listDir.includeHidden",
			"fs.places",
			"fs.findFiles",
			"fs.inlineImage",
			// Searching runs ripgrep; fs.findFiles falls back to walking the tree without it.
			...(findRipgrep(home) ? ["fs.search"] : []),
			"fs.manage",
			"fs.write",
			...(gitInstalled()
				? ["git", "git.commitDiff", "git.commitFiles", ...(deps.canWriteGit ? ["git.write"] : [])]
				: []),
			...(terminals.available ? ["terminal", "terminal.startDir", "terminal.rename"] : []),
		],
		turnEnded: (cwd) => void gitWatcher.turnEnded(cwd).catch(() => undefined),
		async dispose() {
			clearInterval(pruneTimer);
			gitWatcher.dispose();
			await terminals.dispose();
			if (!deps.workerSlot) await uploads.close();
		},
	};
}
