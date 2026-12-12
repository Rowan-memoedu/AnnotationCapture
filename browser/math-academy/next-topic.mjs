export function installAcademyNextTopic() {
    const task = /^\/tasks\/(\d+)\/(?:topics\/\d+\/[a-z-]+|multisteps\/\d+|tests\/\d+\/completed)\/?$/
        .exec(location.pathname);
    if (!task) return;

    async function read(path) {
        const response = await fetch(path, {
            cache: "no-store",
            mode: "same-origin",
            signal: AbortSignal.timeout(12000),
        });
        if (response.status !== 200 || new URL(response.url).pathname !== path) {
            throw Error("Math Academy task list is unavailable");
        }
        return response;
    }

    function taskLink(href) {
        if (!href) throw Error("Missing Math Academy task link");
        const url = new URL(href, location.origin);
        const id = /^\/tasks\/(\d+)\/(?:topics\/\d+\/[a-z-]+|tests\/\d+(?:\/start)?|(?:multisteps|diagnostics)\/\d+)\/?$/
            .exec(url.pathname)?.[1];
        if (url.origin !== location.origin || !id || id === task[1]) {
            throw Error("Unexpected Math Academy task link");
        }
        return url.href;
    }

    async function nextTaskLink() {
        const home = document.createElement("template");
        home.innerHTML = await (await read("/learn")).text();
        const list = home.content.querySelector("#incompleteTasks");
        if (!list) throw Error("Missing Math Academy task list");

        const first = list.querySelector(".taskUnlocked");
        if (first) return taskLink(first.querySelector("a.taskStartButton[href]")?.getAttribute("href"));
        if (!home.content.querySelector("#selectingTasks")) return null;

        // The dashboard uses this feed while it waits for the next task batch.
        const tasks = await (await read("/api/new-tasks")).json();
        const pending = tasks.find(task => ["Quiz", "Exam", "Supplemental"].includes(task.type)) ?? tasks[0];
        if (!pending) return null;
        const root = `/tasks/${pending.id}`;
        if (pending.type === "Quiz" || pending.type === "Exam") {
            return taskLink(`${root}/tests/${pending.test?.id}/start`);
        }
        if (pending.type === "Placement" || pending.type === "Supplemental") {
            return taskLink(`${root}/diagnostics/${pending.test?.id}`);
        }
        if (pending.type === "Multistep") return taskLink(`${root}/multisteps/${pending.multistep?.id}`);
        return taskLink(`${root}/topics/${pending.topic?.id}/${pending.type.toLowerCase()}`);
    }

    function mount() {
        const id = "annotationcapture-next-topic";
        if (document.getElementById(id)) return;
        const screen = document.getElementById("finalScreen");
        const done = screen?.querySelector('#finalScreen-doneButton, a[href="/learn"]');
        if (!done) return;

        const next = document.createElement("button");
        next.id = id;
        next.type = "button";
        next.textContent = "THE NEXT TOPIC";
        next.style.cssText = "margin-inline-start:12px;min-height:40px;padding:0 1em;font:inherit;border-radius:16px";
        const status = document.createElement("div");
        status.setAttribute("role", "status");
        next.addEventListener("click", async () => {
            next.disabled = true;
            status.textContent = "Finding the next task…";
            try {
                const target = await nextTaskLink();
                if (!target) {
                    status.textContent = "No next task is available yet. You can try again.";
                    next.disabled = false;
                    return;
                }
                if (!/\/completed\/?$/.test(location.pathname) && typeof TaskEvent !== "undefined") {
                    await TaskEvent.postSync("task", "onExit", Number(task[1]));
                }
                status.textContent = "Opening the next task…";
                location.assign(target);
            } catch {
                status.textContent = "Could not open the next task. Try again.";
                next.disabled = false;
            }
        });
        window.addEventListener("pageshow", event => {
            if (!event.persisted) return;
            next.disabled = false;
            status.textContent = "";
        });
        done.after(next, status);
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
    else mount();
}
