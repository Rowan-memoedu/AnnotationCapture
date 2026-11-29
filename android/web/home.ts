import { auth } from "./host";
import { native } from "./native";
declare const __PRODUCT__: string;
const pick = <T extends HTMLElement>(id: string) =>
    document.getElementById(id) as T;
const status = pick("status");
function account() {
    const state = auth.public();
    pick("account").textContent = state.loggedIn
        ? state.label + " · " + state.message
        : state.message;
    pick("login").hidden = state.loggedIn;
    pick("login").style.display = state.loggedIn ? "none" : "";
    pick("logout").hidden = !state.loggedIn;
}
account();
void auth.refresh().then(account);
pick("version").textContent = "AnnotationCapture " + __PRODUCT__;
pick("login").onsubmit = async (e) => {
    e.preventDefault();
    try {
        await auth.login(pick<HTMLInputElement>("code").value);
        pick<HTMLInputElement>("code").value = "";
        account();
    } catch (error) {
        status.textContent = (error as Error).message;
    }
};
pick("logout").onclick = () => {
    auth.logout();
    account();
};
for (const button of document.querySelectorAll<HTMLButtonElement>(
    "[data-action]",
)) {
    button.onclick = async () => {
        try {
            status.textContent =
                (await native(
                    button.dataset.action!,
                    button.dataset.mode || "",
                )) || "";
        } catch (error) {
            status.textContent = (error as Error).message;
        }
    };
}
