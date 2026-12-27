import type {
    LoginSession,
    PublicConfig,
    ToolConfigInput,
} from "../../lib/annotation";
import type { AnnotationConfig } from "./annotationConfig";
import type { WebAnswerBridge } from "./webAnswerBridge";

const shared = [
    "penColor",
    "penWidth",
    "pressureEnabled",
    "pressureSensitivity",
    "scribbleEnabled",
    "holdShapeEnabled",
    "drawingStyles",
    "lassoRule",
    "formulaFont",
    "outputFormat",
    "calculatorDecimalPlaces",
    "overwriteWebAnswers",
    "ocrProvider",
    "showMagnifier",
    "exitAfterRecognition",
] as const;

export function boardFields(
    input: Partial<PublicConfig>,
    previous?: Partial<PublicConfig>,
): ToolConfigInput {
    return Object.fromEntries(
        shared
            .filter(
                (key) =>
                    input[key] !== undefined &&
                    JSON.stringify(input[key]) !==
                        JSON.stringify(previous?.[key]),
            )
            .map((key) => [key, input[key]]),
    );
}

export class BoardLink {
    private running = false;
    private pending = false;
    private saved?: Partial<PublicConfig>;
    private owner?: string;
    private epoch = 0;
    constructor(
        private config: AnnotationConfig,
        private bridge: WebAnswerBridge,
        private base: string,
        private refresh: () => Promise<void>,
        private openPanel: () => void,
    ) {}
    private async post<T>(
        route: string,
        body: object,
        token?: string,
    ): Promise<T> {
        const response = await fetch(`${this.base}/whiteboard/${route}`, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(8000),
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw Error("白板授权或偏好暂不可用");
        return (await response.json()) as T;
    }
    logout() {
        this.epoch++;
        const token = this.config.session()?.token;
        if (token) void this.post("logout", {}, token).catch(() => {});
        this.saved = undefined;
        this.owner = undefined;
    }
    changed() {
        this.epoch++;
        void this.sync();
    }
    async sync() {
        if (this.running) {
            this.pending = true;
            return;
        }
        this.running = true;
        const epoch = this.epoch;
        try {
            let session = this.config.session();
            const peers = await this.bridge.boardPeers({
                query: true,
                version: this.config.public().version,
            });
            if (peers.some((peer) => peer.requestPanel)) this.openPanel();
            if (epoch !== this.epoch) return;
            if (!session && !this.config.boardLinkBlocked()) {
                const accounts = new Set(
                    peers.map((peer) => peer.account).filter(Boolean),
                );
                if (accounts.size !== 1) return;
                const [account] = accounts;
                const offers = await this.bridge.boardPeers({
                    request: account,
                });
                const grant = offers.find(
                    (peer) => peer.account === account && peer.grant,
                )?.grant;
                if (!grant || epoch !== this.epoch) return;
                const login = await this.post<LoginSession>("claim", { grant });
                if (
                    epoch !== this.epoch ||
                    this.config.session() ||
                    this.config.boardLinkBlocked() ||
                    login.accountId !== account ||
                    !login.token
                )
                    return;
                session = {
                    token: login.token,
                    label: login.label,
                    accountId: login.accountId,
                };
                this.config.saveSession(session);
                await this.refresh();
            }
            if (
                !session ||
                this.config.session()?.token !== session.token ||
                this.config.boardLinkBlocked()
            )
                return;
            if (this.owner !== session.accountId) {
                this.saved = undefined;
                this.owner = session.accountId;
            }
            const current = this.config.public();
            const changes = this.saved ? boardFields(current, this.saved) : {};
            let result = await this.post<{
                preferences: Partial<PublicConfig>;
            }>("settings", { changes }, session.token);
            if (!this.saved && !Object.keys(result.preferences).length)
                result = await this.post(
                    "settings",
                    { changes: boardFields(current) },
                    session.token,
                );
            if (
                this.config.session()?.token !== session.token ||
                epoch !== this.epoch
            )
                return;
            const delta = boardFields(result.preferences, current);
            if (Object.keys(delta).length) {
                this.config.saveTools(delta);
                await this.refresh();
            }
            this.saved = this.config.public();
            const inactive = peers.filter(
                (peer) => !peer.account && !peer.blocked,
            );
            for (const _peer of inactive) {
                const offer = await this.post<{ grant: string }>(
                    "grant",
                    {},
                    session.token,
                );
                if (
                    this.config.session()?.token !== session.token ||
                    epoch !== this.epoch
                )
                    return;
                await this.bridge.boardPeers({
                    grant: offer.grant,
                    account: session.accountId,
                });
            }
        } catch {
            // Offline mode retains local preferences. Only retry on the next heartbeat.
        } finally {
            this.running = false;
            if (this.pending) {
                this.pending = false;
                void this.sync();
            }
        }
    }
}
