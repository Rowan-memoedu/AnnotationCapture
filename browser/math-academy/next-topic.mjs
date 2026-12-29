export function installAcademyNextTopic(focusMode, newDocument) {
    const task = /^\/tasks\/(\d+)\/(?:topics\/\d+\/[a-z-]+|multisteps\/\d+|tests\/\d+\/completed)\/?$/
        .exec(location.pathname);
    const dashboard = /^\/learn\/?$/.test(location.pathname);
    const handoffKey = "annotationcapture.nextTopicPending";
    const controller = Symbol.for("AnnotationCapture.MathAcademy.nextTopic");
    let handoff;
    if (dashboard) {
        if (window[controller]) {
            window[controller](focusMode);
            return;
        }
        try {
            handoff = JSON.parse(sessionStorage.getItem(handoffKey));
            sessionStorage.removeItem(handoffKey);
        } catch {
            return;
        }
        const age = Date.now() - handoff?.time;
        if (!handoff || !/^\d+$/.test(handoff.taskId) || !Number.isFinite(age) || age < 0 || age > 120000 ||
            typeof handoff.automatic !== "boolean" || (handoff.automatic && !focusMode)) return;
    } else if (!task) return;
    const taskId = task?.[1] ?? handoff.taskId;
    if (dashboard) {
        installDashboard();
        return;
    }
    // MA binds this method when it creates the help menu on hover. Keep its
    // question-specific event, but let the extension select the destination tab.
    function installBrushUp() {
        const legacy = typeof HelpMenu !== "undefined";
        const menu = legacy ? HelpMenu : typeof abf !== "undefined" ? abf : undefined;
        const method = legacy ? "onMouseDownReviewTopic" : "zF";
        const report = legacy && typeof TaskEvent !== "undefined" && typeof TaskEvent?.postSync === "function"
            ? (source, id) => TaskEvent.postSync(source, "onReferenceTopic", id)
            : typeof acT === "function" && String(acT.taskId) === taskId && typeof acT.JT === "function"
                ? (source, id) => acT.JT(source, "onReferenceTopic", id) : undefined;
        if (typeof menu !== "function" || !report) return;
        const original = menu.prototype[method];
        const installed = Symbol.for("AnnotationCapture.MathAcademy.brushUp");
        if (typeof original !== "function" || original[installed]) return;
        function brushUp(event) {
            const item = legacy ? this.reviewTopicItem : this.alV;
            if (this.taskType !== "Review" || !event?.isTrusted || event.button !== 0 ||
                event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
                item?.id !== "helpMenu-reviewTopic" ||
                item.dispatchEvent(new Event("annotationcapture-brush-up", {
                    bubbles: true, cancelable: true,
                }))) return original.call(this, event);
            this.hide();
            return report(this.context.type, this.context.id);
        }
        brushUp[installed] = true;
        menu.prototype[method] = brushUp;
    }
    if (/\/topics\/\d+\/review\/?$/.test(location.pathname)) {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", installBrushUp, { once: true });
        } else installBrushUp();
    }
    if (window[controller]) {
        window[controller](focusMode, newDocument);
        return;
    }
    let mounted;
    let resultObserved = performance.getEntriesByType("navigation")[0]?.type === "back_forward";
    window[controller] = (enabled, fresh) => {
        focusMode = enabled;
        if (!enabled) mounted?.cancelAutomatic();
        if (fresh && !newDocument) {
            newDocument = true;
            mounted?.observe(true);
        }
    };

    async function read(path, signal) {
        const response = await fetch(path, {
            cache: "no-store",
            mode: "same-origin",
            redirect: "error",
            signal,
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
        if (url.origin !== location.origin || !id) {
            throw Error("Unexpected Math Academy task link");
        }
        return id === taskId ? null : url.href;
    }

    function generatedLink(pending) {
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

    const pause = (delay = 500) => new Promise(resolve => setTimeout(resolve, delay));

    function dailyXP(home) {
        const named = home.querySelector("#dailyGoalPoints");
        if (named) return named.textContent;
        const goal = home.querySelector("#dailyGoalFrame");
        const points = [...(goal?.querySelectorAll("td,div") ?? [])]
            .map(element => element.textContent.trim())
            .filter(text => /^[\d,]+\s*\/\s*[\d,]+\s*XP$/i.test(text));
        if (new Set(points).size === 1) return points[0];
    }

    function dashboardTask(home) {
        // Recent dashboards put the native destination on each unlocked row.
        const row = home.querySelector('[id^="task-"][data-task-href]');
        if (row) {
            const href = row.getAttribute("data-task-href");
            const targetId = /^\/tasks\/(\d+)\//.exec(new URL(href, location.origin).pathname)?.[1];
            if (!targetId || row.id !== "task-" + targetId) throw Error("Mismatched Math Academy task row");
            return { target: taskLink(href), found: true };
        }
        const list = home.querySelector("#incompleteTasks, #i532");
        if (!list) throw Error("Missing Math Academy task list");
        const first = list.querySelector(".taskUnlocked");
        if (first) return { target: taskLink(first.querySelector("a.taskStartButton[href]")?.getAttribute("href")), found: true };
        return { found: false, selecting: Boolean(home.querySelector("#selectingTasks, #i1013")) };
    }

    function generatedTasks(response) {
        // APIClient now returns a result/error/data envelope, whose data is
        // either the task array or an object containing tasks.
        if (response?.result === true && response.data == null) return [];
        const payload = Array.isArray(response) ? response : response?.result === true ? response.data : undefined;
        const tasks = Array.isArray(payload) ? payload : payload?.tasks;
        if (!Array.isArray(tasks)) throw Error("Unexpected Math Academy task response");
        return tasks;
    }

    async function nextTaskLink(signal) {
        let selecting = false;
        // The completion may have saved before the dashboard has removed this
        // task. Re-read; never advance past a stale first item by guessing.
        for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
            const home = document.createElement("template");
            home.innerHTML = await (await read("/learn", signal)).text();
            const today = dailyXP(home.content);
            if (today) document.dispatchEvent(new CustomEvent("annotationcapture-today-xp", { detail: today }));
            const { target, found, selecting: waiting } = dashboardTask(home.content);
            if (found) {
                if (target) return target;
                if (attempt < 2) await pause();
                continue;
            }
            selecting = waiting;
            break;
        }
        if (!selecting || signal.aborted) return null;
        // The dashboard polls while its next batch is still being generated.
        for (let attempt = 0; attempt < 5 && !signal.aborted; attempt++) {
            const tasks = generatedTasks(await (await read("/api/new-tasks", signal)).json());
            const pending = tasks.find(task => ["Quiz", "Exam", "Supplemental"].includes(task.type)) ??
                tasks.find(task => !task.locked);
            const target = pending && !pending.locked && generatedLink(pending);
            if (target) return target;
            if (attempt < 4) await pause(2000);
        }
        return null;
    }

    function settledXP(screen) {
        // The site's settled amount already includes bonuses, partial credit and penalties.
        const lesson = window.studentLesson;
        const review = window.studentReview;
        if (lesson?.taskId === Number(taskId) && Number.isSafeInteger(lesson.lesson?.pointsAwarded)) {
            return lesson.lesson.pointsAwarded;
        }
        if (review?.taskId === Number(taskId) && Number.isSafeInteger(review.pointsAwarded)) return review.pointsAwarded;

        // Some pages only expose the result message. Never count the possible score.
        function parse(message) {
            message = message.replace(/\s+/g, " ").trim();
            if (message === "No XP were awarded.") return 0;
            const penalty = /^You've been assigned a penalty of (-\d+) XP\b/.exec(message);
            if (penalty) return Number(penalty[1]);
            const partial = /^You've been awarded (\d+) of the task's \d+ XP\.$/.exec(message);
            if (partial) return Number(partial[1]);
            const full = /^You've been awarded all of the task's (\d+) XP(?:, plus a bonus of (\d+) XP[^.]*)?\.$/.exec(message);
            if (full) return Number(full[1]) + Number(full[2] ?? 0);
        }
        const named = document.getElementById("finalScreen-pointsMessage");
        if (named) return parse(named.textContent);
        const points = new Set([...(screen?.querySelectorAll("div, p") ?? [])]
            .map(element => parse(element.textContent)).filter(Number.isSafeInteger));
        if (points.size === 1) return [...points][0];
    }

    function writeTopicXP(target, points) {
        try {
            if (!Number.isSafeInteger(points)) return;
            sessionStorage.setItem("annotationcapture.topicXP", JSON.stringify({
                path: new URL(target).pathname, points, time: Date.now(),
            }));
        } catch {
            // Storage restrictions must not block the site's next task.
        }
    }

    function topicPoints(screen) {
        if (/^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/.test(location.pathname)) return settledXP(screen);
    }

    function installDashboard() {
        const stop = () => {
            observer.disconnect();
            clearTimeout(timer);
        };
        const open = () => {
            try {
                const { target } = dashboardTask(document);
                if (!target) return;
                stop();
                if (handoff.automatic) writeTopicXP(target, handoff.points);
                location.replace(target);
            } catch {
                // The native dashboard may still be rendering or generating tasks.
            }
        };
        const observer = new MutationObserver(open);
        const timer = setTimeout(stop, 120000);
        window[controller] = enabled => { if (!enabled && handoff.automatic) stop(); };
        observer.observe(document, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ["data-task-href", "href", "class", "id"],
        });
        window.addEventListener("pagehide", stop, { once: true });
        open();
    }

    function exitAction() {
        if (/\/completed\/?$/.test(location.pathname)) return () => Promise.resolve();
        if (typeof TaskEvent !== "undefined" && typeof TaskEvent?.postSync === "function") {
            return () => Promise.resolve(TaskEvent.postSync("task", "onExit", Number(taskId)));
        }
        // Current bundles rename the event class, but retain its task identity
        // and callback-based post method. Fall back to the native Continue
        // handler if the page no longer exposes this verified shape.
        if (typeof acT === "function" && String(acT.taskId) === taskId &&
            typeof acT.post === "function" && typeof acT.equal === "function") {
            return () => new Promise((resolve, reject) => acT.post("task", "onExit", Number(taskId), response => {
                if (response?.error) reject(Error(response.error));
                else resolve();
            }));
        }
    }

    function resultControl(screen) {
        const named = screen.querySelector("#finalScreen-doneButton");
        if (named) return named;
        const bar = screen.querySelector("#finalScreen-buttonBar");
        const matches = control => {
            if (control.id === "annotationcapture-next-topic") return false;
            const label = (control.matches("input") ? control.value : control.textContent).trim();
            if (!/^(Continue|Done)$/i.test(label)) return false;
            if (!control.matches("a[href]")) return true;
            const url = new URL(control.href, location.href);
            return url.origin === location.origin && /^\/learn\/?$/.test(url.pathname);
        };
        let done = [...(bar ?? screen).querySelectorAll("a[href], button, [role=button], input[type=button]")].filter(matches);
        if (!done.length && bar) done = [...bar.children].filter(matches);
        if (!done.length) {
            const clickable = [...(bar ?? screen).querySelectorAll("div,span")].filter(control =>
                matches(control) && (typeof control.onclick === "function" || typeof control.onmousedown === "function" ||
                    getComputedStyle(control).cursor === "pointer"));
            done = clickable.filter(control => !clickable.some(other => other !== control && other.contains(control)));
        }
        return done.length === 1 ? done[0] : undefined;
    }

    function resultScreen() {
        const named = document.getElementById("finalScreen");
        if (named) return named;
        // The new bundles generate element IDs. Bind a result to the site's
        // completion text and the native action within the same container.
        const body = document.body;
        if (!body) return;
        if (/\/tests\/\d+\/completed\/?$/.test(location.pathname)) {
            const done = resultControl(body);
            if (done && done.parentElement !== body) return done.parentElement;
        }
        if (!/(?:completed the (?:lesson|review|task)|has been halted due to poor performance)/.test(body.textContent)) return;
        const heading = /^(?:Congratulations! You've completed the (?:lesson|review|task)\.|(?:This lesson|The review|This task) has been halted due to poor performance(?: and has been assigned a penalty)?\.)$/;
        const roots = new Set();
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!heading.test(text.textContent.replace(/\s+/g, " ").trim())) continue;
            for (let root = text.parentElement; root && root !== body; root = root.parentElement) {
                const summary = root.textContent;
                if (/(?:You've been awarded|No XP were awarded\.|assigned a penalty|has been halted due to poor performance)/.test(summary) &&
                    resultControl(root)) {
                    roots.add(root);
                    break;
                }
            }
        }
        if (roots.size === 1) return [...roots][0];
    }

    function mount(screen, done) {
        const id = "annotationcapture-next-topic";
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
            if (advancing?.handoff) {
                clearTimeout(advancing.nativeTimer);
                try { sessionStorage.removeItem(handoffKey); } catch {}
            }
            advancing?.controller.abort();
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
            const request = { automatic, controller: new AbortController() };
            advancing = request;
            const timer = setTimeout(() => {
                if (advancing === request) restoreResult("Could not open the next task. Try again.");
            }, 12000);
            next.disabled = true;
            const feedback = automatic ? progress : status;
            if (automatic) {
                display = [screen.style.getPropertyValue("display"), screen.style.getPropertyPriority("display")];
                screen.style.setProperty("display", "none", "important");
                progress.hidden = false;
            }
            feedback.textContent = "Finding the next task…";
            try {
                const exit = exitAction();
                if (!exit) {
                    // Let the site's own handler save its exit event and load
                    // the dashboard. A one-use handoff opens its first task.
                    sessionStorage.setItem(handoffKey, JSON.stringify({
                        taskId, automatic, points: automatic ? topicPoints(screen) : undefined, time: Date.now(),
                    }));
                    request.handoff = true;
                    feedback.textContent = "Opening the next task…";
                    request.nativeTimer = setTimeout(() => {
                        if (advancing === request) restoreResult("Could not open the next task. Try again.");
                    }, 12000);
                    if (typeof done.onmousedown === "function" && typeof done.onclick !== "function" &&
                        !done.matches("a,button,input")) {
                        done.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
                    } else done.click();
                    return;
                }
                const target = await nextTaskLink(request.controller.signal);
                if (advancing !== request) return;
                if (!target) {
                    restoreResult("No next task is available yet. You can try again.");
                    return;
                }
                exitReport ??= exit().catch(error => {
                    exitReport = undefined;
                    throw error;
                });
                await exitReport;
                if (advancing !== request) return;
                if (request.controller.signal.aborted) throw Error("Next task timed out");
                feedback.textContent = "Opening the next task…";
                if (automatic) {
                    writeTopicXP(target, topicPoints(screen));
                    location.replace(target);
                } else location.assign(target);
            } catch {
                if (advancing === request) restoreResult("Could not open the next task. Try again.");
            } finally {
                clearTimeout(timer);
            }
        }

        const isVisible = () => screen.getClientRects().length > 0 && getComputedStyle(screen).visibility === "visible";
        let wasVisible = isVisible();
        function observeResult(initial = false) {
            const visible = isVisible();
            const justShown = visible && !wasVisible;
            wasVisible = visible;
            if (resultObserved || !visible || (!initial && !justShown)) return;
            resultObserved = true;
            if (focusMode) void advance(true);
        }
        next.addEventListener("click", () => { void advance(false); });
        return {
            screen, done, next,
            observe: observeResult,
            restore: restoreResult,
            cancelAutomatic: () => { if (advancing?.automatic) restoreResult(); },
            dispose() {
                restoreResult();
                next.remove();
                status.remove();
                progress.remove();
            },
        };
    }

    function reconcile() {
        const screen = mounted?.screen.isConnected && mounted.done.isConnected ? mounted.screen : resultScreen();
        const done = screen && resultControl(screen);
        if (mounted && (mounted.screen !== screen || mounted.done !== done || !mounted.next.isConnected)) {
            mounted.dispose();
            mounted = undefined;
        }
        if (screen && done && !mounted) {
            mounted = mount(screen, done);
            mounted.observe(newDocument);
        } else mounted?.observe();
    }
    // Lesson and Review can insert or replace the result after their initial
    // render, or show it by changing an ancestor's class.
    const observer = new MutationObserver(records => {
        if (!mounted || !mounted.screen.isConnected || !mounted.next.isConnected ||
            records.some(({target}) => target.contains(mounted.screen) || mounted.screen.contains(target))) {
            reconcile();
        }
    });
    observer.observe(document, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["style", "hidden", "class", "aria-hidden"],
    });
    reconcile();
    window.addEventListener("pageshow", event => {
        if (event.persisted) mounted?.restore();
    });
}
