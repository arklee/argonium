import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RequestError } from "../server.ts";
import { MAX_UPLOAD_BYTES, uploadDestination } from "./fs-api.ts";

export const UPLOAD_CHUNK_SIZE = 512 * 1024;
const IDLE_MS = 10 * 60 * 1000;

interface Upload {
	name: string;
	size: number;
	received: number;
	path: string;
	touched: number;
	pending: Promise<unknown>;
}

export class ChunkedUploads {
	private readonly uploads = new Map<string, Upload>();
	private readonly partial: string;
	private timer?: ReturnType<typeof setInterval>;
	private closed = false;
	private readonly begins = new Set<Promise<unknown>>();

	constructor(private readonly home: string) {
		this.partial = join(home, "uploads", ".partial");
	}

	async start(): Promise<void> {
		await rm(this.partial, { recursive: true, force: true });
		this.timer = setInterval(() => {
			void this.sweep().catch(() => undefined);
		}, 30_000);
		this.timer.unref();
	}

	begin(name: string, size: number): Promise<{ uploadId: string; chunkSize: number }> {
		const operation = this.beginUpload(name, size);
		this.begins.add(operation);
		void operation.finally(() => this.begins.delete(operation)).catch(() => undefined);
		return operation;
	}

	private async beginUpload(name: string, size: number): Promise<{ uploadId: string; chunkSize: number }> {
		if (this.closed) throw new RequestError("bad_request", "Uploads closed");
		if (!Number.isSafeInteger(size) || size < 0 || size > MAX_UPLOAD_BYTES)
			throw new RequestError("bad_request", "Invalid upload size");
		if (typeof name !== "string") throw new RequestError("bad_request", "Invalid upload name");
		const uploadId = randomUUID();
		await mkdir(this.partial, { recursive: true, mode: 0o700 });
		const path = join(this.partial, uploadId);
		await writeFile(path, new Uint8Array(), { mode: 0o600, flag: "wx" });
		this.uploads.set(uploadId, { name, size, received: 0, path, touched: Date.now(), pending: Promise.resolve() });
		return { uploadId, chunkSize: UPLOAD_CHUNK_SIZE };
	}

	chunk(uploadId: string, offset: number, data: string): Promise<{ received: number }> {
		return this.enqueue(uploadId, async (upload) => {
			upload.touched = Date.now();
			if (offset !== upload.received)
				throw new RequestError("conflict", `Unexpected offset; received=${upload.received}`);
			if (typeof data !== "string") throw new RequestError("bad_request", "Invalid chunk data");
			const bytes = Buffer.from(data, "base64");
			if (bytes.length > UPLOAD_CHUNK_SIZE || upload.received + bytes.length > upload.size)
				throw new RequestError("bad_request", "Chunk exceeds upload size");
			await appendFile(upload.path, bytes);
			upload.received += bytes.length;
			return { received: upload.received };
		});
	}

	commit(uploadId: string, sha256?: string): Promise<{ path: string }> {
		return this.enqueue(uploadId, async (upload) => {
			upload.touched = Date.now();
			if (upload.received !== upload.size) throw new RequestError("bad_request", "Upload incomplete");
			if (sha256 !== undefined) {
				const actual = createHash("sha256")
					.update(await readFile(upload.path))
					.digest("hex");
				if (typeof sha256 !== "string" || actual !== sha256.toLowerCase()) {
					await this.discard(uploadId, upload);
					throw new RequestError("bad_request", "SHA-256 mismatch");
				}
			}
			const path = await uploadDestination(this.home, upload.name);
			await rename(upload.path, path);
			this.uploads.delete(uploadId);
			return { path };
		});
	}

	async abort(uploadId: string): Promise<Record<string, never>> {
		try {
			await this.enqueue(uploadId, (upload) => this.discard(uploadId, upload));
		} catch (error) {
			if (!(error instanceof RequestError && error.code === "not_found")) throw error;
		}
		return {};
	}

	async sweep(): Promise<void> {
		await Promise.all(
			[...this.uploads.keys()].map(async (id) => {
				try {
					await this.enqueue(id, async (upload) => {
						if (Date.now() - upload.touched > IDLE_MS) await this.discard(id, upload);
					});
				} catch (error) {
					if (!(error instanceof RequestError && error.code === "not_found")) throw error;
				}
			}),
		);
	}

	async close(): Promise<void> {
		this.closed = true;
		clearInterval(this.timer);
		await Promise.allSettled([...this.begins]);
		await Promise.all([...this.uploads.keys()].map((id) => this.abort(id)));
		await rm(this.partial, { recursive: true, force: true });
	}

	private async discard(id: string, upload: Upload): Promise<void> {
		await rm(upload.path, { force: true });
		this.uploads.delete(id);
	}

	private enqueue<T>(id: string, run: (upload: Upload) => Promise<T>): Promise<T> {
		const upload = this.uploads.get(id);
		if (!upload) return Promise.reject(new RequestError("not_found", "Unknown upload"));
		const result = upload.pending.then(() => {
			if (this.uploads.get(id) !== upload) throw new RequestError("not_found", "Unknown upload");
			return run(upload);
		});
		upload.pending = result.catch(() => undefined);
		return result;
	}
}
