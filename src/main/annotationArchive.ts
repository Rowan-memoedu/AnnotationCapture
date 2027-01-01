import { createHash, randomUUID } from "node:crypto";
import {
    lstat,
    mkdir,
    readdir,
    readFile,
    rename,
    writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type {
    ArchiveHistoryEntry,
    ArchiveRecord,
    CaptureInput,
    FormulaResult,
    WebAnswerLog,
} from "../../lib/annotation";

export function decodePng(data: string): Buffer {
    if (!data.startsWith("data:image/png;base64,") || data.length > 90_000_000)
        throw new Error("图像格式或大小不受支持");
    const png = Buffer.from(data.slice(22), "base64");
    if (
        png.length < 24 ||
        png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
    )
        throw new Error("PNG 图像无效");
    const w = png.readUInt32BE(16),
        h = png.readUInt32BE(20);
    if (!w || !h || w * h > 100_000_000) throw new Error("图像尺寸无效");
    return png;
}

export async function atomicWrite(path: string, data: string | Buffer) {
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, data, { flag: "wx" });
    await rename(temp, path);
}

export class ArchiveStore {
    private saves = new Map<
        string,
        { hash: string; promise: Promise<ArchiveRecord> }
    >();
    readonly records = new Map<string, ArchiveRecord>();
    constructor(
        private root: () => string,
        private diagnostics?: {
            archive: (input: CaptureInput) => void;
            log: (event: string, payload: unknown) => void;
        },
    ) {}

    forget(ids: string[]) {
        for (const id of ids) {
            this.records.delete(id);
            this.saves.delete(id);
        }
    }

    save(input: CaptureInput): Promise<ArchiveRecord> {
        if (!/^[a-f0-9-]{36}$/.test(input.id)) throw new Error("归档编号无效");
        const date = new Date(input.capturedAt);
        if (!Number.isFinite(date.getTime())) throw new Error("截图时间无效");
        const png = decodePng(input.png);
        if (
            png.readUInt32BE(16) !== input.rect.width ||
            png.readUInt32BE(20) !== input.rect.height
        )
            throw new Error("归档尺寸与选区不一致");
        const hash = createHash("sha256").update(png).digest("hex");
        const webInk = input.webAnswer && decodePng(input.webAnswer.png);
        const submissionHash =
            webInk && createHash("sha256").update(webInk).digest("hex");
        if (
            input.webAnswer &&
            webInk &&
            (webInk.readUInt32BE(16) !== input.webAnswer.rect.width ||
                webInk.readUInt32BE(20) !== input.webAnswer.rect.height)
        )
            throw new Error("笔迹图与识别选区尺寸不一致");
        const plainInk = input.webAnswer?.plainPng
            ? decodePng(input.webAnswer.plainPng)
            : undefined;
        if (
            plainInk &&
            webInk &&
            !plainInk.subarray(16, 24).equals(webInk.subarray(16, 24))
        )
            throw new Error("笔迹图与识别选区尺寸不一致");
        const plainHash = plainInk
            ? createHash("sha256").update(plainInk).digest("hex")
            : undefined;
        const saveHash = hash + (submissionHash ?? "") + (plainHash ?? "");
        if (
            input.annotations &&
            JSON.stringify(input.annotations).length > 20_000_000
        )
            throw new Error("批注源数据过大，请减少笔迹后重试");
        const pending = this.saves.get(input.id);
        if (pending) {
            if (pending.hash !== saveHash)
                throw new Error("同一截图已归档，不能覆盖");
            return pending.promise;
        }
        const promise = this.commit(
            input,
            png,
            hash,
            webInk,
            plainInk,
            plainHash,
        ).catch((error) => {
            this.saves.delete(input.id);
            throw error;
        });
        this.saves.set(input.id, { hash: saveHash, promise });
        return promise;
    }

    private async commit(
        input: CaptureInput,
        png: Buffer,
        hash: string,
        webInk?: Buffer,
        plainInk?: Buffer,
        plainHash?: string,
    ) {
        const date = new Date(input.capturedAt);
        const day = [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, "0"),
            String(date.getDate()).padStart(2, "0"),
        ].join("-");
        const directory = join(this.root(), day, input.id);
        const pending = `${directory}.pending-${randomUUID()}`;
        await mkdir(pending, { recursive: true });
        const record: ArchiveRecord = {
            id: input.id,
            capturedAt: input.capturedAt,
            sha256: hash,
            path: join(directory, "capture.png"),
            rect: input.rect,
            screenId: input.screenId,
        };
        await writeFile(join(pending, "capture.png"), png, { flag: "wx" });
        if (input.annotations)
            await writeFile(
                join(pending, "annotations.json"),
                JSON.stringify(input.annotations),
                { flag: "wx" },
            );
        if (input.webAnswer && webInk) {
            const { mode, rect, screenId } = input.webAnswer;
            const now = new Date().toISOString();
            const submission: WebAnswerLog = {
                archiveId: record.id,
                mode,
                rect,
                screenId,
                stage: "pending",
                imageSha256: createHash("sha256").update(webInk).digest("hex"),
                plainImageSha256: plainHash,
                startedAt: now,
                updatedAt: now,
            };
            await writeFile(join(pending, "submission-ink.png"), webInk, {
                flag: "wx",
            });
            if (plainInk)
                await writeFile(
                    join(pending, "submission-plain-ink.png"),
                    plainInk,
                    { flag: "wx" },
                );
            await writeFile(
                join(pending, "submission.json"),
                JSON.stringify(submission, null, 2),
                { flag: "wx" },
            );
        }
        await writeFile(
            join(pending, "capture.json"),
            JSON.stringify(record, null, 2),
            { flag: "wx" },
        );
        await rename(pending, directory);
        this.records.set(record.id, record);
        this.diagnostics?.archive(input);
        if (input.webAnswer)
            this.diagnostics?.log("web-answer", {
                archiveId: record.id,
                stage: "pending",
            });
        return record;
    }

    private async historyRecord(root: string, day: string, id: string) {
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
        )
            throw new Error("归档编号无效");
        const directory = join(root, day, id);
        const metadata = join(directory, "capture.json");
        const png = join(directory, "capture.png");
        if (
            !(await lstat(root)).isDirectory() ||
            !(await lstat(join(root, day))).isDirectory() ||
            !(await lstat(directory)).isDirectory() ||
            !(await lstat(metadata)).isFile() ||
            !(await lstat(png)).isFile()
        )
            throw new Error("归档文件无效");
        const record = JSON.parse(
            await readFile(metadata, "utf8"),
        ) as ArchiveRecord;
        if (
            record.id !== id ||
            !Number.isFinite(Date.parse(record.capturedAt)) ||
            !/^[a-f0-9]{64}$/.test(record.sha256)
        )
            throw new Error("归档文件无效");
        return { record, png };
    }

    async history(): Promise<ArchiveHistoryEntry[]> {
        const root = this.root();
        const entries: ArchiveHistoryEntry[] = [];
        let days: string[];
        try {
            days = await readdir(root);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw error;
        }
        for (const day of days) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
            const directory = join(root, day);
            if (!(await lstat(directory).catch(() => null))?.isDirectory())
                continue;
            const items = await readdir(directory).catch((error) => {
                if ((error as NodeJS.ErrnoException).code === "ENOENT")
                    return [];
                throw error;
            });
            for (const id of items) {
                try {
                    const { record } = await this.historyRecord(root, day, id);
                    entries.push({ day, id, capturedAt: record.capturedAt });
                } catch {
                    // Ignore incomplete, foreign and removed archives.
                }
            }
        }
        return entries.sort(
            (a, b) =>
                Date.parse(b.capturedAt) - Date.parse(a.capturedAt) ||
                b.id.localeCompare(a.id),
        );
    }

    async preview(entry: ArchiveHistoryEntry) {
        const { record, png } = await this.historyRecord(
            this.root(),
            entry.day,
            entry.id,
        );
        const image = await readFile(png);
        if (createHash("sha256").update(image).digest("hex") !== record.sha256)
            throw new Error("归档图片校验失败");
        return `data:image/png;base64,${image.toString("base64")}`;
    }

    private async webAnswerRecord(id: string) {
        const record = this.records.get(id);
        if (!record) throw new Error("请先完成截图归档");
        const output = join(record.path, "..", "submission.json");
        const original = JSON.parse(
            await readFile(output, "utf8"),
        ) as WebAnswerLog;
        return { output, original };
    }

    async cancelWebAnswer(id: string) {
        const { output, original } = await this.webAnswerRecord(id);
        if (original.stage !== "pending") return;
        original.stage = "canceled";
        original.updatedAt = new Date().toISOString();
        await atomicWrite(output, JSON.stringify(original, null, 2));
        this.diagnostics?.log("web-answer", {
            archiveId: original.archiveId,
            stage: original.stage,
        });
    }

    async saveWebAnswer(log: WebAnswerLog) {
        const { output, original } = await this.webAnswerRecord(log.archiveId);
        if (
            original.imageSha256 !== log.imageSha256 ||
            original.plainImageSha256 !== log.plainImageSha256
        )
            throw new Error("识别记录与归档笔迹不匹配");
        // Personal screenshots and ink remain in the archive; automatically
        // read MA prompts, field values and gateway/readback content do not.
        const persisted =
            log.siteId === "math-academy"
                ? {
                      archiveId: log.archiveId,
                      siteId: log.siteId,
                      mode: log.mode,
                      rect: log.rect,
                      screenId: log.screenId,
                      stage: log.stage,
                      imageSha256: log.imageSha256,
                      plainImageSha256: log.plainImageSha256,
                      startedAt: log.startedAt,
                      updatedAt: log.updatedAt,
                      elapsedMs: log.elapsedMs,
                  }
                : log;
        await atomicWrite(output, JSON.stringify(persisted, null, 2));
        this.diagnostics?.log("web-answer", {
            archiveId: log.archiveId,
            imageSha256: log.imageSha256,
            siteId: log.siteId,
            stage: log.stage,
            elapsedMs: log.elapsedMs,
            httpStatus: log.gateway?.httpStatus,
            error: log.error,
        });
    }

    async formula(archiveId: string, id: string, png: string) {
        const archive = this.records.get(archiveId);
        if (!archive) throw new Error("请先完成截图归档");
        const path = join(archive.path, "..", `formula-${id}.png`);
        await atomicWrite(path, decodePng(png));
        return path;
    }

    async saveResult(result: FormulaResult) {
        const persisted = result.academyStudy
            ? {
                  id: result.id,
                  archiveId: result.archiveId,
                  academyStudy: true,
                  path: result.path,
                  rect: result.rect,
                  status: result.status,
                  outputFormat: result.outputFormat,
                  durationMs: result.durationMs,
                  resultStored: false,
              }
            : result;
        await atomicWrite(
            result.path.replace(/\.png$/, ".json"),
            JSON.stringify(persisted, null, 2),
        );
        this.diagnostics?.log("formula", {
            archiveId: result.archiveId,
            formulaId: result.id,
            status: result.status,
            durationMs: result.durationMs,
        });
    }

    async readFormula(result: FormulaResult) {
        return `data:image/png;base64,${(await readFile(result.path)).toString("base64")}`;
    }
}
