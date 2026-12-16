export function installAcademyNextTopic(focusMode, newDocument) {
    const task = /^\/tasks\/(\d+)\/(?:topics\/\d+\/[a-z-]+|multisteps\/\d+|tests\/\d+\/completed)\/?$/
        .exec(location.pathname);
    if (!task) return;
    // MA binds this method when it creates the help menu on hover. Keep its
    // question-specific event, but let the extension select the destination tab.
    function installBrushUp() {
        if (typeof HelpMenu === "undefined") return;
        const original = HelpMenu.prototype.onMouseDownReviewTopic;
        const installed = Symbol.for("AnnotationCapture.MathAcademy.brushUp");
        if (typeof original !== "function" || original[installed]) return;
        function brushUp(event) {
            if (this.taskType !== "Review" || !event?.isTrusted || event.button !== 0 ||
                event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
                this.reviewTopicItem.dispatchEvent(new Event("annotationcapture-brush-up", {
                    bubbles: true, cancelable: true,
                }))) return original.call(this, event);
            this.hide();
            return TaskEvent.postSync(this.context.type, "onReferenceTopic", this.context.id);
        }
        brushUp[installed] = true;
        HelpMenu.prototype.onMouseDownReviewTopic = brushUp;
    }
    if (/\/topics\/\d+\/review\/?$/.test(location.pathname)) {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", installBrushUp, { once: true });
        } else installBrushUp();
    }
    const controller = Symbol.for("AnnotationCapture.MathAcademy.nextTopic");
    if (window[controller]) {
        window[controller](focusMode, newDocument);
        return;
    }
    let enableInitialResult;
    let cancelAutomatic;
    window[controller] = (enabled, fresh) => {
        focusMode = enabled;
        if (!enabled) cancelAutomatic?.();
        if (fresh && !newDocument) {
            newDocument = true;
            enableInitialResult?.();
        }
    };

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
        const today = home.content.querySelector("#dailyGoalPoints")?.textContent;
        if (today) document.dispatchEvent(new CustomEvent("annotationcapture-today-xp", { detail: today }));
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

    function settledXP() {
        // The site's settled amount already includes bonuses, partial credit and penalties.
        const lesson = window.studentLesson;
        const review = window.studentReview;
        if (lesson?.taskId === Number(task[1])) return lesson.lesson?.pointsAwarded;
        if (review?.taskId === Number(task[1])) return review.pointsAwarded;

        // Some pages only expose the result message. Never count the possible score.
        const message = document.getElementById("finalScreen-pointsMessage")?.textContent
            .replace(/\s+/g, " ").trim();
        if (!message) return;
        if (message === "No XP were awarded.") return 0;
        const penalty = /^You've been assigned a penalty of (-\d+) XP\b/.exec(message);
        if (penalty) return Number(penalty[1]);
        const partial = /^You've been awarded (\d+) of the task's \d+ XP\.$/.exec(message);
        if (partial) return Number(partial[1]);
        const full = /^You've been awarded all of the task's (\d+) XP(?:, plus a bonus of (\d+) XP[^.]*)?\.$/.exec(message);
        if (full) return Number(full[1]) + Number(full[2] ?? 0);
    }

    function passTopicXP(target) {
        if (!/^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/.test(location.pathname)) return;
        try {
            const points = settledXP();
            if (!Number.isSafeInteger(points)) return;
            sessionStorage.setItem("annotationcapture.topicXP", JSON.stringify({
                path: new URL(target).pathname, points, time: Date.now(),
            }));
        } catch {
            // Storage restrictions must not block the site's next task.
        }
    }

    function mount() {
        const id = "annotationcapture-next-topic";
        const screen = document.getElementById("finalScreen");
        const done = screen?.querySelector('#finalScreen-doneButton, a[href="/learn"]');
        if (!done) return false;
        const previous = document.getElementById(id);
        if (previous) {
            const previousStatus = previous.nextElementSibling;
            if (previousStatus?.matches('div[role="status"]')) previousStatus.remove();
            previous.remove();
        }

        const next = document.createElement("button");
        next.id = id;
        next.type = "button";
        next.textContent = "THE NEXT TOPIC";
        next.style.cssText = "margin-inline-start:12px;min-height:40px;padding:0 1em;font:inherit;border-radius:16px";
        const status = document.createElement("div");
        status.setAttribute("role", "status");
        const progress = document.createElement("div");
        progress.setAttribute("role", "status");
        progress.hidden = true;
        progress.style.cssText = "margin:2rem auto;width:min(calc(100% - 2rem),36rem);text-align:center;font:inherit";
        screen.after(progress);
        done.after(next, status);

        let advancing;
        let display;
        let exitReport;
        function restoreResult(message = "") {
            advancing = undefined;
            if (display) {
                screen.style.setProperty("display", ...display);
                display = undefined;
            }
            progress.hidden = true;
            progress.textContent = "";
            status.textContent = message;
            next.disabled = false;
        }

        async function advance(automatic) {
            if (advancing) return;
            const request = { automatic };
            advancing = request;
            next.disabled = true;
            const feedback = automatic ? progress : status;
            if (automatic) {
                display = [screen.style.getPropertyValue("display"), screen.style.getPropertyPriority("display")];
                screen.style.setProperty("display", "none", "important");
                progress.hidden = false;
            }
            feedback.textContent = "Finding the next task…";
            try {
                const target = await nextTaskLink();
                if (advancing !== request) return;
                if (!target) {
                    restoreResult("No next task is available yet. You can try again.");
                    return;
                }
                if (!/\/completed\/?$/.test(location.pathname) && typeof TaskEvent !== "undefined") {
                    exitReport ??= TaskEvent.postSync("task", "onExit", Number(task[1])).catch(error => {
                        exitReport = undefined;
                        throw error;
                    });
                    await exitReport;
                }
                if (advancing !== request) return;
                feedback.textContent = "Opening the next task…";
                if (automatic) {
                    passTopicXP(target);
                    location.replace(target);
                } else location.assign(target);
            } catch {
                if (advancing === request) restoreResult("Could not open the next task. Try again.");
            }
        }

        const isVisible = () => screen.getClientRects().length > 0 && getComputedStyle(screen).visibility === "visible";
        let wasVisible = isVisible();
        let resultObserved = false;
        function observeResult() {
            if (resultObserved || !isVisible()) return;
            resultObserved = true;
            if (focusMode) void advance(true);
        }
        const reveal = new MutationObserver(() => {
            const visible = isVisible();
            const justShown = visible && !wasVisible;
            wasVisible = visible;
            if (justShown) observeResult();
        });
        reveal.observe(screen, { attributes: true, attributeFilter: ["style", "hidden", "class"] });
        enableInitialResult = observeResult;
        cancelAutomatic = () => { if (advancing?.automatic) restoreResult(); };
        if (newDocument) observeResult();

        next.addEventListener("click", () => { void advance(false); });
        window.addEventListener("pageshow", event => {
            if (event.persisted) restoreResult();
        });
        return true;
    }

    if (!mount() && document.readyState === "loading") {
        const loading = new MutationObserver(() => { if (mount()) loading.disconnect(); });
        loading.observe(document, { childList: true, subtree: true });
        document.addEventListener("DOMContentLoaded", () => {
            loading.disconnect();
            if (!document.getElementById("annotationcapture-next-topic")) mount();
        }, { once: true });
    }
}
