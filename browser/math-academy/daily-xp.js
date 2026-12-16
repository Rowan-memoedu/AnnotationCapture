(() => {
    const study = /^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/;
    const lastTopic = "academyLastTopic";

    const id = "annotationcapture-daily-xp";
    const previous = document.getElementById(id);
    // An extension update leaves the old DOM behind but replaces the isolated world.
    if (globalThis[id]) return;
    previous?.remove();
    const host = document.createElement("div");
    host.id = id;
    globalThis[id] = host;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <style>
            /* Hallmark · component: daily XP · theme: Math Academy
             * states: default · hover · focus · active · disabled · loading · error · success */
            :host {
                --color-accent: #096bb7;
                position: fixed;
                right: 0;
                top: 50%;
                transform: translateY(-50%);
                z-index: 100;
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
            output[aria-busy=true] { color: #606060; }
            output[data-change] { color: #606060; font-weight: bold; }
            output[data-change=gain] { color: green; }
            output[data-error], output[data-change=loss] { color: #b3261e; }
        </style>
        <output id="today" hidden aria-live="polite"></output>
        <button type="button" aria-label="Today's XP" title="Today's XP"
            aria-controls="today" aria-expanded="false">XP</button>
    `;
    const button = root.querySelector("button");
    const output = root.querySelector("output");

    let current;
    function close() {
        current?.abort();
        current = undefined;
        output.hidden = true;
        output.textContent = "";
        output.removeAttribute("data-change");
        output.removeAttribute("aria-label");
        if (returning) {
            if (!destination) host.remove();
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
        output.textContent = "…";
        const read = new AbortController();
        signal.addEventListener("abort", () => read.abort(), { once: true });
        const timeout = setTimeout(() => read.abort(), 12000);
        try {
            const response = await fetch("/learn", {
                mode: "same-origin", redirect: "error", cache: "no-store", signal: read.signal,
            });
            if (response.status !== 200) throw Error();
            const home = document.createElement("template");
            home.innerHTML = await response.text();
            const points = home.content.querySelector("#dailyGoalPoints")?.textContent.trim();
            const earned = /^(\d{1,3}(?:,\d{3})*|\d+)(?:\s*\/\s*[\d,]+)?\s*XP$/i.exec(points)?.[1];
            if (!earned) throw Error();
            if (current === request) output.textContent = earned.replaceAll(",", "") + "XP";
        } catch {
            if (current === request) {
                output.setAttribute("data-error", "");
                output.textContent = "XP unavailable";
            }
        } finally {
            clearTimeout(timeout);
            if (current === request) output.setAttribute("aria-busy", "false");
        }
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
        destination = typeof path === "string" && study.test(path) ? path : null;
        button.hidden = !destination;
        if (!destination && !current) {
            host.remove();
            return;
        }
        button.removeAttribute("aria-expanded");
        button.removeAttribute("aria-controls");
        button.setAttribute("aria-label", "Return to last Topic");
        button.title = "Return to last Topic";
        button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" style="display:block;margin:auto" aria-hidden="true"><path d="M9 4 3 10l6 6M3 10h12a6 6 0 0 1 6 6v3" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>';
        if (!host.isConnected) document.body.append(host);
    }

    function remember() {
        if (study.test(location.pathname) && !document.hidden && chrome.runtime.id) {
            void chrome.storage.local.set({ [lastTopic]: location.pathname }).catch(() => {});
        }
    }

    function render(change) {
        const version = ++revision;
        returning = false;
        destination = null;
        close();
        host.remove();
        if (study.test(location.pathname)) {
            button.hidden = false;
            button.setAttribute("aria-controls", "today");
            document.body.append(host);
            remember();
            if (change !== undefined) open(change);
        } else if (/^\/(?:login|logout)\/?$/.test(location.pathname)) {
            void chrome.storage.local.remove(lastTopic).catch(() => {});
        } else if (!/^\/learn\/?$/.test(location.pathname)) {
            returning = true;
            if (change !== undefined) {
                open(change);
                showReturn(null);
            }
            void chrome.storage.local.get(lastTopic).then(values => {
                if (revision === version) showReturn(values[lastTopic]);
            }).catch(() => {});
        }
    }

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[lastTopic] && returning) {
            revision++;
            showReturn(changes[lastTopic].newValue);
        }
    });
    button.addEventListener("click", () => {
        if (destination) location.assign(location.origin + destination);
        else if (current) close();
        else open();
    });
    document.addEventListener("visibilitychange", remember);
    window.addEventListener("pageshow", event => { if (event.persisted) render(); });
    window.navigation?.addEventListener("currententrychange", event => {
        if (new URL(event.from.url).pathname !== location.pathname) render();
    });
    render(takeTopicXP());
})();
