import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    renameSync,
    writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type {
    WebAnswer,
    WebAnswerFieldBox,
    WebAnswerPageReceipt,
    WebQuestionContext,
} from "../../lib/annotation";

// Existing unpacked Chrome extensions and bundled native hosts use this ID.
const hostName = "edu.memo.annotationcapture.mathacademy";
const origin = "chrome-extension://gdejildelbenfhefjohighebigmnmame/";
const limit = 128 * 1024;
const run = promisify(execFile);

async function browserEndpoint(exe: string) {
    if (process.platform === "darwin") {
        const { stdout } = await run("/usr/bin/getconf", [
            "DARWIN_USER_TEMP_DIR",
        ]);
        const directory = stdout.trim();
        if (!directory.startsWith("/"))
            throw Error("无法取得 macOS 用户临时目录");
        const pipe = join(directory, `ac-ma-${randomUUID().slice(0, 12)}.sock`);
        const hash = createHash("sha256")
            .update(resolve(exe))
            .digest("hex")
            .slice(0, 16);
        return {
            pipe,
            pointer: join(directory, `annotationcapture-ma-${hash}.endpoint`),
        };
    }
    const identity =
        `${process.env.USERDOMAIN || ""}\\${userInfo().username}|${resolve(exe)}`.toLowerCase();
    const hash = createHash("sha256")
        .update(identity)
        .digest("hex")
        .slice(0, 32);
    return { pipe: `\\\\.\\pipe\\AnnotationCapture.MathAcademy.${hash}` };
}

function writeHostManifest(manifest: string, exe: string) {
    const temporary = `${manifest}.${randomUUID()}`;
    writeFileSync(
        temporary,
        JSON.stringify({
            name: hostName,
            description: "AnnotationCapture web answers",
            path: resolve(exe),
            type: "stdio",
            allowed_origins: [origin],
        }),
    );
    renameSync(temporary, manifest);
}

export type WebAnswerTarget = {
    peer: Socket;
    token: string;
    siteId: string;
    context: WebQuestionContext;
    partial?: boolean;
    deferred?: boolean;
    fieldBoxes?: WebAnswerFieldBox[];
    fieldBoxSpace?: "screen";
};

export type WebAnswerCapture = {
    studying: boolean;
    read: () => Promise<WebAnswerTarget>;
};

class BrowserTimeout extends Error {}

export class WebAnswerBridge {
    boardConnected?: () => void;
    private server = createServer((socket) => this.attach(socket));
    private peers = new Set<Socket>();
    private peerWaiters = new Set<() => void>();
    private requests = new Map<
        string,
        { peer: Socket; finish: (result: unknown, error?: string) => void }
    >();
    private problem = "";
    async start(
        exe: string,
        data: string,
        register: boolean,
        macBrowserRoots = [
            join(homedir(), "Library/Application Support/Google/Chrome"),
            join(homedir(), "Library/Application Support/Microsoft Edge"),
        ],
    ) {
        try {
            if (!existsSync(exe)) throw Error("找不到网页填答连接程序");
            const { pipe, pointer } = await browserEndpoint(exe);
            await new Promise<void>((ok, fail) => {
                this.server.once("error", fail);
                this.server.listen(pipe, () => {
                    this.server.removeListener("error", fail);
                    ok();
                });
            });
            this.server.on("error", (error) => {
                this.problem = error.message;
            });
            if (!register) return;
            if (pointer) {
                chmodSync(pipe, 0o600);
                writeFileSync(`${pipe}.endpoint`, `${basename(pipe)}\n`, {
                    mode: 0o600,
                    flag: "wx",
                });
                renameSync(`${pipe}.endpoint`, pointer);
                const problems = [];
                for (const root of macBrowserRoots) {
                    try {
                        const directory = join(root, "NativeMessagingHosts");
                        mkdirSync(directory, { recursive: true });
                        writeHostManifest(
                            join(directory, `${hostName}.json`),
                            exe,
                        );
                    } catch (error) {
                        problems.push(`${basename(root)}：${String(error)}`);
                    }
                }
                if (problems.length) this.problem = problems.join("；");
            } else {
                const manifest = join(data, "math-academy-host.json");
                writeHostManifest(manifest, exe);
                const results = await Promise.allSettled(
                    ["Google\\Chrome", "Microsoft\\Edge"].map((browser) =>
                        run(
                            "reg.exe",
                            [
                                "ADD",
                                `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${hostName}`,
                                "/ve",
                                "/t",
                                "REG_SZ",
                                "/d",
                                manifest,
                                "/f",
                            ],
                            { windowsHide: true },
                        ),
                    ),
                );
                this.problem = results
                    .flatMap((result) =>
                        result.status === "rejected"
                            ? [String(result.reason)]
                            : [],
                    )
                    .join("；");
            }
        } catch (error) {
            this.problem = `网页填答连接初始化失败：${String(error)}`;
        }
    }
    close() {
        for (const finish of this.peerWaiters) finish();
        for (const socket of this.peers) socket.destroy();
        if (this.server.listening) this.server.close();
    }
    private attach(socket: Socket) {
        this.peers.add(socket);
        this.boardConnected?.();
        for (const finish of this.peerWaiters) finish();
        let buffer: Buffer = Buffer.alloc(0);
        socket.on("error", () => socket.destroy());
        socket.on("close", () => {
            this.peers.delete(socket);
            for (const req of this.requests.values())
                if (req.peer === socket)
                    req.finish(null, "浏览器已断开连接，请重新进入批注");
        });
        socket.on("data", (chunk: Buffer) => {
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= 4) {
                const length = buffer.readUInt32LE(0);
                if (!length || length > limit) {
                    socket.destroy();
                    return;
                }
                if (buffer.length < length + 4) return;
                try {
                    const reply = JSON.parse(
                        buffer.subarray(4, length + 4).toString("utf8"),
                    );
                    const request = this.requests.get(reply.id);
                    if (request?.peer === socket)
                        request.finish(
                            reply.result,
                            typeof reply.error === "string"
                                ? reply.error
                                : undefined,
                        );
                } catch {
                    socket.destroy();
                    return;
                }
                buffer = buffer.subarray(length + 4);
            }
        });
    }
    private send<T>(
        peer: Socket,
        message: { action: string; [key: string]: unknown },
        ms: number,
    ): Promise<T> {
        return new Promise((ok, fail) => {
            const id = randomUUID();
            const finish = (result: unknown, error?: string) => {
                clearTimeout(timer);
                this.requests.delete(id);
                if (error) fail(Error(error));
                else ok(result as T);
            };
            const timer = setTimeout(() => {
                this.requests.delete(id);
                const reason =
                    message.action === "bind"
                        ? "浏览器未确认批注窗口，正在重新连接，请重新进入批注"
                        : message.action === "question"
                          ? "题面读取仍未完成，可保留笔迹再次提交"
                          : "未收到网页填写回执，请先核对原题";
                fail(new BrowserTimeout(reason));
                // Recycle silent hosts only before binding, never during a write.
                if (message.action === "bind") peer.destroy();
            }, ms);
            this.requests.set(id, { peer, finish });
            const body = Buffer.from(
                JSON.stringify({ id, ...message }),
                "utf8",
            );
            const header = Buffer.alloc(4);
            header.writeUInt32LE(body.length);
            if (peer.destroyed) finish(null, "原题所在的浏览器已断开连接");
            else
                peer.write(Buffer.concat([header, body]), (error) => {
                    if (error) finish(null, "无法连接原题所在的浏览器");
                });
        });
    }
    async boardPeers(payload: Record<string, unknown>) {
        const outputs = await Promise.allSettled(
            Array.from(this.peers, (peer) =>
                this.send<{
                    account?: string;
                    blocked?: boolean;
                    grant?: string;
                    requestPanel?: boolean;
                }>(peer, { ...payload, action: "whiteboardState" }, 6000),
            ),
        );
        return outputs.flatMap((r) =>
            r.status === "fulfilled" && r.value ? [r.value] : [],
        );
    }
    async annotatePage(): Promise<boolean> {
        // Leave time for the acknowledgement before falling back to a screenshot.
        const until = Date.now() + 1000;
        const replies = await Promise.allSettled(
            [...this.peers].map((peer) =>
                this.send<boolean>(
                    peer,
                    { action: "annotatePage", until },
                    1250,
                ),
            ),
        );
        return replies.some(
            (reply) => reply.status === "fulfilled" && reply.value === true,
        );
    }
    async bind(point: { x: number; y: number }): Promise<WebAnswerTarget> {
        return (await this.capture(point)).read();
    }
    async capture(point: { x: number; y: number }): Promise<WebAnswerCapture> {
        const capturedAt = Date.now();
        if (!this.peers.size && !this.problem) {
            await new Promise<void>((resolve) => {
                const finish = () => {
                    clearTimeout(timer);
                    this.peerWaiters.delete(finish);
                    resolve();
                };
                const timer = setTimeout(finish, 950);
                this.peerWaiters.add(finish);
            });
        }
        if (!this.peers.size)
            throw Error(
                this.problem ||
                    "请在 Chrome 或 Edge 启用 AnnotationCapture 扩展，将受支持的题目置于前台，再开始批注",
            );
        const responses = await Promise.allSettled(
            [...this.peers].map(async (peer) => {
                type Reply = Omit<WebAnswerTarget, "peer"> & {
                    studying?: boolean;
                };
                const r = await this.send<Reply>(
                    peer,
                    {
                        action: "bind",
                        deferred: true,
                        point,
                        capturedAt,
                        partial: true,
                        dropdown: true,
                    },
                    1900,
                );
                if (
                    !r?.token ||
                    typeof r.token !== "string" ||
                    (r.siteId !== undefined &&
                        (typeof r.siteId !== "string" ||
                            !/^[a-z][a-z0-9-]{0,63}$/.test(r.siteId)))
                )
                    throw Error("网页绑定无效");
                const siteId = r.siteId ?? "math-academy";
                const read = async (): Promise<WebAnswerTarget> => {
                    const data = r.deferred
                        ? await this.send<Reply>(
                              peer,
                              { action: "question", token: r.token },
                              4200,
                          )
                        : r;
                    if (
                        data?.token !== r.token ||
                        data.siteId !== r.siteId ||
                        typeof data.context?.question !== "string" ||
                        !Array.isArray(data.context.fields)
                    )
                        throw Error("网页控件未完成加载");
                    return {
                        peer,
                        token: r.token,
                        siteId,
                        context: data.context,
                        partial: data.partial === true,
                        fieldBoxes:
                            data.fieldBoxSpace === "screen"
                                ? data.fieldBoxes
                                : undefined,
                        deferred: r.deferred === true,
                    };
                };
                return {
                    studying:
                        siteId === "math-academy" &&
                        (r.deferred ? r.studying === true : !!r.context),
                    read,
                };
            }),
        );
        const ready = responses.flatMap((r) =>
            r.status === "fulfilled" ? [r.value] : [],
        );
        if (!ready.length && responses[0].status === "rejected")
            throw responses[0].reason;
        if (ready.length !== 1) throw Error("无法确定唯一的活动题目");
        return ready[0];
    }
    async fill(
        target: WebAnswerTarget,
        answers: WebAnswer[],
        overwriteIds: string[] = [],
    ): Promise<WebAnswerPageReceipt | { conflicts: string[] }> {
        const operation = randomUUID();
        type Receipt = WebAnswerPageReceipt | { conflicts: string[] };
        const result = await this.send<Receipt>(
            target.peer,
            {
                action: "fill",
                operation,
                until: Date.now() + 2700,
                token: target.token,
                answers,
                detailed: true,
                overwriteIds,
            },
            6500,
        ).catch((error) => {
            if (!(error instanceof BrowserTimeout) || !target.deferred)
                throw error;
            // Recover a lost acknowledgement without sending the answers twice.
            return this.send<Receipt>(
                target.peer,
                { action: "receipt", token: target.token, operation },
                2000,
            );
        });
        if (result && "conflicts" in result) {
            const pending = new Set(
                target.context.fields
                    .filter(
                        (field) =>
                            field.current &&
                            !overwriteIds.includes(field.id) &&
                            answers.some((answer) => answer.id === field.id),
                    )
                    .map((field) => field.id),
            );
            if (
                !target.partial ||
                !Array.isArray(result.conflicts) ||
                !result.conflicts.length ||
                !result.conflicts.every((id) => pending.delete(id))
            )
                throw Error("网页返回了无效的覆盖冲突");
            return { conflicts: result.conflicts };
        }
        if (!result || result.filled !== answers.length)
            throw Error("网页回读的答题框数量不一致");
        // Older extensions return only the confirmed count.
        if (result.readback === undefined && result.timings === undefined)
            return { filled: result.filled };
        const ids = new Set(answers.map((a) => a.id));
        if (
            !Array.isArray(result.readback) ||
            result.readback.length !== ids.size ||
            !result.readback.every(
                (a) =>
                    typeof a?.value === "string" &&
                    a.value.length > 0 &&
                    ids.delete(a.id),
            )
        )
            throw Error("网页回读的控件标识或内容不完整");
        const timings = result.timings;
        if (
            !timings ||
            ![timings.prepareMs, timings.writeMs, timings.confirmMs].every(
                (t) => Number.isFinite(t) && t >= 0,
            )
        )
            throw Error("网页填答时间回执无效");
        return { filled: result.filled, readback: result.readback, timings };
    }
}
