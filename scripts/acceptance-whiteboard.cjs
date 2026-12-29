const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {chromium}=require("./acceptance-chromium.cjs");

// A fresh Chromium profile can still discover a real system native host.
// Keep the production ID and built assets, but don't connect UI fixtures
// to a learner's desktop account.
exports.openTestBoard=async (viewport,{profile="",channel="chromium",probe,source=path.join(require("./artifacts.cjs"),"browser"),fixtureHosts=[]}={})=>{
    const root=fs.realpathSync(os.tmpdir());
    const folder=fs.mkdtempSync(path.join(root,"ac-board-"));
    const extension=path.join(folder,"browser");
    const cleanup=()=>{
        if(fs.realpathSync(folder)!==folder || path.dirname(folder)!==root || !path.basename(folder).startsWith("ac-board-"))
            throw Error("Unexpected fixture path");
        fs.rmSync(folder,{recursive:true,maxRetries:3});
    };
    try {
        fs.cpSync(source,extension,{recursive:true});
        if(probe) fs.writeFileSync(path.join(extension,"check-pins.js"),probe);
        const file=path.join(extension,"manifest.json");
        const manifest=JSON.parse(fs.readFileSync(file,"utf8"));
        manifest.permissions=manifest.permissions.filter(permission=>permission!=="nativeMessaging");
        const allowed=["http://127.0.0.1/*","http://example.test/*","https://example.test/*","https://api.deepseek.com/*"];
        if(fixtureHosts.some(host=>!allowed.includes(host))) throw Error("Unexpected fixture host");
        manifest.host_permissions.push(...fixtureHosts);
        fs.writeFileSync(file,JSON.stringify(manifest));
        const browser=await chromium.launchPersistentContext(profile,{headless:true,channel,
            executablePath:process.env.ANNOTATION_TEST_BROWSER || undefined,viewport,
            args:["--disable-extensions-except="+extension,"--load-extension="+extension]});
        return {browser,dispose:async()=>{await browser.close();cleanup();}};
    } catch(error) {cleanup();throw error;}
};
