import ai_check from "../assets/icons/ai_check.svg?raw";
import arrow from "../assets/icons/arrow.svg?raw";
import browser from "../assets/icons/browser.svg?raw";
import circle from "../assets/icons/circle.svg?raw";
import clear from "../assets/icons/clear.svg?raw";
import close from "../assets/icons/close.svg?raw";
import copy from "../assets/icons/copy.svg?raw";
import remove from "../assets/icons/delete.svg?raw";
import ding from "../assets/icons/ding.svg?raw";
import down from "../assets/icons/down.svg?raw";
import draw from "../assets/icons/draw.svg?raw";
import eraser from "../assets/icons/eraser.svg?raw";
import file from "../assets/icons/file.svg?raw";
import formula from "../assets/icons/formula.svg?raw";
import free_select from "../assets/icons/free_select.svg?raw";
import help from "../assets/icons/help.svg?raw";
import last from "../assets/icons/last.svg?raw";
import line from "../assets/icons/line.svg?raw";
import next from "../assets/icons/next.svg?raw";
import number from "../assets/icons/number.svg?raw";
import ocr from "../assets/icons/ocr.svg?raw";
import open from "../assets/icons/open.svg?raw";
import paste from "../assets/icons/paste.svg?raw";
import polygon from "../assets/icons/polygon.svg?raw";
import polyline from "../assets/icons/polyline.svg?raw";
import position from "../assets/icons/position.svg?raw";
import rect from "../assets/icons/rect.svg?raw";
import rect_select from "../assets/icons/rect_select.svg?raw";
import regex from "../assets/icons/regex.svg?raw";
import save from "../assets/icons/save.svg?raw";
import scan from "../assets/icons/scan.svg?raw";
import screen from "../assets/icons/screen.svg?raw";
import setting from "../assets/icons/setting.svg?raw";
import shapes from "../assets/icons/shapes.svg?raw";
import size from "../assets/icons/size.svg?raw";
import text from "../assets/icons/text.svg?raw";
import translate from "../assets/icons/translate.svg?raw";

// The same artwork as the capture window. Render only bundled icons and retain
// the visible label as an accessible name even in the compact strips.
const artwork = {
    arrow,
    circle,
    line,
    polyline,
    polygon,
    rect,
    translate,
    scan,
    text,
    file,
    size,
    paste,
    ding,
    open,
    help,
    regex,
    draw,
    shapes,
    free_select,
    eraser,
    last,
    next,
    clear,
    delete: remove,
    setting,
    rect_select,
    ai_check,
    ocr,
    number,
    close,
    screen,
    browser,
    down,
    copy,
    formula,
    save,
    position,
};
export function toolIcon(element: HTMLElement, name: keyof typeof artwork) {
    const label = element.textContent || element.title;
    if (!label) return;
    element.setAttribute("aria-label", label);
    if (!element.title.includes(label)) element.title = label;
    const icon = document.createElement("span");
    icon.className = "inkIcon";
    icon.setAttribute("aria-hidden", "true");
    const raw = artwork[name];
    icon.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent(raw)}")`;
    element.classList.add("inkTool", "inkCompact");
    element.replaceChildren(icon);
}
