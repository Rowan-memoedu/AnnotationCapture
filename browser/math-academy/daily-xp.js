(() => {
    const study = /^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/;
    const returnPage = /^\/(?:topics\/\d+(?:\/(?:lesson|listen|review))?|courses(?:\/\d+(?:\/outline)?)?)\/?$/;
    const lastTopic = chrome.extension.inIncognitoContext ? "academyPrivateTopic" : "academyLastTopic";

    const id = "annotationcapture-daily-xp";
    // A DOM id is also a named Window property, even in a new isolated
    // world. Only the controller from this world proves we are installed.
    const dock = Symbol.for("annotation.whiteboard.academyDock");
    if (globalThis[dock]) return;
    document.getElementById(id)?.remove();
    const host = document.createElement("div");
    host.id = id;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <style>
            /* Hallmark · component: daily XP · theme: Math Academy
             * states: default · hover · focus · active · disabled · loading · error · success */
            :host {
                --color-accent: #096bb7;
                position: fixed !important;
                right: 0 !important;
                top: 50% !important;
                transform: translateY(-50%);
                z-index: 2147483647 !important;
                display: flex;
                align-items: center;
                gap: 6px;
                font: 15px/1.15 "Futura Light", "Trebuchet MS", Arial, sans-serif;
            }
            button, output { box-sizing: border-box; font: inherit; }
            button {
                width: 44px;
                height: 36px;
                border: 0;
                border-radius: 18px 0 0 18px;
                background: var(--color-accent);
                color: white;
                cursor: pointer;
            }
            @media (hover: hover) { button:hover { background: #075995; } }
            button:active { background: #064777; }
            button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
            button:disabled { opacity: .5; cursor: not-allowed; }
            button[aria-expanded=true]::before {
                content: "";
                display: inline-block;
                width: 8px;
                height: 8px;
                border: solid currentColor;
                border-width: 2px 2px 0 0;
                transform: rotate(45deg);
            }
            output {
                padding: 8px 14px;
                border: 1px solid #e0e0e0;
                border-radius: 17px;
                background: white;
                color: var(--color-accent);
                box-shadow: 0 2px 6px rgb(0 0 0 / 12%);
                white-space: nowrap;
                font-variant-numeric: tabular-nums;
            }
            output[data-loading] { color: #606060; }
            output[data-change] { color: #606060; font-weight: bold; }
            output[data-change=gain] { color: green; }
            output[data-error], output[data-change=loss] { color: #b3261e; }
            :host([data-tools]) { gap: 0; }
            :host([data-tools]) output { margin-right: 6px; }
            :host([data-tools]) button { height: 42px; }
            :host([data-tools]) #board {
                display: grid;
                place-items: center;
                width: 42px;
                border-radius: 15px 0 0 15px;
                box-shadow: 0 3px 12px #10355026;
            }
            #board span { width: 22px; height: 22px; mask: center / contain no-repeat; background: currentColor; }
            :host([data-tools]) button:not([hidden]) + #board {
                border-radius: 0;
                border-left: 1px solid #ffffff42;
            }
            :host([data-tools]) button:not([hidden]) { opacity: 1; pointer-events: auto; }
            :host([data-tools]) button[hidden] { display: none !important; }
            :host([data-drawing]) { gap: 0; }
            @media (max-width: 759px) {
                :host([data-drawing]) { top: 25% !important; }
            }
        </style>
        <output id="today" hidden aria-live="polite"></output>
        <button type="button" aria-label="Today's XP" title="Today's XP"
            aria-controls="today" aria-expanded="false">XP</button>
    `;
    const button = root.querySelector("button");
    const output = root.querySelector("output");
    const attach = Symbol.for("annotation.whiteboard.academyAttach");
    // The study page owns the route-specific actions. The common host owns the
    // drawing button and uses its own fallback on pages without an XP/Topic tool.
    const syncDock = () => globalThis[attach]?.(host.isConnected ? {host,root,close} : null);
    globalThis[dock] = syncDock;

    const cacheKey = "academyDailyXP";
    const shareCache = !chrome.extension.inIncognitoContext;
    let cached;
    let pending;
    let current;
    const today = () => new Date().toDateString();
    const cachedXP = () => cached?.day === today() ? cached.value : undefined;

    function showXP(value) {
        output.removeAttribute("data-loading");
        output.removeAttribute("data-error");
        if (output.textContent !== value) output.textContent = value;
    }

    function acceptCache(entry) {
        if (entry && (entry.day !== today() || !/^\d+XP$/.test(entry.value) ||
            !Number.isFinite(entry.time) || entry.time < (cached?.time ?? 0))) return;
        cached = entry;
        if (current && !output.hasAttribute("data-change") && cachedXP()) showXP(cached.value);
    }

    function savePoints(text, time = Date.now()) {
        const earned = /^(\d{1,3}(?:,\d{3})*|\d+)(?:\s*\/\s*[\d,]+)?\s*XP$/i.exec(text?.trim())?.[1];
        if (!earned || new Date(time).toDateString() !== today()) return false;
        if (time < (cached?.time ?? 0)) return true;
        const entry = { day: today(), time, value: earned.replaceAll(",", "") + "XP" };
        acceptCache(entry);
        if (shareCache) void chrome.storage.local.set({ [cacheKey]: entry }).catch(() => {});
        return true;
    }

    function dashboardPoints(root) {
        const named = root.querySelector("#dailyGoalPoints");
        if (named) return named.textContent;
        const goal = root.querySelector("#dailyGoalFrame");
        const points = [...(goal?.querySelectorAll("td,div") ?? [])]
            .map(element => element.textContent.trim())
            .filter(text => /^[\d,]+\s*\/\s*[\d,]+\s*XP$/i.test(text));
        if (new Set(points).size === 1) return points[0];
    }

    async function refreshXP(request) {
        const timeout = setTimeout(() => request.controller.abort(), 12000);
        try {
            const response = await fetch("/learn", {
                mode: "same-origin", redirect: "error", cache: "no-store", signal: request.controller.signal,
            });
            if (response.status !== 200) return false;
            const home = document.createElement("template");
            home.innerHTML = await response.text();
            if (request.controller.signal.aborted) return false;
            return savePoints(dashboardPoints(home.content), request.time);
        } catch {
            return false;
        } finally {
            clearTimeout(timeout);
        }
    }

    function prepareXP() {
        if (pending && (!pending.done || Date.now() - pending.time < 3000)) return pending;
        pending = { time: Date.now(), controller: new AbortController() };
        const read = pending;
        read.result = refreshXP(read).then(ok => {
            read.done = true;
            if (!ok && pending === read) pending = undefined;
            return ok;
        });
        return pending;
    }

    function close() {
        current?.abort();
        current = undefined;
        output.hidden = true;
        output.textContent = "";
        output.removeAttribute("data-change");
        output.removeAttribute("data-loading");
        output.removeAttribute("aria-label");
        if (returning) {
            if (!destination) {host.remove();syncDock();}
            return;
        }
        button.setAttribute("aria-label", "Today's XP");
        button.title = "Today's XP";
        button.textContent = "XP";
        button.setAttribute("aria-expanded", "false");
    }

    async function open(change) {
        const request = new AbortController();
        current = request;
        const { signal } = request;
        if (!returning) {
            button.setAttribute("aria-expanded", "true");
            button.textContent = "";
        }
        output.removeAttribute("data-error");
        output.hidden = false;
        document.addEventListener("click", event => {
            if (!event.composedPath().includes(host)) close();
        }, { capture: true, signal });
        document.addEventListener("keydown", event => {
            if (event.key === "Escape") close();
        }, { capture: true, signal });
        window.addEventListener("pagehide", close, { signal });

        if (change !== undefined) {
            if (!returning) {
                button.setAttribute("aria-label", "Close XP");
                button.title = "Close XP";
            }
            output.setAttribute("aria-busy", "false");
            output.dataset.change = change > 0 ? "gain" : change < 0 ? "loss" : "zero";
            output.textContent = (change > 0 ? "+" : "") + change + " XP";
            output.setAttribute("aria-label", "Previous Topic: " + output.textContent);
            const timer = setTimeout(close, 5000);
            signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
            return;
        }

        output.setAttribute("aria-busy", "true");
        if (cachedXP()) showXP(cached.value);
        else {
            output.setAttribute("data-loading", "");
            output.textContent = "…";
        }
        const read = prepareXP();
        pending = undefined;
        signal.addEventListener("abort", () => read.controller.abort(), { once: true });
        const ok = await read.result;
        if (current !== request) return;
        if (!ok && !cachedXP()) {
            output.removeAttribute("data-loading");
            output.setAttribute("data-error", "");
            output.textContent = "XP unavailable";
        }
        output.setAttribute("aria-busy", "false");
    }

    let destination;
    let revision = 0;
    let returning = false;
    function takeTopicXP() {
        const key = "annotationcapture.topicXP";
        try {
            const value = sessionStorage.getItem(key);
            if (!value) return;
            sessionStorage.removeItem(key);
            const { path, time, points } = JSON.parse(value);
            const age = Date.now() - time;
            if (path === location.pathname && path.startsWith("/tasks/") &&
                age >= 0 && age < 60000 && Number.isSafeInteger(points)) return points;
        } catch {
            // A missing or unreadable handoff leaves the normal XP control unchanged.
        }
    }

    function showReturn(path) {
        // Only a task with an actual study route can become a return destination.
        destination = academyTaskPath(path) ? path : null;
        button.hidden = !destination;
        if (!destination && !current) {
            host.remove();
            syncDock();
            return;
        }
        button.removeAttribute("aria-expanded");
        button.removeAttribute("aria-controls");
        button.setAttribute("aria-label", "Return to last Topic");
        button.title = "Return to last Topic";
        button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" style="display:block;margin:auto" aria-hidden="true"><path d="M9 4 3 10l6 6M3 10h12a6 6 0 0 1 6 6v3" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>';
        if (!host.isConnected) document.documentElement.append(host);
        syncDock();
    }

    function remember() {
        if (academyTaskPath(location.pathname) && !document.hidden && chrome.runtime.id) {
            void chrome.runtime.sendMessage("academy-remember-task").catch(() => {});
        }
    }

    function render(change) {
        const version = ++revision;
        pending?.controller.abort();
        pending = undefined;
        returning = false;
        destination = null;
        close();
        host.remove();
        remember();
        if (study.test(location.pathname)) {
            button.hidden = false;
            button.setAttribute("aria-controls", "today");
            document.documentElement.append(host);
            if (shareCache) void chrome.storage.local.get(cacheKey).then(values => {
                if (version === revision && values[cacheKey]) acceptCache(values[cacheKey]);
            }).catch(() => {});
            if (change !== undefined) open(change);
        } else if (/^\/(?:login|logout)\/?$/.test(location.pathname)) {
            cached = undefined;
            void chrome.runtime.sendMessage("academy-clear-task").catch(() => {});
        } else if (/^\/learn\/?$/.test(location.pathname)) {
            savePoints(dashboardPoints(document));
        } else if (returnPage.test(location.pathname)) {
            returning = true;
            void chrome.runtime.sendMessage("academy-last-task").then(path => {
                if (revision === version) showReturn(path);
            }).catch(() => {});
        } else if (change !== undefined) {
            // A task such as a quiz can receive the XP popup without a return button.
            returning = true;
            open(change);
            showReturn(null);
        }
        syncDock();
    }

    chrome.storage.onChanged.addListener((changes, area) => {
        if (shareCache && area === "local" && changes[cacheKey]) {
            const entry = changes[cacheKey].newValue;
            if (!entry) {
                pending?.controller.abort();
                pending = undefined;
                if (current && !output.hasAttribute("data-change")) close();
            }
            acceptCache(entry);
        }
        if (area === "local" && changes[lastTopic] && returning && returnPage.test(location.pathname)) {
            revision++;
            showReturn(changes[lastTopic].newValue);
        }
    });
    button.addEventListener("pointerenter", () => {
        if (!current && !returning && study.test(location.pathname)) prepareXP();
    });
    document.addEventListener("annotationcapture-today-xp", event => {
        if (typeof event.detail === "string" && study.test(location.pathname)) savePoints(event.detail);
    });
    document.addEventListener("annotationcapture-brush-up", event => {
        if (event.target.id !== "helpMenu-reviewTopic" || !navigator.userActivation.isActive ||
            !chrome.runtime.id || !/^\/tasks\/\d+\/topics\/\d+\/review\/?$/.test(location.pathname)) return;
        void chrome.runtime.sendMessage("academy-brush-up").catch(() => {});
        event.preventDefault();
    });
    button.addEventListener("click", async () => {
        if (destination) {
            button.disabled = true;
            try {
                await chrome.runtime.sendMessage("academy-return-topic");
            } catch {
                // Keep the read-only page intact if the extension was reloaded.
            } finally {
                button.disabled = false;
            }
        } else if (current) close();
        else open();
    });
    document.addEventListener("visibilitychange", remember);
    window.addEventListener("pageshow", event => { if (event.persisted) render(); });
    window.navigation?.addEventListener("currententrychange", event => {
        if (new URL(event.from.url).pathname !== location.pathname) render();
    });
    render(takeTopicXP());
})();
