import { addStyle } from "dkh-ui";

export function annotationStyles() {
    addStyle({
        ":root": {
            "--ac-error-color": "#c43b36",
            "--ac-success-color": "#168346",
            "--ac-toolbar-border":
                "color-mix(in srgb, var(--font-color) 20%, transparent)",
            "--ac-toolbar-shadow":
                "color-mix(in srgb, var(--font-color) 15%, transparent)",
            "--ac-toolbar-muted":
                "color-mix(in srgb, var(--font-color) 78%, var(--bg))",
            "--ac-lasso-color": "#2b78e4",
            "--ac-lasso-fill": "#2b78e41a",
            "--ac-focus-color": "#4f98fa",
        },
        ".ac-button": {
            padding: "8px 14px",
            borderRadius: "var(--border-radius, 8px)",
            background: "var(--bar-bg)",
            border: "1px solid #8994a866",
            cursor: "pointer",
            font: "inherit",
        },
        ".ac-button:hover": {
            background: "var(--emphasis-color)",
            color: "var(--font-color-emphasis)",
        },
        ".ac-button:focus-visible, .ac-field:focus-visible": {
            outline: "3px solid var(--emphasis-color)",
            outlineOffset: "3px",
        },
        ".ac-button:active": { transform: "translateY(1px)" },
        ".ac-button:disabled": { opacity: "0.5", cursor: "wait" },
        ".ac-card .ac-button": {
            minHeight: "44px",
            height: "auto",
            whiteSpace: "nowrap",
        },
        ".ac-primary": {
            background: "var(--emphasis-color)",
            color: "var(--font-color-emphasis)",
        },
        ".ac-field": {
            width: "100%",
            border: "1px solid #8994a866",
            padding: "10px",
            borderRadius: "8px",
            background: "var(--bg)",
            color: "var(--font-color)",
            font: "inherit",
        },
        ".ac-field:hover": { background: "var(--bar-bg)" },
        "select.ac-field": {
            height: "auto",
            minHeight: "44px",
            padding: "8px 10px",
            lineHeight: "1.5",
        },
        ".ac-field[aria-invalid='true']": {
            borderColor: "var(--ac-error-color)",
        },
        ".ac-field:disabled": { opacity: "0.5", cursor: "not-allowed" },
        ".ac-pressure-settings": { gap: "8px", minWidth: "0" },
        ".ac-pressure-toggle": {
            display: "flex",
            alignItems: "center",
            gap: "8px",
            minHeight: "44px",
            cursor: "pointer",
        },
        ".ac-pressure-toggle:hover, .ac-pressure-toggle:active": {
            background: "var(--bar-bg)",
        },
        ".ac-pressure-toggle input:focus-visible, #ac-pressure-sensitivity:focus-visible":
            {
                outline: "2px solid var(--ac-focus-color)",
                outlineOffset: "2px",
            },
        ".ac-pressure-settings[data-state='loading']": { cursor: "progress" },
        ".ac-pressure-settings[data-state='error'] #ac-pressure-hint": {
            color: "var(--ac-error-color)",
        },
        ".ac-pressure-settings[data-state='success'] #ac-pressure-hint": {
            color: "var(--ac-success-color)",
        },
        ".ac-error": { color: "var(--ac-error-color)" },
        ".ac-success": { color: "var(--ac-success-color)" },
        "#ac-whiteboard-tools[data-state='loading'] #ac-whiteboard-status": {
            color: "var(--ac-toolbar-muted)",
        },
        "#ac-whiteboard-tools[data-state='error'] #ac-whiteboard-status": {
            color: "var(--ac-error-color)",
        },
        "#ac-whiteboard-tools[data-state='success'] #ac-whiteboard-status": {
            color: "var(--ac-success-color)",
        },
        "#ac-whiteboard-adjust[aria-pressed='true']": {
            outline: "2px solid var(--ac-focus-color)",
        },
        "#ac-whiteboard-status": { maxWidth: "360px", whiteSpace: "normal" },
        ".ac-overlay": {
            position: "fixed",
            inset: "0",
            zIndex: "100000",
            background: "var(--bg)",
            color: "var(--font-color)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "16px",
            padding: "24px",
        },
        ".ac-toolbar": {
            position: "fixed",
            right: "20px",
            bottom: "20px",
            zIndex: "10000",
            display: "flex",
            flexDirection: "row",
            gap: "6px 12px",
            alignItems: "center",
            flexWrap: "wrap",
            maxWidth: "calc(100vw - 40px)",
            padding: "8px",
            borderRadius: "12px",
            background: "var(--bg)",
            color: "var(--font-color)",
            border: "1px solid var(--ac-toolbar-border)",
            boxShadow: "0 4px 20px var(--ac-toolbar-shadow)",
            fontSize: "13px",
            lineHeight: "1.4",
        },
        ".ac-toolbar[hidden], .ac-toolbar [hidden]": {
            display: "none !important",
        },
        "#ac-completion": {
            left: "50%",
            right: "auto",
            bottom: "var(--ac-settings-bottom, 8px)",
            translate: "-50% 0",
            width: "max-content",
            maxWidth: "calc(100vw - 16px)",
            maxHeight: "30vh",
            overflow: "auto",
            boxSizing: "border-box",
            gap: "4px 8px",
            padding: "5px 6px",
            borderRadius: "9px",
        },
        "#ac-tool-options:not([hidden]), #ac-option-fields, #ac-option-fields > .ac-tool-fields":
            {
                display: "contents",
            },
        "#ac-expand-settings[hidden]": { display: "none !important" },
        "#ac-collapse-settings": {
            flex: "0 0 32px",
            width: "32px",
            height: "32px",
            borderRadius: "6px",
            order: "-2",
        },
        "#ac-collapse-settings:hover": { background: "var(--hover-color)" },
        "#ac-collapse-settings > .icon": { width: "16px", height: "16px" },
        ".ac-tool-fields": {
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "6px 14px",
        },
        ".ac-tool-field": {
            display: "flex",
            alignItems: "center",
            gap: "6px",
        },
        ".ac-tool-field input[type='number']": { width: "5em" },
        ".ac-tool-field input[type='color']": { width: "40px", height: "32px" },
        "#ac-completion .ac-tool-field": { gap: "4px" },
        "#ac-completion .ac-tool-field input[type='number']": {
            width: "4.25em",
        },
        "#ac-completion .ac-tool-field input[type='color']": {
            width: "32px",
            height: "28px",
        },
        "#ac-save-defaults:disabled:not([aria-busy='true']), #ac-whiteboard-status:empty, #ac-completion:not([data-tool='whiteboard']) #ac-whiteboard-status":
            {
                display: "none",
            },
        "#ac-completion:not([data-tool='whiteboard']) #ac-whiteboard-tools": {
            display: "contents",
        },
        "#ac-pen-width:not([hidden]), #ac-selection-hint": {
            position: "absolute",
            width: "1px",
            height: "1px",
            overflow: "hidden",
            clipPath: "inset(50%)",
        },
        ".ac-tool-field select": { width: "auto", maxWidth: "100%" },
        ".ac-tool-defaults": { gap: "12px" },
        ".ac-tool-default-group": {
            margin: "0",
            padding: "8px 0 8px 16px",
            border: "0",
            borderInlineStart: "1px solid var(--ac-toolbar-border)",
        },
        ".ac-tool-default-group legend": { fontWeight: "600" },
        ".ac-tool-default-group .ac-tool-fields": {
            display: "grid",
            justifyItems: "start",
        },
        ".ac-toolbar-collapsed": { visibility: "hidden" },
        "#ac-toolbar-ball:not([hidden])": {
            position: "fixed",
            left: "0",
            top: "0",
            zIndex: "10000",
            display: "grid",
            placeItems: "center",
            width: "44px",
            height: "44px",
            padding: "0",
            borderRadius: "50%",
            background: "var(--bg)",
            border: "1px solid var(--ac-toolbar-border)",
            boxShadow: "0 4px 20px var(--ac-toolbar-shadow)",
            touchAction: "none",
            userSelect: "none",
            cursor: "grab",
            transition: "background-color var(--transition)",
        },
        "#ac-toolbar-ball:not([hidden]):hover": { background: "var(--bar-bg)" },
        "#ac-toolbar-ball .icon": {
            width: "21px",
            height: "21px",
            pointerEvents: "none",
        },
        "#ac-toolbar-ball:active": { transform: "none" },
        "#ac-toolbar-ball[data-dragging]": { cursor: "grabbing" },
        "#ac-docked-toolbar": {
            position: "fixed",
            display: "flex",
            gap: "6px",
            alignItems: "flex-start",
            maxWidth: "calc(100vw - 16px)",
            zIndex: "10000",
            pointerEvents: "none",
        },
        "#ac-docked-toolbar[data-edge='right']": {
            flexDirection: "row-reverse",
        },
        "#ac-docked-toolbar > :is(#tool_bar, #draw_bar)": {
            position: "relative",
            inset: "auto !important",
            height: "auto",
            pointerEvents: "auto",
        },
        "#ac-docked-toolbar[data-edge='top'], #ac-docked-toolbar[data-edge='bottom']":
            {
                flexWrap: "wrap",
            },
        "#ac-docked-toolbar:is([data-edge='top'], [data-edge='bottom']) > :is(#tool_bar, #draw_bar), #ac-docked-toolbar:is([data-edge='top'], [data-edge='bottom']) #draw_main":
            {
                display: "flex",
                flexDirection: "row",
                flexWrap: "wrap",
                width: "max-content",
                maxWidth: "calc(100vw - 16px)",
            },
        ".ac-toolbar-group": {
            gap: "6px",
            alignItems: "center",
            flexWrap: "wrap",
            minWidth: "0",
        },
        ".ac-toolbar .ac-button": {
            minHeight: "44px",
            padding: "8px 12px",
            whiteSpace: "nowrap",
            color: "var(--font-color)",
        },
        "#ac-completion .ac-button": { minHeight: "34px", padding: "5px 8px" },
        "#ac-lasso-options .ac-button[aria-pressed='true'], #ac-derivation-toggle[aria-pressed='true']":
            {
                background: "var(--emphasis-color)",
                borderColor: "var(--ac-focus-color)",
                color: "var(--font-color-emphasis)",
            },
        ".ac-toolbar p": { margin: "0" },
        ".ac-toolbar > [role='status'], #ac-tool-options > [role='status']": {
            maxWidth: "min(100%, 54ch)",
            fontSize: "12px",
            color: "var(--ac-toolbar-muted)",
            overflowWrap: "anywhere",
            order: "1",
        },
        ".ac-toolbar > [role='status']:empty, #ac-tool-options > [role='status']:empty, #ac-pen-width:empty":
            {
                display: "none",
            },
        "#ac-pen-width": {
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            padding: "0 4px",
            color: "var(--ac-toolbar-muted)",
        },
        "#ac-formula-actions": {
            display: "contents",
        },
        "#ac-formula-actions > .ac-button": {
            order: "-1",
        },
        "#ac-derivation-preview": {
            position: "absolute",
            zIndex: "2",
            pointerEvents: "none",
            opacity: "0.62",
            background: "transparent",
            border: "0",
            borderBottom: "2px dashed var(--ac-focus-color)",
            padding: "0",
            boxSizing: "content-box",
            lineHeight: "0",
        },
        "#ac-derivation-preview canvas": {
            width: "100%",
            height: "100%",
            pointerEvents: "none",
        },
        "#ac-derivation-preview:focus-visible": {
            outline: "2px solid var(--ac-focus-color)",
        },
        "#ac-finish": {
            fontWeight: "600",
            background: "var(--emphasis-color)",
            color: "var(--font-color-emphasis)",
        },
        "#draw_bar": { height: "max-content" },
        "#draw_bar:has(#draw_side:not(.draw_side_hide))": { zIndex: "10001" },
        "#ac-whiteboard[data-state='loading']": {
            color: "var(--ac-toolbar-muted)",
        },
        "#ac-whiteboard[data-state='error']": {
            color: "var(--ac-error-color)",
        },
        "#ac-whiteboard[data-state='success']": {
            background: "var(--emphasis-color)",
            color: "var(--font-color-emphasis)",
        },
        ".ac-status": {
            whiteSpace: "pre-wrap",
            lineHeight: "1.6",
            maxWidth: "70ch",
        },
        ".ac-card": {
            padding: "20px",
            border: "1px solid #8994a844",
            borderRadius: "12px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
        },
    });
}
