// On Windows, verify the actual browser process started with all defaults, user
// switches and the local sign-in mitigation, for both Playwright launch modes.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const { chromium } = require("./acceptance-chromium.cjs");
const { server } = createRequire(require.resolve(process.env.PLAYWRIGHT_MODULE || "playwright"))("playwright-core/lib/coreBundle");
const prefix = "--disable-features=";
const features = args => args.filter(arg => arg.startsWith(prefix)).flatMap(arg => arg.slice(prefix.length).split(","));

async function check(executablePath, persistent) {
    const marker = "--annotation-test=" + randomUUID();
    const options = { headless: true, executablePath,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: ["--disable-features=BackForwardCache,PaintHolding", "--disable-features=Translate",
            "--mute-audio", marker] };
    const defaults = await server.createPlaywright({sdkLanguage: "javascript"}).chromium
        .defaultArgs({...options, args: []}, persistent, "");
    const actual = persistent ? await chromium.launchPersistentContext("", options) : await chromium.launch(options);
    try {
        const page = persistent ? actual.pages()[0] : await actual.newPage();
        // Read from this isolated browser's own version page. Branded builds
        // can restrict the equivalent Browser.getBrowserCommandLine CDP method.
        await page.goto(/msedge\.exe$/i.test(executablePath) ? "edge://version/" : "chrome://version/");
        const args = await page.locator("#command_line").evaluate(node =>
            node.textContent.split(/\s+/).map(arg=>arg.replace(/^"|"$/g,""))
                .filter(arg => /^--(?:disable-features=|disable-extensions$|mute-audio$|annotation-test=)/.test(arg)));
        assert.ok(args.includes(marker), "Expected isolated Playwright launch");
        const disabled = features(args);
        assert.equal(args.filter(arg => arg.startsWith(prefix)).length, 1);
        assert.equal(new Set(disabled).size, disabled.length);
        for (const name of [...features(defaults), ...features(options.args),
            "AutofillAiWalletPrivatePasses", "AutofillAmbientAutofill"]) assert.ok(disabled.includes(name), name);
        assert.ok(args.includes("--mute-audio") && !args.includes("--disable-extensions"));
        console.log(JSON.stringify({mode:persistent?"persistent":"launch",browser:await page.evaluate(()=>navigator.userAgent.match(/(?:Edg|Chrome)\/[\d.]+/g)),
            defaults:features(defaults).length,flags:disabled.length,switches:1}));
    } finally {
        await actual.close();
    }
}

(async () => {
    if (process.platform !== "win32") return;
    assert.ok(process.argv.length > 2, "Specify at least one installed browser executable");
    for (const executable of process.argv.slice(2)) {
        await check(executable, false);
        await check(executable, true);
    }
})().catch(error => { console.error(error); process.exitCode=1; });
