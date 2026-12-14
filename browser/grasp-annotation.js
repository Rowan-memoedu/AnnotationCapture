// Runs only in the top-level GraspMemoEdu app. The page acknowledges synchronously.
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.action !== "annotatePage") return;
    const ready = document.visibilityState === "visible" && document.hasFocus() &&
        Number.isFinite(message.until) && Date.now() < message.until;
    reply(ready && !window.dispatchEvent(new Event("graspmemoedu:annotate-page", { cancelable: true })));
});
