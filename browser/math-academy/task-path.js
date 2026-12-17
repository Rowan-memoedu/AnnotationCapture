// Shared by the isolated content script and the extension worker. Keep XP
// display independent of which native tasks can be resumed.
globalThis.academyTaskPath = path => typeof path === "string" &&
    /^\/tasks\/\d+\/(?:topics\/\d+\/(?!completed\/?$)[a-z][a-z-]*|multisteps\/\d+|(?:tests|diagnostics)\/\d+(?:\/start)?)\/?$/.test(path);
