(() => {
    if (!/^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/.test(location.pathname)) return;

    const id = "annotationcapture-daily-xp";
    const previous = document.getElementById(id);
    // An extension update leaves the old DOM behind but replaces the isolated world.
    if (previous && previous === globalThis[id]) return;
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
            output[data-error] { color: #a32722; }
        </style>
        <output id="today" hidden aria-live="polite"></output>
        <button type="button" aria-label="Today's XP" title="Today's XP"
            aria-controls="today" aria-expanded="false">XP</button>
    `;
    const button = root.querySelector("button");
    const output = root.querySelector("output");
    document.body.append(host);

    let current;
    function close() {
        current?.abort();
        current = undefined;
        output.hidden = true;
        output.textContent = "";
        button.textContent = "XP";
        button.setAttribute("aria-expanded", "false");
    }

    async function open() {
        const request = new AbortController();
        current = request;
        const { signal } = request;
        button.setAttribute("aria-expanded", "true");
        button.textContent = "";
        output.removeAttribute("data-error");
        output.setAttribute("aria-busy", "true");
        output.textContent = "…";
        output.hidden = false;
        document.addEventListener("click", event => {
            if (!event.composedPath().includes(host)) close();
        }, { capture: true, signal });
        document.addEventListener("keydown", event => {
            if (event.key === "Escape") close();
        }, { capture: true, signal });
        window.addEventListener("pagehide", close, { signal });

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

    button.addEventListener("click", () => current ? close() : open());
})();
