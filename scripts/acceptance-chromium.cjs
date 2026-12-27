// Only for isolated acceptance launches. Never modify the user's browser or a CDP connection.
const { createRequire } = require("node:module");
const playwright = require.resolve(process.env.PLAYWRIGHT_MODULE || "playwright");
const { chromium: browser } = require(playwright);
const prefix = "--disable-features=";
const isSwitch = arg => arg.startsWith(prefix);
const mitigations = ["AutofillAiWalletPrivatePasses", "AutofillAmbientAutofill"];

async function optionsFor(options = {}, profile) {
    if (process.platform !== "win32") return options;
    // Ask the same Playwright installation that launches the executable.
    // A second --disable-features switch could replace the default list.
    const { server } = createRequire(playwright)("playwright-core/lib/coreBundle");
    const { chromium } = server.createPlaywright({ sdkLanguage: "javascript" });
    const defaults = await chromium.defaultArgs({ ...options, args: [] }, profile !== undefined, profile ?? "");
    const original = defaults.filter(isSwitch);
    const { args = [], ignoreDefaultArgs = [] } = options;
    const features = new Set([...original, ...args.filter(isSwitch)]
        .flatMap(arg => arg.slice(prefix.length).split(",")).filter(Boolean));
    for (const name of mitigations) features.add(name);
    return {
        ...options,
        args: [...args.filter(arg => !isSwitch(arg)), prefix + [...features].join(",")],
        ignoreDefaultArgs: ignoreDefaultArgs === true ? true : [...new Set([...ignoreDefaultArgs, ...original])],
    };
}

exports.chromium = {
    async launch(options) {
        return browser.launch(await optionsFor(options));
    },
    async launchPersistentContext(profile, options) {
        return browser.launchPersistentContext(profile, await optionsFor(options, profile));
    },
};
