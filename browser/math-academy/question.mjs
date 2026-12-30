// chrome.scripting runs this function in the bound Math Academy document.
export async function academyQuestion(expected = null, answers = [], detailed = false, options = {}) {
    const loading = (message) => Object.assign(Error(message), { loading: true });
    const fieldSelector = '.mq-editable-field, input:not([type]), input[type="text"], input[type="number"], textarea';
    const visible = (el) => el?.isConnected && el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden";
    const editable = (el) => visible(el) && !el.closest("[inert]") &&
        !el.matches(":disabled,[readonly],[aria-disabled=true]") &&
        el.closest(".mq-textarea,.mq-editable-field") === (el.matches(".mq-editable-field") ? el : null);

    function stepRoot(step, multistep) {
        const id = multistep ? step?.number : step?.id;
        return id == null ? null : document.getElementById("step-" + id);
    }

    function inViewport(root) {
        if (!visible(root) || root.closest("[inert]")) return false;
        const box = root.getBoundingClientRect();
        return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
    }

    // Reading or scrolling through an explanation can move activity.step away
    // from the answering widget. Only select a question owned by this activity.
    function answeringStep(activity, multistep) {
        if (!activity || activity.done === true) return;
        const cursor = activity.step;
        const steps = Array.isArray(activity.steps) ? activity.steps : [cursor];
        const cursorBelongs = !multistep || steps.includes(cursor);
        const pending = step => {
            if (!step || step.unlocked === false) return false;
            const widget = step.questionWidget;
            if (multistep && (!step.question || (widget?.answerSubmitted ?? Boolean(step.question.answer)))) return false;
            if (widget?.answerSubmitted) return false;
            return Boolean(widget || step.question);
        };
        if (cursorBelongs && pending(cursor) && inViewport(stepRoot(cursor, multistep))) return cursor;
        const candidates = steps.filter(step => pending(step) && (!multistep || step.unlocked === true) &&
            inViewport(stepRoot(step, multistep)));
        if (candidates.length === 1) return candidates[0];
        // An off-screen current question may still be intentionally bound to the
        // current activity. Do not guess if there is more than one candidate.
        if (!candidates.length && cursorBelongs && pending(cursor)) return cursor;
    }

    // Some Lesson and Review bundles no longer publish the activity or widget
    // under stable names. Match the task, topic, current step AND its own UI.
    // Never call getters on the window or depend on the generated bundle names.
    const data = (object, key) => object == null ? undefined : Object.getOwnPropertyDescriptor(object, key)?.value;
    function routeIdentity(value, path, requireIds) {
        if (!value || !path) return false;
        const model = data(value,path[3]);
        const task = [data(value,"taskId"),data(model,"taskId"),data(data(value,"task"),"id")].filter(id=>id!=null);
        const topic = [data(value,"topicId"),data(model,"topicId"),data(data(value,"topic"),"id"),
            data(data(model,"topic"),"id")].filter(id=>id!=null);
        return (!requireIds || task.length && topic.length) && task.every(id=>String(id)===path[1]) &&
            topic.every(id=>String(id)===path[2]);
    }
    function boundActivity(named) {
        const path = /^\/tasks\/(\d+)\/topics\/(\d+)\/(lesson|review)\/?$/.exec(location.pathname);
        if (!path) return;
        const candidates = new Set();
        const conflicts = new Set();
        function consider(value) {
            if (!value || typeof value !== "object") return;
            const model = data(value, path[3]);
            const steps = data(value, "steps") ?? data(model, "steps");
            if (!Array.isArray(steps) || !steps.length) return;
            if (routeIdentity(value,path,true)) candidates.add(value);
            else if (!routeIdentity(value,path,false) && steps.some(step=>bindStep(value,step))) conflicts.add(value);
        }
        consider(named);
        for (const key of Object.getOwnPropertyNames(window)) {
            try { consider(data(window, key)); }
            catch { /* Inaccessible cross-origin frame. */ }
        }
        if (conflicts.size || candidates.size !== 1) return {ambiguous: conflicts.size>0 || candidates.size>1};
        const [activity] = candidates;
        const model = data(activity, path[3]);
        if (activity.done || model?.done) return {activity};
        const steps = data(activity, "steps") ?? data(model, "steps");
        const cursor = activity.step ?? model?.step;
        const owned = steps.map(step => bindStep(activity, step)).filter(Boolean);
        const pending = owned.filter(({widget}) => !widget.answerSubmitted);
        if (pending.length) return pending.length === 1 ? pending[0] : {activity, ambiguous:true};
        return owned.find(({step}) => step === cursor) ?? {activity};
    }

    function bindStep(activity, step) {
        if (!step?.question || step.unlocked === false) return;
        // Lesson steps can wrap the widget while Review uses the widget as
        // the step root. A question ID is also a stable native step marker.
        const roots = new Set([stepRoot(step, false), document.getElementById("step-q" + step.question.id)]
            .filter(root => visible(root) && !root.closest("[inert]")));
        if (roots.size !== 1) return;
        const [stepElement] = roots;
        const widgets = new Set(Object.values(Object.getOwnPropertyDescriptors(step)).map(entry => entry.value)
            .filter(value => value && typeof value === "object" && value.question === step.question &&
                value.element instanceof HTMLElement && stepElement.contains(value.element) &&
                value.element.matches(".questionWidget") && visible(value.element) &&
                (step.unlocked === true || value.active === true) &&
                value.submitButton instanceof HTMLElement && visible(value.submitButton) &&
                stepElement.contains(value.submitButton) && value.submitButton.matches(".questionWidget-submitButton")));
        if (widgets.size !== 1) return;
        const [source] = widgets;
        const root = source.element;
        const buttons = [...stepElement.querySelectorAll(".questionWidget-submitButton")].filter(visible);
        if (buttons.length !== 1 || buttons[0] !== source.submitButton) return;
        return {activity, step, root, widget: ownedWidget(root, step.question, source, source.submitButton)};
    }

    // Some Lesson builds keep the activity in a module closure. The native
    // question and choice IDs still identify the same step. Only bind this
    // explicit shape when there is exactly one visible, ungraded question,
    // all choice controls agree on its ID, and native selection and Submit
    // state can be read back. A conflicting activity must never use this path.
    function boundLessonChoices() {
        if (!/^\/tasks\/\d+\/topics\/\d+\/lesson\/?$/.test(location.pathname) ||
            visible(document.getElementById("finalScreen"))) return;
        const candidates = [];
        let pendingSteps = 0;
        for (const stepElement of document.querySelectorAll('[id^="step-q"]')) {
            const id = /^step-q(\d+)$/.exec(stepElement.id)?.[1];
            if (!id || !visible(stepElement) || stepElement.closest("[inert]")) continue;
            const buttons = [...stepElement.querySelectorAll(".questionWidget-submitButton")].filter(visible);
            if (!buttons.some(button=>button.textContent.trim().toLowerCase()==="submit")) continue;
            pendingSteps++;
            if (buttons.length !== 1 || document.getElementById(stepElement.id)!==stepElement) continue;
            const roots = stepElement.matches(".questionWidget") ? [stepElement] :
                [...stepElement.querySelectorAll(".questionWidget")].filter(visible);
            if (roots.length !== 1) continue;
            const [root] = roots;
            const [submitButton] = buttons;
            const tables = [...root.querySelectorAll(".questionWidget-choicesTable")].filter(visible);
            if (tables.length !== 1) continue;
            const choices = [...tables[0].querySelectorAll(".questionWidget-choiceLetterCircle")];
            const valid = choices.length >= 2 && choices.every((el, index) => {
                const letter = String.fromCharCode(97 + index);
                return visible(el) && el.id === `questionWidget-choiceLetterCircle-${id}-${letter}` &&
                    document.getElementById(el.id) === el && el.textContent.trim().toLowerCase() === letter && typeof el.onclick === "function" &&
                    !el.closest("[inert],[aria-disabled=true]");
            });
            if (!valid) continue;
            const read = () => {
                const marked = choices.filter(el => el.matches('[aria-checked="true"],[aria-selected="true"],.selected,.questionWidget-choiceLetterCircleSelected') ||
                    (el.style.backgroundColor && !/^(transparent|rgba\([^)]*, 0\))$/.test(el.style.backgroundColor) && el.style.color));
                const enabled = !submitButton.matches(":disabled,[disabled],[aria-disabled=true],.disabledButton") &&
                    getComputedStyle(submitButton).pointerEvents !== "none";
                if (marked.length > 1 || enabled !== (marked.length === 1))
                    throw loading("网页选择状态尚不明确，请核对选项");
                return {selectedChoice: marked[0]?.id.split("-").pop() ?? null};
            };
            // A graded or intermittently rendered card must not mask another
            // question. Reject the entire ambiguous binding below.
            candidates.push({step:{id:"q"+id,question:{id:Number(id)}},root,
                widget:{element:root,submitButton,getStudentAnswer:read,answerSubmitted:false,domChoices:choices,stepElement}});
        }
        if (pendingSteps !== 1 || candidates.length !== 1) return;
        const [candidate] = candidates;
        if(!options.identityOnly) {
            try { candidate.widget.getStudentAnswer(); } catch { return; }
        }
        return candidate;
    }

    function boundDiagnostic(path) {
        const candidates = new Set();
        for (const key of Object.keys(window)) {
            try {
                const value = data(window, key);
                if (value && typeof value === "object" && String(data(value, "taskId")) === path[1] &&
                    String(data(value, "diagnosticId")) === path[2] && data(value, "question")?.id != null)
                    candidates.add(value);
            } catch { /* Inaccessible cross-origin frame. */ }
        }
        if (candidates.size !== 1) return;
        const [activity] = candidates;
        const question = data(activity, "question");
        const widgets = new Set();
        for (const key of Object.keys(activity)) {
            const source = data(activity, key);
            if (!source || typeof source !== "object" || data(source, "question") !== question) continue;
            const root = data(source, "element");
            if (!(root instanceof HTMLElement) || !visible(root) || !root.matches(".questionWidget") || root.closest("[inert]")) continue;
            const buttons = [...root.querySelectorAll(".questionWidget-submitButton")].filter(visible);
            if (buttons.length === 1 && data(source, "submitButton") === buttons[0]) widgets.add(source);
        }
        if (widgets.size !== 1) return;
        const [source] = widgets;
        const root = data(source, "element");
        return {activity, step: question, root, widget: ownedWidget(root, question, source, data(source, "submitButton"))};
    }

    function ownedWidget(root, question, source, submitButton) {
        return {
            source, element: root, submitButton, body: source.body,
            get answerSubmitted() {
                return source.active === false || (source.active !== true && source.answerSubmitted !== false) || source.body?.locked === true ||
                    !!question.answer || source.answerSubmitted === true;
            },
            getStudentAnswer() {
                if (typeof source.getStudentAnswer === "function") return source.getStudentAnswer();
                const list = source.body?.selects;
                if (Array.isArray(list) && list.length && list.length ===
                    [...root.querySelectorAll(".selectListFrame")].filter(visible).length &&
                    list.every(s => s.questionId === question.id && root.contains(s.element) &&
                        s.element.contains(s.frame) && visible(s.frame))) {
                    return {selectedOptions: list.map(selectedIndex).filter(i => i !== -1)};
                }
                const choices = root.querySelectorAll(".questionWidget-choicesTable .questionWidget-choiceLetterCircle");
                if (choices.length && Object.hasOwn(source, "selectedChoice")) {
                    const value = source.selectedChoice;
                    const marked = [...choices].filter(element => element.matches(
                        '[aria-checked="true"],[aria-selected="true"],.selected,.questionWidget-choiceLetterCircleSelected'));
                    const letter = element => element.id.split("-").pop().toLowerCase();
                    if (marked.length === 1) return {selectedChoice: letter(marked[0])};
                    if (marked.length > 1) throw Error("网页返回多项选中状态，请检查选项");
                    // Some reviews leave selectedChoice null, but apply a
                    // persistent inline foreground/background pair to the
                    // selected circle. A CSS hover alone is never an answer.
                    if (value == null || value === "") {
                        const styled = [...choices].filter(element =>
                            element.style.backgroundColor && element.style.color);
                        const enabled = !source.submitButton.disabled &&
                            !source.submitButton.matches("[disabled],[aria-disabled=true]");
                        if (styled.length === 1 && enabled && visible(styled[0]) &&
                            [...choices].every(el => el === styled[0] || (!el.style.backgroundColor && !el.style.color)))
                            return {selectedChoice: letter(styled[0])};
                        if (styled.length || enabled) throw loading("网页选择状态尚不明确，请核对选项");
                        return {selectedChoice: null};
                    }
                    if (Number.isInteger(value) && value >= 1 && value <= choices.length)
                        return {selectedChoice: String.fromCharCode(96 + value)};
                    return {selectedChoice: value};
                }
                const fields = [...root.querySelectorAll(fieldSelector)].filter(editable);
                if (fields.length && !choices.length && !root.querySelector(".selectListFrame")) {
                    return {freeResponseAnswers: fields.map(el => el.matches(".mq-editable-field") ?
                        window.MathQuill?.getInterface(2)?.(el)?.latex() ?? "" : el.value)};
                }
                return {};
            },
        };
    }

    function selectedIndex(select) {
        if (typeof select.getSelectedIndex === "function") return select.getSelectedIndex();
        if (!Object.hasOwn(select, "selectedOption")) throw Error("网页下拉框未返回当前选项");
        const item = select.selectedOption;
        if (item == null) return -1;
        if (!Number.isInteger(item.index) || select.options?.[item.index] !== item)
            throw Error("网页下拉框与选项不一致");
        return item.index;
    }

    function currentQuestion() {
        const lessonPage =
            typeof studentLesson === "undefined"
                ? window.studentLesson
                : studentLesson;
        const reviewPage =
            typeof studentReview === "undefined"
                ? window.studentReview
                : studentReview;
        const multistep = location.pathname.includes("/multisteps/")
            ? (typeof studentMultistep === "undefined" ? window.studentMultistep : studentMultistep)
            : undefined;
        const assessmentPage = /^\/tasks\/\d+\/tests\/\d+(?:\/|$)/.test(location.pathname);
        const diagnosticPath = /^\/tasks\/(\d+)\/diagnostics\/(\d+)\/?$/.exec(location.pathname);
        const assessment = assessmentPage
            ? (typeof test === "undefined" ? window.test : test)
            : undefined;
        const named = /\/review\/?$/.test(location.pathname) ? reviewPage : lessonPage;
        const topicPath = /^\/tasks\/(\d+)\/topics\/(\d+)\/(lesson|review)\/?$/.exec(location.pathname);
        const namedMismatch = named && topicPath && !routeIdentity(named,topicPath,false);
        const direct = named && !namedMismatch && answeringStep(named, false);
        const binding = diagnosticPath ? boundDiagnostic(diagnosticPath) : namedMismatch ? {ambiguous:true} :
            !multistep && !assessmentPage && (typeof direct?.questionWidget?.getStudentAnswer !== "function" || !stepRoot(direct,false))
                ? boundActivity(named) : undefined;
        const fallback = !binding?.activity && !binding?.ambiguous && !named && !diagnosticPath &&
            !multistep && !assessmentPage ? boundLessonChoices() : undefined;
        const activity = diagnosticPath ? binding?.activity : multistep ?? binding?.activity ??
            (namedMismatch ? undefined : /\/lesson\/?$/.test(location.pathname) ? lessonPage : /\/review\/?$/.test(location.pathname) ? reviewPage : lessonPage ?? reviewPage);
        const quiz = assessment?.question;
        const step = assessmentPage ? quiz : binding?.step ?? fallback?.step ??
            (binding?.ambiguous || binding?.activity && !named ? undefined : answeringStep(activity, Boolean(multistep)));
        const questionId = multistep ? step?.number : step?.id;
        const root = binding?.root ?? fallback?.root ?? (quiz ? document.getElementById("question-" + questionId) : stepRoot(step, Boolean(multistep)));
        const part = multistep && step?.question;
        const quizParser = quiz?.freeResponseParser;
        const nativeWidget = binding?.widget ?? fallback?.widget ?? step?.questionWidget;
        const editors = quizParser?.editors ?? nativeWidget?.freeResponseParser?.editors ??
            (!nativeWidget ? part?.freeResponseEditors : undefined);
        const widget = quiz
            ? {
                get answerSubmitted() {
                    return !assessment.test || assessment.test.submitted ||
                        !(assessment.calcSecondsRemaining?.() > 0);
                },
                submitButton: assessment.submitTestButton,
                getStudentAnswer: () => quiz.format === "FR" && quizParser
                    ? { freeResponseAnswers: quizParser.getEnteredAnswers() }
                    : quiz.format === "MC" ? { selectedChoice: quiz.selectedChoice } : {},
                getSelectedChoice: (letter) => "abcde".indexOf(letter) + 1,
            }
            : nativeWidget ?? (part?.format === "FR" && Array.isArray(editors) &&
                typeof multistep.getFreeResponseAnswers === "function"
                ? {
                    get answerSubmitted() { return Boolean(part.answer); },
                    submitButton: root?.querySelector(".submitButton"),
                    getStudentAnswer: () => ({freeResponseAnswers: multistep.getFreeResponseAnswers(part)}),
                }
                : undefined);
        return { activity, assessment, assessmentPage, diagnosticPage: Boolean(diagnosticPath), quiz, step, questionId, root, part, quizParser, editors, widget };
    }

    function widgetOwned(root, widget, part) {
        return widget?.submitButton && (!part || root.contains(widget.submitButton) &&
            (!widget.element || root.contains(widget.element)) && (!widget.question || widget.question === part));
    }

    if (options.keyboard) {
        installKeyboard();
        return;
    }

    function installKeyboard() {
        const installed = Symbol.for("AnnotationCapture.MathAcademy.keyboard");
        if (window[installed]) return;
        window[installed] = true;
        const previous = ["ArrowLeft", "ArrowUp"];
        const next = ["ArrowRight", "ArrowDown"];
        let armed;
        let enterDown = false;

        const discard = () => {
            armed = undefined;
            enterDown = false;
        };
        const suppress = (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        // MA's ordinary choice widget listens at window for the letters A–E,
        // including browser shortcuts such as Ctrl/Cmd+C. Keep the event at
        // document after the target has handled it, preserving the browser's
        // default action and the site's unmodified choice shortcuts.
        document.addEventListener("keydown", event => {
            if (!event.isTrusted || !(event.ctrlKey || event.metaKey || event.altKey) ||
                !/^[a-e]$/i.test(event.key) ||
                !/^\/tasks\/\d+\/topics\/\d+\/(?:lesson|review)\/?$/.test(location.pathname)) return;
            const choices = [...document.querySelectorAll(".questionWidget-choicesTable")];
            if (choices.some(table => {
                const root = table.closest(".questionWidget");
                return visible(table) && !table.closest("[inert]") &&
                    visible(root?.querySelector(".questionWidget-submitButton")) &&
                    [...table.querySelectorAll(".questionWidget-choiceLetterCircle")]
                        .some(choice => visible(choice) && typeof choice.onclick === "function");
            })) event.stopPropagation();
        });
        const mathField = (el) => window.MathQuill?.getInterface?.(2)?.(el);
        const enabled = button => button instanceof HTMLElement && visible(button) &&
            !button.closest("[inert]") && !button.matches(":disabled,[disabled],[aria-disabled=true],.disabledButton") &&
            getComputedStyle(button).pointerEvents !== "none";
        function activate(button) {
            if (typeof button.onmousedown === "function" &&
                (button.matches(".questionWidget-submitButton") || typeof button.onclick !== "function"))
                button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
            else button.click();
        }
        function adjacentStepButton(activity, offset) {
            const buttons = [...document.querySelectorAll('[id^="stepButton-"]')].filter(visible);
            const step = activity?.step;
            if (!step) return;
            const selected = buttons.filter(button => button.matches('[aria-current="step"],.selected,.active'));
            const current = (selected.length === 1 ? selected[0] : undefined) ??
                [activity.currentStepNumber, step.number, step.id]
                    .map(id => document.getElementById("stepButton-" + id))
                    .find(button => buttons.includes(button));
            if (!current) return;
            return buttons[buttons.indexOf(current) + offset];
        }
        function continueButton(activity) {
            const step = activity?.step;
            if (!step) return;
            const root = stepRoot(step, location.pathname.includes("/multisteps/"));
            if (!visible(root)) return;
            const candidates = [step.continueButton, step.questionWidget?.continueButton, activity.continueButton];
            for (const id of new Set([step.id, step.number].filter(id => id != null))) {
                candidates.push(document.getElementById("stepContinueButton-" + id),
                    document.getElementById("continueButton-" + id));
            }
            candidates.push(...root.querySelectorAll('[id="continueButton"], [id^="continueButton-"], [id^="stepContinueButton-"], .continueButton'));
            if (!step.questionWidget || step.questionWidget.answerSubmitted) {
                candidates.push(document.getElementById("continueButton"));
            }
            return candidates.find(button => enabled(button) && button.textContent.trim().toLowerCase() === "continue");
        }
        function atBoundary(field, key) {
            if (field.matches(".mq-editable-field")) {
                const editor = mathField(field)?.__controller;
                const cursor = editor?.cursor;
                if (cursor && editor.root) {
                    if (cursor.selection || cursor.parent !== editor.root) return false;
                    if (key === "ArrowLeft") return !cursor[-1];
                    if (key === "ArrowRight") return !cursor[1];
                    const into = key === "ArrowUp" ? "upInto" : "downInto";
                    return !cursor[-1]?.[into] && !cursor[1]?.[into];
                }
                const caret = field.querySelector(":scope > .mq-root-block > .mq-cursor");
                if (!caret || field.querySelector(".mq-selection")) return false;
                if (key === "ArrowLeft") return !caret.previousElementSibling;
                if (key === "ArrowRight") return !caret.nextElementSibling;
                return !caret.previousElementSibling && !caret.nextElementSibling;
            }
            const { selectionStart: start, selectionEnd: end, value } = field;
            if (start == null) return true;
            if (start !== end) return false;
            if (key === "ArrowLeft") return start === 0;
            if (key === "ArrowRight") return end === value.length;
            if (key === "ArrowUp") return !value.slice(0, start).includes("\n");
            return !value.slice(end).includes("\n");
        }

        window.addEventListener("keydown", (event) => {
            const { key, target } = event;
            if (!event.isTrusted || event.defaultPrevented || event.isComposing ||
                event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
                !(target instanceof Element)) return;
            if (key === "Enter" && enterDown) {
                suppress(event);
                return;
            }
            if (key !== "Enter") armed = undefined;
            const offset = previous.includes(key) ? -1 : next.includes(key) ? 1 : 0;
            if ((!offset && key !== "Enter") || !/^\/tasks(?:\/|$)/.test(location.pathname)) return;

            const { activity, assessment, assessmentPage, root, step, part, widget } = currentQuestion();
            const pending = visible(root) && widget && !widget.answerSubmitted &&
                (assessmentPage ? assessment?.questionDiv === root : widgetOwned(root, widget, part));
            const modal = document.querySelector("dialog[open],[aria-modal=true]");
            if (modal && !modal.contains(root)) return;
            const field = target.closest(".mq-editable-field") ?? target.closest(fieldSelector);
            if (target.isContentEditable || target.closest(".questionWidget-codeEditor")) return;
            const activeField = pending && field && root.contains(field) && editable(field);
            if (offset && activeField) {
                if (!atBoundary(field, key)) return;
                const fields = [...root.querySelectorAll(fieldSelector)].filter(editable);
                const index = fields.indexOf(field);
                const adjacent = index < 0 ? undefined : fields[index + offset];
                if (!adjacent) return;
                suppress(event);
                const formula = adjacent.matches(".mq-editable-field") && mathField(adjacent);
                if (formula?.focus) formula.focus();
                else adjacent.focus();
                return;
            }
            const continuation = assessmentPage || modal ? undefined : continueButton(activity);
            const submit = widget?.submitButton ?? activity?.step?.questionWidget?.submitButton;
            const interactive = target.closest('input,textarea,select,button,a[href],[role="button"],[role="combobox"],[role="textbox"]');
            const submitFocused = submit instanceof HTMLElement && submit.contains(target);
            const taskControl = submitFocused || continuation?.contains(target) || target.closest('[id^="stepButton-"]');
            const reading = !field && (!interactive || taskControl);
            if (offset) {
                if (assessmentPage || !activity || modal || !reading || document.getSelection()?.isCollapsed === false) return;
                const adjacent = adjacentStepButton(activity, offset);
                if (!enabled(adjacent)) return;
                suppress(event);
                activate(adjacent);
                if (taskControl && document.activeElement === target) target.blur();
                return;
            }
            if (continuation && !activeField && reading && document.getSelection()?.isCollapsed !== false &&
                (!pending || !submitFocused || continuation.contains(target))) {
                suppress(event);
                if (event.repeat) return;
                armed = undefined;
                enterDown = true;
                activate(continuation);
                if (taskControl && document.activeElement === target) target.blur();
                return;
            }
            if (!pending) return;
            const button = widget.submitButton;
            if (assessmentPage || !(button instanceof HTMLElement) ||
                (!activeField && target !== document.body && !button.contains(target)) ||
                document.getSelection()?.isCollapsed === false) return;

            suppress(event);
            if (event.repeat) return;
            enterDown = true;
            if (!enabled(button)) {
                armed = undefined;
                return;
            }
            if (armed?.button === button && armed.root === root && armed.step === step &&
                armed.part === part && armed.url === location.href && document.activeElement === button) {
                armed = undefined;
                activate(button);
                return;
            }
            if (button.tabIndex < 0 && !button.hasAttribute("tabindex")) button.tabIndex = -1;
            button.focus();
            armed = { button, root, step, part, url: location.href };
        }, true);
        window.addEventListener("keyup", (event) => {
            if (event.key === "Enter" && enterDown) {
                enterDown = false;
                suppress(event);
            }
        }, true);
        window.addEventListener("focusout", (event) => {
            if (event.target === armed?.button) armed = undefined;
        }, true);
        window.addEventListener("pointerdown", () => { armed = undefined; }, true);
        window.addEventListener("blur", discard);
    }

    let identity;
    try {
        if (options.path && options.path !== location.pathname)
            throw Error("网页任务已切换，请重新进入批注");
        const started = performance.now();
        const { activity, assessment, diagnosticPage, quiz, step, questionId, root, part, quizParser, editors, widget } = currentQuestion();
        if (questionId != null) identity = quiz ? `test/${assessment.testId}/${questionId}`
            : diagnosticPage ? `diagnostic/${activity.diagnosticId}/${questionId}`
            : part ? String(questionId) + "/" + part.id : String(questionId);
        if (options.identityOnly) return {step:identity, part:part?.id, task:diagnosticPage ? activity?.taskId : activity?.id,
            attempt:diagnosticPage ? activity?.diagnosticId : assessment?.attemptId ?? activity?.attemptId,
            question:diagnosticPage ? questionId : step?.questionId ?? step?.question?.id,
            root:root?.id || root?.closest("[id^='step-']")?.id, submitted:!!widget?.answerSubmitted};
        if (
            !root ||
            (quiz && assessment.questionDiv !== root) ||
            !widget?.getStudentAnswer ||
            !widget.submitButton
        )
            throw /^\/tasks(?:\/|$)/.test(location.pathname) || activity || step
                ? loading("Math Academy 题目尚未就绪，请稍后重试")
                : Error("当前没有待作答的 Math Academy 题目");
        if (!quiz && !widgetOwned(root, widget, part))
            throw loading("答题控件尚未对应当前题目");
        if (widget.answerSubmitted) throw Error("当前没有待作答的 Math Academy 题目");
        if (!visible(root)) throw loading("当前题目未显示");
        const answer = () => widget.getStudentAnswer();
        const pending = answer();
        if (!pending) throw loading("Math Academy 题目尚未就绪，请稍后重试");
        const matchesFreeResponse = (reported, visibleValues) => {
            if (!Array.isArray(reported) || reported.length > visibleValues.length) return false;
            if (visibleValues.every((value, i) => value === String(reported[i] ?? ""))) return true;
            const packed = visibleValues.filter(Boolean);
            return reported.length === packed.length &&
                packed.every((value, i) => value === String(reported[i] ?? ""));
        };
        const MQ = window.MathQuill?.getInterface(2);
        const controls = [];
        const marks = new Map();
        function add(el, format, read, write, options, optionLabels, box = el) {
            const id = `s${controls.length + 1}`;
            controls.push({ id, format, read, write, options, optionLabels, el, box });
            marks.set(el, `[[${id}]]`);
        }
        const choice = quiz ? root : root.querySelector(".questionWidget-choicesTable");
        let checkWidgetAnswers;
        const readResponse = (control, i) => editors ? editors[i].getLatex(true).trim() : control.read();
        if (Array.isArray(pending.freeResponseAnswers)) {
            const nodes = root.querySelectorAll(fieldSelector);
            for (const el of nodes) {
                if (!editable(el)) continue;
                if (el.matches(".mq-editable-field")) {
                    const field = MQ?.(el);
                    if (!field?.latex) throw loading("公式框未完成加载");
                    const editor = editors?.[controls.length];
                    if (part && !editor) throw loading("公式框未完成加载");
                    if ((quiz || part || editors) && editor?.mathField?.el() !== el)
                        throw Error("网页输入框与当前题目不一致");
                    add(
                        el,
                        "latex",
                        () => field.latex(),
                        (v) => {
                            if (editor) {
                                editor.setLatex(v);
                                if (!quiz) editor.checkForChange?.();
                            } else field.latex(v);
                        },
                    );
                } else if (!el.disabled && !el.readOnly) {
                    add(
                        el,
                        "text",
                        () => el.value,
                        (v) => {
                            el.value = v;
                            el.dispatchEvent(
                                new Event("input", { bubbles: true }),
                            );
                            el.dispatchEvent(
                                new Event("change", { bubbles: true }),
                            );
                        },
                    );
                }
            }
            if ((part && !controls.length) || (editors && controls.length !== editors.length))
                throw loading("答题框尚未完整加载");
            if (quiz ? controls.length !== editors?.length : !matchesFreeResponse(
                pending.freeResponseAnswers,
                controls.map(readResponse),
            ))
                throw Error("网页当前答案与可见控件不一致，请稍后重试");
        } else if (typeof pending.code === "string" && widget.ide) {
            const editor = widget.ide.codeEditor;
            const el = editor?.container;
            if (!el || !root.contains(el) || !visible(el) || !el.matches(".questionWidget-codeEditor") ||
                editor.getReadOnly() || typeof editor.setValue !== "function")
                throw loading("代码输入框尚未就绪");
            checkWidgetAnswers = () => widget.ide.codeEditor === editor &&
                !editor.getReadOnly() && editor.getValue() === answer().code;
            if (!checkWidgetAnswers()) throw Error("网页代码与可见控件不一致");
            add(el, "text", () => editor.getValue(), value => editor.setValue(value, -1));
        } else if (options.dropdown && Array.isArray(widget.body?.selects) &&
                (Array.isArray(pending.selectedOptions) || Array.isArray(pending.inputAnswers))) {
            const selects = widget.body.selects;
            const dynamic = Array.isArray(pending.inputAnswers);
            const byId = new Map(selects.map(select => [select.config?.id, select]));
            const active = dynamic ? pending.inputAnswers.map(entry => byId.get(entry.inputId)) : selects;
            if (active.some(select => !select || (typeof select.getSelectedIndex !== "function" &&
                    (!widget.source || !Object.hasOwn(select, "selectedOption")))) ||
                new Set(active).size !== active.length)
                throw Error("下拉框与网页答案无法对应");
            checkWidgetAnswers = () => {
                if (widget.body.selects !== selects) return false;
                const reported = answer();
                if (dynamic)
                    return Array.isArray(reported.inputAnswers) && reported.inputAnswers.length === active.length &&
                        reported.inputAnswers.every((entry, i) => entry.inputId === active[i].config.id &&
                            entry.selectedIndex === selectedIndex(active[i]));
                const indexes = selects.map(selectedIndex).filter(index => index !== -1);
                return Array.isArray(reported.selectedOptions) && reported.selectedOptions.length === indexes.length &&
                    reported.selectedOptions.every((index, i) => index === indexes[i]);
            };
            if (!checkWidgetAnswers()) throw Error("网页下拉答案与控件不一致");
            for (const select of active) {
                if (select.locked) continue;
                const { element, frame } = select;
                const labels = select.config?.options;
                if (!root.contains(element) || !element.contains(frame) || !visible(frame) ||
                    !Array.isArray(labels) || labels.length < 2 || labels.length > 32 ||
                    labels.some(label => typeof label !== "string" || !label.trim() || label.length > 512) ||
                    !Array.isArray(select.options) || select.options.length !== labels.length ||
                    select.options.some((option, index) => option?.index !== index || typeof option.onmousedown !== "function") ||
                    typeof select.reset !== "function" || typeof select.onSelect !== "function")
                    throw Error("网页下拉框尚未完整加载");
                const ids = labels.map((_, i) => `o${i + 1}`);
                add(element, "dropdown", () => {
                    const index = selectedIndex(select);
                    if (index === -1) return "";
                    if (!ids[index]) throw Error("下拉框返回了未知的选项");
                    return ids[index];
                }, value => {
                    if (select.locked || !visible(frame)) throw Error("网页下拉框已经停用");
                    if (value === "") {
                        select.reset();
                        select.onSelect(select);
                    } else {
                        select.options[ids.indexOf(value)].dispatchEvent(
                            new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
                        );
                    }
                }, ids, labels.slice(), frame);
            }
        } else if (choice && "selectedChoice" in pending) {
            const letters = new Map();
            for (const el of choice.querySelectorAll(
                quiz ? ".choiceLetterCircle" : ".questionWidget-choiceLetterCircle",
            )) {
                const letter = quiz ? el.getAttribute("letter") : el.id.split("-").pop();
                if (
                    !visible(el) ||
                    !letter ||
                    !(quiz ? /^[a-e]$/ : /^[a-z]$/i).test(letter) ||
                    letters.has(letter)
                )
                    throw Error("选项标识不明确");
                letters.set(letter, el);
            }
            if (letters.size < 2) throw loading("选择题未完成加载");
            if (widget.source && [...letters].some(([letter, element]) =>
                typeof element.onclick !== "function" ||
                element.id !== "questionWidget-choiceLetterCircle-" + (diagnosticPage ? questionId : step.question.id) + "-" + letter ||
                element.textContent.trim().toLowerCase() !== letter.toLowerCase()))
                throw Error("选项尚未对应当前题目");
            const responses = new Map();
            for (const letter of letters.keys()) {
                const code = typeof widget.getSelectedChoice === "function"
                    ? widget.getSelectedChoice(letter)
                    : letter;
                const key = String(code ?? "").toLowerCase();
                if (!key || responses.has(key))
                    throw Error("选项与网页答案无法对应");
                responses.set(key, letter);
            }
            const choiceLabels = [...letters.values()].map(el => choiceLabel(el, Boolean(quiz)));
            add(
                choice,
                "choice",
                () => {
                    const value = answer().selectedChoice;
                    if (value == null || value === "") return "";
                    const letter = responses.get(String(value).toLowerCase());
                    if (!letter) throw Error("网页返回了未知的选项");
                    return letter;
                },
                (v) => {
                    const el = letters.get(v);
                    if (quiz) el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
                    else el.click();
                },
                [...letters.keys()],
                choiceLabels.every(label => label && label.length <= 2048) ? choiceLabels : undefined,
            );
        }
        if (!controls.length || controls.length > 48)
            throw Error("当前控件尚不支持自动填写");
        function choiceLabel(letter, quizLayout) {
            const content = node => [...node.childNodes].map(render).join("").trim();
            if (!quizLayout) {
                const row = letter.closest("tr");
                if (!row || !choice.contains(row) || row.querySelectorAll(".questionWidget-choiceLetterCircle").length !== 1)
                    return "";
                const cells = [...row.cells].filter(cell => !cell.contains(letter));
                return cells.map(content).filter(Boolean).join(" ");
            }
            // Quiz choices use independent rows instead of the lesson table.
            // Only walk through a container owned by exactly this choice.
            for (let node = letter; node.parentElement && root.contains(node.parentElement); node = node.parentElement) {
                const parent = node.parentElement;
                if (parent.querySelectorAll(".choiceLetterCircle").length !== 1) break;
                const value = [...parent.childNodes].filter(child => child !== node).map(render).join("").trim();
                if (value) return value;
            }
            return "";
        }
        // The site's LaTeX parser declares a global class named Node.
        function render(node) {
            if (node.nodeType === window.Node.TEXT_NODE)
                return node.nodeValue.replace(/\s+/g, " ");
            if (node.nodeType !== window.Node.ELEMENT_NODE) return "";
            const el = node;
            if (
                el.hidden ||
                el.matches(
                    "script,style,button,.stepHeader,.submitButtonFrame,.questionWidget-header,.questionWidget-buttonBar,.questionWidget-spinnerFrame,[aria-hidden=true]:not(mjx-container)",
                )
            )
                return "";
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden")
                return "";
            const mark = marks.get(el);
            if (mark && el !== choice) return ` ${mark} `;
            if (el.matches(".mjpage > svg")) {
                const tex = el.querySelector(":scope > title")?.textContent?.trim() || el.getAttribute("aria-label");
                if (!tex) throw loading("网页公式尚未加载完成，请稍后重试");
                return ` $${tex}$ `;
            }
            if (el.localName === "mjx-container") {
                const items = window.MathJax?.startup?.document?.getMathItemsWithin?.([el]) ?? [];
                const item = items.find(entry => entry.typesetRoot === el) ?? (items.length === 1 ? items[0] : null);
                let tex = item?.math || el.getAttribute("aria-label");
                // MathJax can contain whole interactive controls, including the
                // math of their menu options. Expose only the outer template.
                const embedded = [...el.querySelectorAll(".selectList,.mq-editable-field,input,textarea")]
                    .filter(node => marks.has(node)).map(node => marks.get(node));
                if (embedded.length) {
                    let index = 0;
                    const replaced = tex?.replace(/\\left\\\{\\left\([\s\S]*?\\right\)_\{\([A-Z]\d+\)\}\\right\\\}/g,
                        () => embedded[index++] ?? "");
                    tex = index === embedded.length ? replaced : embedded.join(" ");
                }
                const mathml = el.querySelector("math");
                if (!tex && !mathml)
                    throw loading("网页公式尚未加载完成，请稍后重试");
                return (
                    " " +
                    (tex
                        ? `$${tex}$`
                        : mathml.outerHTML.replace(/ [\w:-]+="[^"]*"/g, "")) +
                    " "
                );
            }
            if (el.matches("img")) return ` ${el.alt || el.title || "[图像]"} `;
            if (el.matches("br")) return "\n";
            const body = [...el.childNodes].map(render).join("");
            if (el.matches("td,th")) {
                const span =
                    (el.rowSpan > 1 ? ` rowspan=${el.rowSpan}` : "") +
                    (el.colSpan > 1 ? ` colspan=${el.colSpan}` : "");
                return `<cell${span}>${body.trim()}</cell>`;
            }
            if (el.matches("tr")) return `\n<row>${body.trim()}</row>\n`;
            if (el.matches("sup,sub"))
                return `${(el.matches("sup") ? "^{" : "_{") + body}}`;
            if (el.matches("div,p,table,li")) return `\n${mark || ""}${body}\n`;
            return body;
        }
        const intro = part && document.getElementById("step-1");
        const common = intro && intro !== root && !intro.matches(".questionWidget") &&
            !intro.querySelector(".questionWidget," + fieldSelector) ? render(intro) : "";
        const question = (common + "\n" + render(root))
            .replace(/[ \t]+/g, " ")
            .replace(/ *\n */g, "\n")
            .replace(/\n+/g, "\n")
            .trim();
        const fields = controls.map(({ id, format, read, options, optionLabels }) => ({
            id,
            format,
            current: read(),
            ...(options ? { options } : {}),
            ...(optionLabels ? { optionLabels } : {}),
        }));
        function visibleStatementLayout() {
            const roman = ["I", "II", "III", "IV", "V", "VI"];
            const marker = /^(?:statement\s+)?(?:\((VI|IV|III|II|I|V|[1-6])\)|(VI|IV|III|II|I|V|[1-6])\s*[.):])\s*/i;
            const namedMarker = /^statement\s+(VI|IV|III|II|I|V|[1-6])(?=\s|$)\s*/i;
            function prefix(text) {
                const match = marker.exec(text) || namedMarker.exec(text);
                return match && {label: match[1] || match[2], length: match[0].length};
            }
            const statementNode = node => node !== root && !choice.contains(node) && !node.contains(choice) && visible(node);
            const groups = [];
            for (const list of root.querySelectorAll("ol")) {
                if (!statementNode(list) || list.reversed || list.start !== 1) continue;
                const style = getComputedStyle(list).listStyleType;
                const family = /^(upper|lower)-roman$/.test(style) ? "roman" : style === "decimal" ? "number" : null;
                if (!family) continue;
                const rows = [...list.children];
                if (rows.length < 2 || rows.length > 6 || rows.some((row, index) =>
                    !row.matches("li") || !statementNode(row) || row.querySelector("ol,ul") ||
                    (row.hasAttribute("value") && row.value !== index + 1))) continue;
                groups.push({ family, entries: rows.map((node, index) => ({ node, id: index + 1 })) });
            }
            const explicit = [...root.querySelectorAll("tr,li,p,div")].flatMap(node => {
                if (!statementNode(node)) return [];
                const text = node.innerText.trim();
                const match = prefix(text);
                const cell = node.matches("tr") && node.cells.length > 1 && [...node.cells].slice(1).some(part => part.innerText.trim())
                    ? /^(?:statement\s+)?(VI|IV|III|II|I|V|[1-6])$/i.exec(node.cells[0].innerText.trim()) : null;
                if (!cell && (!match || text.length <= match.length || text.split("\n").slice(1).some(line => prefix(line.trim())))) return [];
                const label = (cell?.[1] || match.label).toUpperCase();
                const family = /^\d$/.test(label) ? "number" : "roman";
                return [{ node, family, id: family === "number" ? Number(label) : roman.indexOf(label) + 1 }];
            });
            const leafRows = explicit.filter(entry => !explicit.some(other => other !== entry && entry.node.contains(other.node)));
            if (leafRows.length >= 2 && leafRows.length <= 6) {
                const family = leafRows[0].family;
                if (leafRows.every((entry, index) => entry.family === family && entry.id === index + 1)) {
                    if (!groups.some(group => group.entries.every(entry => leafRows.some(row => entry.node.contains(row.node)))))
                        groups.push({ family, entries: leafRows });
                }
            }
            if (!groups.length) {
                // Some lesson content uses line breaks instead of a list or table.
                // Measure the actual rendered markers without modifying the page.
                const entries = [];
                const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    if (!node.parentElement || choice.contains(node.parentElement) || !visible(node.parentElement)) continue;
                    const text = node.textContent;
                    const offset = text.search(/\S/);
                    if (offset < 0) continue;
                    const match = prefix(text.slice(offset));
                    if (!match) continue;
                    const range = document.createRange();
                    range.setStart(node, offset);
                    range.setEnd(node, offset + match.label.length);
                    const box = range.getBoundingClientRect();
                    const label = match.label.toUpperCase();
                    const family = /^\d$/.test(label) ? "number" : "roman";
                    if (box.width && box.height) entries.push({ family, id: family === "number" ? Number(label) : roman.indexOf(label) + 1, box });
                }
                if (entries.length >= 2 && entries.length <= 6 && entries.every((entry, index) =>
                    entry.family === entries[0].family && entry.id === index + 1 &&
                    Math.abs(entry.box.left - entries[0].box.left) < 24 &&
                    (!index || entry.box.top > entries[index - 1].box.top + 6))) {
                    const right = root.getBoundingClientRect().right;
                    groups.push({family: entries[0].family, entries: entries.map(({id, box}) => ({id, box: {
                        left: box.left, top: box.top, width: right - box.left, height: box.height,
                    }}))});
                }
            }
            if (groups.length !== 1) return null;
            const { family, entries } = groups[0];
            const rows = entries.map(({ node, box = node.getBoundingClientRect(), id }) => {
                return { id, x: box.left, y: box.top, width: box.width, height: box.height };
            });
            if (rows.some((row, index) => row.width < 8 || row.height < 7 ||
                    (index && rows[index - 1].y + rows[index - 1].height > row.y + 1))) return null;
            const complete = rows.every(row => row.y >= 0 && row.y + row.height <= window.innerHeight);
            return { family, rows, complete, viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: window.scrollX, scrollY: window.scrollY } };
        }
        if (
            !question ||
            question.length > 16000 ||
            !fields.every((f) => question.includes(`[[${f.id}]]`))
        )
            throw Error("题干或控件布局未能完整读取");
        const snapshot = {
            step: identity,
            context: { question, fields },
        };
        if (!expected) {
            if (!options.partial && fields.every((f) => f.current))
                throw Error("这道题的答题框已经填好");
            if (options.partial && fields.length === 1 && fields[0].format === "choice" && !quiz && choice) {
                const statementLayout = visibleStatementLayout();
                if (statementLayout) return { snapshot, statementLayout };
            }
            const empty = controls.filter(c => c.format !== "choice" && (options.partial || !c.read()));
            if (empty.length > 0) {
                const boxes = empty.map(c => c.box.getBoundingClientRect());
                const fieldBoxes = boxes.map((b,i) => ({id: empty[i].id, x: b.left, y: b.top, width: b.width, height: b.height}));
                const viewport = {width: window.innerWidth, height: window.innerHeight};
                if (options.partial) return { snapshot, fieldBoxes, viewport };
                const left = Math.min(...boxes.map(b => b.left));
                const top = Math.min(...boxes.map(b => b.top));
                const span = Math.max(...boxes.map(b => b.right - left), ...boxes.map(b => b.bottom - top));
                if (span > 0) {
                    const positions = boxes.map((b,i) => [
                        empty[i].id,
                        Math.round(1000 * (b.left + b.width / 2 - left) / span),
                        Math.round(1000 * (b.top + b.height / 2 - top) / span),
                    ]);
                    const layout = "\nVisible empty control centers [id,x,y], measured right and down at a common scale: " + JSON.stringify(positions) +
                        ". Separate handwritten entries may be written directly at these positions. Match their relative positions to the controls. A complete handwritten expression can also be mapped using the template.";
                    return {
                        snapshot,
                        fieldBoxes,
                        viewport,
                        fillContext: {question: question.length + layout.length <= 16000 ? question + layout : question, fields},
                    };
                }
            }
            return { snapshot };
        }
        const prior = expected.context;
        if (
            snapshot.step !== expected.step ||
            question !== prior.question ||
            fields.length !== prior.fields.length ||
            fields.some((f, i) => {
                const old = prior.fields[i];
                return (
                    old.id !== f.id ||
                    old.current !== f.current ||
                    old.format !== f.format ||
                    JSON.stringify(old.options) !== JSON.stringify(f.options) ||
                    JSON.stringify(old.optionLabels) !== JSON.stringify(f.optionLabels)
                );
            })
        )
            throw Error("题目、控件或已有答案发生了变化，请重新进入批注");
        const eligible = new Map(
            controls.filter((_, i) => options.partial || !fields[i].current).map(c => [c.id, c]),
        );
        if (
            !Array.isArray(answers) ||
            !answers.length ||
            answers.length > eligible.size ||
            (!options.partial && eligible.size !== answers.length)
        )
            throw Error("待填答案不完整");
        const planned = new Map();
        const original = new Map(controls.map((c, i) => [c, fields[i].current]));
        const canonical = (v) =>
            v
                .replace(/\\(?:left|right)\s*(?=[()[\]|.\\])/g, "")
                .replace(/\s+/g, "")
                .replace(/([\^_])\{([0-9A-Za-z])\}/g, "$1$2");
        const parsedLatex = new Map();
        let probe;
        try {
            for (const entry of answers) {
                const c = eligible.get(entry?.id);
                const v = entry?.value;
                if (
                    !c ||
                    planned.has(c) ||
                    typeof v !== "string" ||
                    !v.trim() ||
                    v.length > 2048 ||
                    Array.from(v).some((char) => char.charCodeAt(0) < 32)
                )
                    throw Error("识别结果的控件标识或内容无效");
                if (c.options && !c.options.includes(v))
                    throw Error("识别结果没有对应选项");
                let value = v;
                if (c.format === "latex") {
                    if (!parsedLatex.has(v)) {
                        probe ??= MQ.MathField(document.createElement("span"));
                        probe.latex(v);
                        const parsed = probe.latex();
                        if (!parsed || canonical(parsed) !== canonical(v))
                            throw Error(`网页公式框无法完整保留 ${c.id} 的表达式`);
                        parsedLatex.set(v, parsed);
                    }
                    value = parsedLatex.get(v);
                }
                const previous = original.get(c);
                planned.set(c, c.format === "latex" && canonical(previous) === canonical(value) ? previous : value);
            }
        } finally {
            probe?.revert();
        }
        const allowed = new Set(options.overwriteIds ?? []);
        const conflicts = [...planned].flatMap(([c, value]) => {
            const previous = original.get(c);
            return previous && previous !== value && !allowed.has(c.id) ? [c.id] : [];
        });
        if (conflicts.length) return { conflicts };
        if (Date.now() >= options.until) throw Error("网页填写请求已过期，未写入答案");
        const written = [];
        const writeStarted = performance.now();
        const boundWidget = step.questionWidget;
        const stillCurrent = () => {
            const current = currentQuestion();
            if (widget.domChoices) {
                const live = current.widget;
                return current.step?.id === step.id && current.root === root && current.activity === activity &&
                    live?.stepElement === widget.stepElement && live.submitButton === widget.submitButton &&
                    live.domChoices?.length === widget.domChoices.length &&
                    live.domChoices.every((node,i) => node === widget.domChoices[i]) && !live.answerSubmitted;
            }
            return current.step === step && current.root === root && !widget.answerSubmitted &&
                (quiz ? current.assessment === assessment && assessment.questionDiv === root
                    : current.activity === activity && step.questionWidget === boundWidget &&
                        current.widget?.source === widget.source &&
                        widgetOwned(root, current.widget, part) && (!part || current.part === part && visible(root)));
        };
        try {
            for (const [c, value] of planned) {
                if (!stillCurrent() || !root.contains(c.el))
                    throw Error("填写期间网页已换题");
                const previous = original.get(c);
                if (c.read() !== previous)
                    throw Error("填写期间网页答案发生了变化");
                if (value === previous) continue;
                const change = { control: c, value, observed: value };
                written.push(change);
                try {
                    c.write(value);
                } finally {
                    change.observed = c.read();
                }
            }
            const writeEnded = performance.now();
            let readback;
            const verify = () => {
                if (!stillCurrent() || controls.some(c => !root.contains(c.el)))
                    throw Error("填写期间网页已换题");
                const freeResponse = Array.isArray(pending.freeResponseAnswers);
                const values = freeResponse
                    ? quiz ? quiz.freeResponseAnswers : answer().freeResponseAnswers
                    : undefined;
                if (freeResponse && !Array.isArray(values)) return false;
                if (quiz && freeResponse) {
                    // The quiz parser drops empty slots from its saved answer array.
                    const entered = quizParser.getEnteredAnswers();
                    if (values.length !== entered.length ||
                        entered.some((value, i) => value !== values[i])) return false;
                }
                const confirmed = [];
                for (const [i, c] of controls.entries()) {
                    const value = planned.get(c) ?? fields[i].current;
                    const actual = c.read();
                    if (actual !== value) return false;
                    if (detailed && planned.has(c)) confirmed.push({ id: c.id, value: actual });
                }
                if (!quiz && freeResponse && !matchesFreeResponse(
                    values,
                    controls.map(readResponse),
                )) return false;
                if (checkWidgetAnswers && !checkWidgetAnswers()) return false;
                if (widget.source && controls.every(c => c.read()) &&
                    (widget.submitButton.disabled || widget.submitButton.matches("[disabled],[aria-disabled=true]")))
                    return false;
                readback = confirmed;
                return true;
            };
            if (!verify()) {
                await new Promise((resolve, reject) => {
                    // Recheck both rendered controls and widgets that update only JavaScript state.
                    // Some editors mutate the DOM while reporting answers. Yield
                    // before reading again so the deadline cannot be starved.
                    let scheduled;
                    const observer = new MutationObserver(() => {
                        scheduled ??= setTimeout(() => {
                            scheduled = undefined;
                            check();
                        }, 0);
                    });
                    const poll = setInterval(check, 60);
                    const deadline = setTimeout(() => check(true), 3000);
                    function check(expired = false) {
                        let error;
                        try {
                            if (!verify()) {
                                if (!expired) return;
                                throw Error("网页未确认全部答案，请检查答题框");
                            }
                        } catch (e) {
                            error = e;
                        }
                        observer.disconnect();
                        clearTimeout(scheduled);
                        clearInterval(poll);
                        clearTimeout(deadline);
                        if (error) reject(error);
                        else resolve();
                    }
                    observer.observe(root, {
                        attributes: true,
                        attributeFilter: ["disabled", "class", "aria-disabled", "hidden"],
                        childList: true,
                        characterData: true,
                        subtree: true,
                    });
                    check();
                });
            }
            const filled = planned.size;
            if (!detailed) return { filled };
            return {
                filled,
                readback,
                timings: {
                    prepareMs: writeStarted - started,
                    writeMs: writeEnded - writeStarted,
                    confirmMs: performance.now() - writeEnded,
                },
            };
        } catch (error) {
            if (stillCurrent()) {
                for (const { control: c, value, observed } of written.reverse()) {
                    if (!stillCurrent() || !root.contains(c.el)) continue;
                    const actual = c.read();
                    if (actual !== value && actual !== observed) continue;
                    const previous = original.get(c);
                    if (actual !== previous && (c.format !== "choice" || previous)) c.write(previous);
                }
            }
            throw error;
        }
    } catch (error) {
        return { error: error.message, ...(!expected && error.loading ? { loading: true, step: identity } : {}) };
    }
}
