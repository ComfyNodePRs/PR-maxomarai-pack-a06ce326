import { app } from "../../../scripts/app.js";
import { ComfyWidgets } from "../../../scripts/widgets.js";
import { h as _h, render as _render } from "https://esm.sh/preact@10.19.3";
import { useState as _usePreactState } from "https://esm.sh/preact@10.19.3/hooks";
import htm from "https://esm.sh/htm@3.1.1";
import {
    Shuffle, RotateCcw,
    ScanSearch, Radar,
    Settings, Plug, FileText, RefreshCw,
    Sparkles, Check, Maximize2,
    ChevronDown, ChevronUp,
    X as LucideX,
    Plus, Minus, Trash2,
} from "https://esm.sh/lucide@0.469.0";

const _html = htm.bind(_h);

/* localStorage key for the LoRA section's expanded/collapsed preference.
 * Module-scope so both LoraSection and the mount code can reference it. */
const LORA_EXPANDED_KEY = "tlms.lorasExpanded";

/* Lucide icons are ["tag", attrs, [["tag", attrs], ...]] trees. Convert
 * to a Preact vnode so we can drop them into our htm templates. */
function _renderLucide(iconNode, size = 14) {
    if (!Array.isArray(iconNode)) return null;
    const [tag, attrs, children = []] = iconNode;
    const finalAttrs = { ...attrs };
    if (tag === "svg") {
        finalAttrs.width = size;
        finalAttrs.height = size;
        finalAttrs.style = { ...(finalAttrs.style || {}), display: "block", flexShrink: 0 };
    }
    const kids = children.map((c, i) => {
        if (!Array.isArray(c)) return null;
        const [ctag, cattrs] = c;
        return _h(ctag, { ...cattrs, key: i });
    });
    return _h(tag, finalAttrs, kids);
}

/* ═══════════════════════════════════════════════════════════
   THE LAST MODEL SWITCHER by Maxomarai
   ═══════════════════════════════════════════════════════════ */

/* ─── Helpers ─── */
function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }
function aspectStr(w, h) { const g = gcd(w, h); return `${w / g}:${h / g}`; }

/* ─── Output slot indices (no CLIP) ───
 * 0=model, 1=vae, 2=positive, 3=negative, 4=width, 5=height, 6=steps, 7=cfg, 8=seed */
const OUTPUT_LABELS = ["model", "vae", "positive", "negative", "width", "height", "steps", "cfg", "seed"];
const OUTPUT_MAP = {
    4: "width",
    5: "height",
    6: "steps",
    7: "cfg",
    8: "seed",
};

/* ─── Find a widget by name (handles DynamicCombo prefix variants) ─── */
function findWidget(node, name) {
    if (!node.widgets) return null;
    const candidates = [name, `model.${name}`, name.replace("model.", "")];
    for (const w of node.widgets) {
        if (candidates.includes(w.name)) return w;
    }
    for (const w of node.widgets) {
        if (w.name && w.name.endsWith(`.${name}`)) return w;
        if (w.name && w.name.endsWith(name)) return w;
    }
    return null;
}

/* ─── Get model name from node ─── */
function getName(node) {
    if (node.widgets) {
        for (const w of node.widgets) {
            if (w.name === "model" || w.name === "model.model") {
                const v = w.value;
                if (typeof v === "string" && v) return v.replace(/\s*\[MISSING\]/, "").trim();
                if (typeof v === "object" && v) {
                    const n = v.model || v.value || "";
                    if (n) return String(n).replace(/\s*\[MISSING\]/, "").trim();
                }
            }
        }
    }
    if (node.widgets_values && typeof node.widgets_values[0] === "string" && node.widgets_values[0].length > 3) {
        return node.widgets_values[0].replace(/\s*\[MISSING\]/, "").trim();
    }
    return "";
}

/* ─── Get selected resolution from node ─── */
function getResolution(node) {
    const w = findWidget(node, "resolution");
    return w ? w.value : "";
}

/* ─── Get selected megapixels from node ─── */
function getMegapixels(node) {
    const w = findWidget(node, "megapixels");
    return w ? w.value : "";
}

/* ─── Parse megapixel string like "1.0 MP" -> 1.0 ─── */
function parseMp(s) {
    if (!s) return 0;
    const m = String(s).match(/([\d.]+)/);
    return m ? parseFloat(m[1]) : 0;
}

/* ─── Scale resolution by megapixels ─── */
function scaleResolution(baseW, baseH, mp) {
    if (!mp || mp <= 0) return [baseW, baseH];
    const aspect = baseW / baseH;
    const total = mp * 1024 * 1024;
    const h = Math.sqrt(total / aspect);
    const width = Math.round((h * aspect) / 8) * 8;
    const height = Math.round(h / 8) * 8;
    return [width, height];
}

/* ─── Fetch preset info ─── */
async function fetchInfo(name) {
    const r = await fetch(`/the_last_model_switcher/preset_info?name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error("Not found: " + name);
    return r.json();
}

/* ─── Set a widget value on a node by name ─── */
function setWidget(node, name, value) {
    if (!node.widgets) return;
    for (const w of node.widgets) {
        if (w.name === name) {
            w.value = value;
            w.callback?.(value);
            return;
        }
    }
}

/* ─── Show/hide a widget (preserves value, just hides UI) ─── */
function toggleWidget(widget, visible, node) {
    if (!widget) return;
    if (visible) {
        if (widget._hiddenType !== undefined) {
            widget.type = widget._hiddenType;
            delete widget._hiddenType;
        }
        if (widget._hiddenComputeSize) {
            widget.computeSize = widget._hiddenComputeSize;
            delete widget._hiddenComputeSize;
        } else {
            delete widget.computeSize;
        }
    } else {
        if (widget._hiddenType === undefined) {
            widget._hiddenType = widget.type;
            widget._hiddenComputeSize = widget.computeSize;
        }
        widget.type = "hidden";
        widget.computeSize = () => [0, -4];
    }
    /* V2 Vue mode: widget.type="hidden" is not honored by Vue renderers.
     * Hide the widget's outer row container — the `.lg-node-widget` wrapper
     * in Vue, or whatever carries [widget-name="…"] — otherwise the empty
     * grid row keeps its vertical space. Try multiple strategies because
     * different widget types expose different attributes. */
    if (node?.id !== undefined) {
        const hide = (el) => {
            if (!el) return false;
            const wrap = el.closest?.(".lg-node-widget") || el;
            wrap.style.display = visible ? "" : "none";
            return true;
        };

        const apply = () => {
            let hit = false;

            /* Strategy 1: [widget-name="…"] attribute (most widget types). */
            if (widget.name) {
                const sel = `[data-node-id="${node.id}"] [widget-name="${CSS.escape(widget.name)}"]`;
                document.querySelectorAll(sel).forEach((el) => { hit = hide(el) || hit; });
            }

            /* Strategy 2: widget.inputEl → climb to the row wrapper.
             * Covers widget types whose template doesn't emit widget-name
             * (e.g. some ComfyWidgets.STRING variants). */
            if (!hit && widget.inputEl && document.body.contains(widget.inputEl)) {
                hit = hide(widget.inputEl) || hit;
            }

            /* Strategy 3: if we have a node DOM element and widget index,
             * walk its lg-node-widget children by index as a last resort. */
            if (!hit && widget.name) {
                const nodeEls = document.querySelectorAll(`[data-node-id="${node.id}"]`);
                nodeEls.forEach((nodeEl) => {
                    nodeEl.querySelectorAll(".lg-node-widget").forEach((row) => {
                        if (row.textContent?.includes(widget.name)) {
                            hit = hide(row) || hit;
                        }
                    });
                });
            }

            return hit;
        };

        if (!apply()) {
            let attempts = 0;
            const intId = setInterval(() => {
                if (apply() || ++attempts > 30) clearInterval(intId);
            }, 100);
        }
    }
}

/* ─── Resolve width/height from preset info + resolution + megapixels ─── */
function resolveWidthHeight(info, resName, mpStr) {
    let baseW = 1024, baseH = 1024;
    if (resName && info.resolutions && info.resolutions[resName]) {
        [baseW, baseH] = info.resolutions[resName];
    } else if (info.default_resolution && info.resolutions[info.default_resolution]) {
        [baseW, baseH] = info.resolutions[info.default_resolution];
    }
    const mp = parseMp(mpStr);
    if (mp > 0) {
        [baseW, baseH] = scaleResolution(baseW, baseH, mp);
    }
    return [baseW, baseH];
}

/* ─── Update only width/height (for resolution/megapixels changes) ─── */
function updateResolution(node, info, resName, mpStr) {
    const [w, h] = resolveWidthHeight(info, resName, mpStr);
    setWidget(node, "width", w);
    setWidget(node, "height", h);
    node.setDirtyCanvas(true, true);
}

/* ─── Full populate: width/height + steps/cfg/guidance (for model changes) ─── */
function populateAll(node, info, resName, mpStr) {
    const [w, h] = resolveWidthHeight(info, resName, mpStr);
    setWidget(node, "width", w);
    setWidget(node, "height", h);
    setWidget(node, "steps", info.steps);
    setWidget(node, "cfg", info.cfg);
    setWidget(node, "guidance", info.guidance || 0);
    node.setDirtyCanvas(true, true);
}

/* ─── Push values to all connected downstream nodes ─── */
function pushValuesToConnectedNodes(node, vals) {
    if (!node.outputs || !vals) return;
    const graph = node.graph || app.graph;
    if (!graph) return;

    for (const [slotIdx, valKey] of Object.entries(OUTPUT_MAP)) {
        const output = node.outputs[parseInt(slotIdx)];
        if (!output || !output.links || !output.links.length) continue;
        const value = vals[valKey];
        if (value === undefined) continue;

        for (const linkId of output.links) {
            const link = graph.links?.get ? graph.links.get(linkId) : graph.links?.[linkId];
            if (!link) continue;

            const targetNode = graph.getNodeById(link.target_id);
            if (!targetNode || !targetNode.widgets) continue;

            const targetInput = targetNode.inputs?.[link.target_slot];
            if (!targetInput) continue;

            for (const widget of targetNode.widgets) {
                if (widget.name === targetInput.name) {
                    const numVal = Number(value);
                    const newVal = isNaN(numVal) ? value : numVal;
                    if (widget.value !== newVal) {
                        widget.value = newVal;
                        widget.callback?.(newVal);
                    }
                    break;
                }
            }
        }
    }
    app.graph.setDirtyCanvas(true, true);
}

/*
 * ─── Check connections and build warnings ───
 *
 * Output indices (no CLIP):
 *   0=MODEL, 1=VAE, 2=positive, 3=negative,
 *   4=width, 5=height, 6=steps, 7=cfg, 8=guidance, 9=seed
 */
function checkConnections(node, info) {
    const warnings = [];
    if (!node.outputs) return warnings;

    const hasLinks = (idx) => {
        const o = node.outputs[idx];
        return o && o.links && o.links.length > 0;
    };

    const isFlux = info && info.is_flux;
    const negSupported = info && info.negative_prompt_supported;

    if (!hasLinks(0)) warnings.push("MODEL output is not connected");
    if (!hasLinks(2)) warnings.push("positive output is not connected - KSampler needs it");
    if (!hasLinks(3) && !isFlux) warnings.push("negative output is not connected - recommended for this model");

    const posPrompt = node.widgets?.find(w => w.name === "positive_prompt");
    const negPrompt = node.widgets?.find(w => w.name === "negative_prompt");

    /* String()-wrap: widget.value is normally a string, but if an older
     * workflow restored a different type (e.g. widget-index drift after a
     * refactor left a number in a string slot), trim() would throw. */
    if (posPrompt && String(posPrompt.value ?? "").trim() === "") {
        warnings.push("Positive prompt is empty");
    }
    if (negPrompt && String(negPrompt.value ?? "").trim() !== "" && !negSupported) {
        warnings.push("Negative prompt will be ignored (not supported by this model)");
    }

    if (!hasLinks(4) && !hasLinks(5)) {
        warnings.push("width/height not connected - connect to EmptyLatentImage");
    }

    return warnings;
}

/* ─── Format info as readable text ─── */
function formatInfo(i, warnings) {
    const lines = [];
    const hr = "─".repeat(46);

    lines.push(`▸ ${i.name}`);
    if (i.description) {
        lines.push(`  ${i.description}`);
    }
    lines.push("");
    lines.push(hr);

    /* Model files */
    lines.push(`  model    ${i.diffusion_model}`);
    lines.push(`  clip     ${i.clip_type}`);
    lines.push(`  vae      ${i.vae}`);

    /* Recommended settings */
    lines.push("");
    lines.push(hr);
    lines.push("  Recommended settings");
    lines.push(hr);
    lines.push(`  sampler    ${i.sampler} / ${i.scheduler}`);
    lines.push(`  steps      ${i.steps}`);
    lines.push(`  cfg        ${i.cfg}`);
    if (i.guidance > 0) {
        lines.push(`  guidance   ${i.guidance} (auto-applied for Flux)`);
    }
    lines.push(`  negative   ${i.negative_prompt_supported ? "supported" : "not used (Flux)"}`);

    if (i.info_text) {
        lines.push("");
        lines.push(`  ${i.info_text}`);
    }

    /* Warnings (only shown if any) */
    const allWarnings = [];
    if (i.missing_files?.length) {
        allWarnings.push(`Missing files: ${i.missing_files.join(", ")}`);
    }
    if (warnings && warnings.length) {
        allWarnings.push(...warnings);
    }
    if (allWarnings.length) {
        lines.push("");
        lines.push(hr);
        lines.push("  Warnings");
        lines.push(hr);
        allWarnings.forEach(w => lines.push(`  • ${w}`));
    }

    return lines.join("\n");
}

/* ─── Ensure text widget exists on node ─── */
function getOrCreateTextWidget(node) {
    let w = node.widgets?.find(w => w.name === "_tlms_info");
    if (w) return w;

    try {
        const widgetData = ComfyWidgets["STRING"](node, "_tlms_info", ["STRING", { multiline: true }], app);
        w = widgetData.widget;
        w.serialize = false;
        if (!w.value) w.value = "";

        /* Style the DOM element if available (ComfyUI V2 may not create inputEl). */
        if (w.inputEl) {
            try {
                w.inputEl.readOnly = true;
                w.inputEl.style.opacity = "0.85";
                w.inputEl.style.fontSize = "10px";
                w.inputEl.style.fontFamily = "'Consolas', 'JetBrains Mono', monospace";
                w.inputEl.style.background = "rgba(12,15,25,0.92)";
                w.inputEl.style.color = "#c0c8d8";
                w.inputEl.style.border = "1px solid rgba(60,70,90,0.4)";
                w.inputEl.style.borderRadius = "6px";
                w.inputEl.style.padding = "8px 10px";
                w.inputEl.style.lineHeight = "1.55";
                w.inputEl.style.resize = "vertical";
                w.inputEl.style.minHeight = "80px";
                augmentTextarea(w.inputEl);
            } catch (e) { /* ignore styling errors */ }
        }
        return w;
    } catch (e) {
        console.warn("[TLMS] Could not create info widget:", e);
        return null;
    }
}

/* ─── Show info text in node ─── */
function showText(node, text) {
    const w = getOrCreateTextWidget(node);
    if (!w) return;
    w.value = text;
    if (w.inputEl) {
        try {
            w.inputEl.value = text;
            w.inputEl.style.height = "auto";
            w.inputEl.style.height = w.inputEl.scrollHeight + "px";
        } catch (e) { /* ignore DOM errors */ }
    }
    requestAnimationFrame(() => {
        if (node.computeSize) {
            const sz = node.computeSize();
            const minW = node._tlmsMinWidth || 500;
            /* Never shrink width below user's current size or our minimum */
            node.size[0] = Math.max(node.size[0] || 0, minW);
            node.size[1] = Math.max(node.size[1] || 0, sz[1]);
        }
        node.setDirtyCanvas?.(true, true);
    });
}

/* ─── Document-level event stopper (run-once) ─────────────────────────────
 *
 * LiteGraph's canvas attaches mouse/pointer listeners at document level
 * in capture phase, which fire BEFORE any listener on the toolbar-slot
 * element itself (capture traverses root → target). Installing an earlier
 * document-capture listener here lets us stopImmediatePropagation on any
 * event whose target lives inside a .tlms-toolbar-slot subtree — before
 * LiteGraph's handler (which opens the "Value […] OK" prompt) runs. */
function installTlmsEventGuard() {
    if (window.__tlmsEventGuard) return;
    window.__tlmsEventGuard = true;
    const swallow = (e) => {
        const t = e.target;
        if (t && t.closest && t.closest(".tlms-toolbar-slot")) {
            e.stopImmediatePropagation();
        }
    };
    /* Block only the down/up/move events that LiteGraph uses to open its
     * widget-value prompt. The synthesized `click` / `dblclick` must keep
     * flowing so the button's own onClick handler fires. */
    for (const ev of [
        "pointerdown", "pointermove", "pointerup",
        "mousedown",   "mousemove",   "mouseup",
    ]) {
        document.addEventListener(ev, swallow, { capture: true });
    }
}

/* ─── Install global CSS once (targets Vue-mode TLMS nodes via .tlms-node) ─── */
function installTlmsCss() {
    if (document.getElementById("tlms-styles")) return;
    const style = document.createElement("style");
    style.id = "tlms-styles";
    style.textContent = `
        /* Textarea styling.
         * Primary selector: [data-tlms] on the textarea itself — this is
         * reliable because setupPromptTextareaStyling re-applies the
         * attribute after every Vue re-render via MutationObserver.
         * Secondary: .tlms-node textarea (descendant) for the case where
         * the node class IS an ancestor, but that's not guaranteed in
         * Vue mode across all subtrees. */
        textarea[data-tlms],
        .tlms-node textarea,
        .tlms-node .p-textarea {
            resize: vertical !important;
            min-height: 60px !important;
        }
        /* Visible resize corner — three diagonal grip strokes in the
         * bottom-right, rendered as an inline SVG. Opacity ramps from
         * subtle (outer) to bold (inner corner) for a classic handle look. */
        textarea[data-tlms]::-webkit-resizer,
        .tlms-node textarea::-webkit-resizer {
            background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'><g stroke='%239580ff' stroke-width='2' stroke-linecap='round' fill='none'><path d='M 12 3 L 3 12' opacity='0.4'/><path d='M 12 7 L 7 12' opacity='0.65'/><path d='M 12 11 L 11 12' opacity='0.95'/></g></svg>");
            background-repeat: no-repeat;
            background-position: bottom right;
            background-size: 14px 14px;
            background-color: transparent;
            border-bottom-right-radius: 6px;
        }
        textarea[data-tlms],
        .tlms-node textarea {
            scrollbar-width: thin;
            scrollbar-color: rgba(149,128,255,0.5) transparent;
        }
        textarea[data-tlms]::-webkit-scrollbar,
        .tlms-node textarea::-webkit-scrollbar {
            width: 8px;
        }
        textarea[data-tlms]::-webkit-scrollbar-thumb,
        .tlms-node textarea::-webkit-scrollbar-thumb {
            background: rgba(149,128,255,0.5);
            border-radius: 4px;
        }
        /* Narrow buttons: match value-column width. PrimeVue buttons on TLMS
         * nodes have w-full (100%). Override to align with number-value fields. */
        .tlms-node .lg-widget button,
        .tlms-node .lg-widget .p-button {
            width: 72% !important;
            margin-left: 28% !important;
        }
        /* Preact toolbars (e.g. seed): the segmented buttons inside the
         * toolbar should NOT be narrowed — they're already packed tight. */
        .tlms-node .tlms-toolbar button {
            width: auto !important;
            margin-left: 0 !important;
        }
        /* Hide the (now DOM-rendered) backing widgets so they don't leave
         * ghost layout space in Vue mode. */
        .tlms-node [widget-name="_tlms_seed_toolbar"],
        .tlms-node [widget-name="_tlms_model_toolbar"],
        .tlms-node [widget-name="_tlms_admin_toolbar"],
        .tlms-node [widget-name="_tlms_prompt_toolbar"],
        .tlms-node [widget-name="_tlms_lora_section"],
        .tlms-node [widget-name="loras_json"] {
            padding: 0 !important;
        }
        /* Toolbar layout. The Vue-rendered wrapper around us is a
         * flex-column with col-span-2 — i.e. ITS OWN width already
         * matches the node's value-column span. So we just fill 100% of
         * that width with a plain block, and the pill-toolbar inside
         * tracks automatically on resize. (Subgrid was attempted but
         * our parent is flex, not grid, so subgrid silently falls back
         * to a 2-col implicit grid that pushed the toolbar to the right
         * half — the "small, right-aligned on first add" symptom.) */
        .tlms-node .tlms-toolbar-slot {
            display: block !important;
            width: 100%;
            box-sizing: border-box;
        }
        .tlms-node .tlms-toolbar-slot > .tlms-toolbar {
            width: 100%;
            min-width: 0;
        }
    `;
    document.head.appendChild(style);
}

/* ─── Find node's Vue DOM element(s), mark with .tlms-node + hook wheel.
 *
 * Vue may render the same node across multiple [data-node-id] elements
 * (selection overlay, widget-slot, etc.) — we tag ALL of them so CSS
 * selectors scoped via `.tlms-node ...` reliably reach textarea/toolbar
 * descendants regardless of which subtree they end up in. */
function attachVueNodeStyling(node) {
    if (!node || node.id === undefined) return;

    function apply() {
        const els = document.querySelectorAll(`[data-node-id="${node.id}"]`);
        if (!els.length) return false;
        els.forEach((el) => {
            el.classList.add("tlms-node");
            if (!el._tlmsWheelAttached) {
                el._tlmsWheelAttached = true;
                el.addEventListener("wheel", (ev) => {
                    const t = ev.target;
                    if (t && t.tagName === "TEXTAREA" &&
                        t.scrollHeight > t.clientHeight) {
                        ev.stopPropagation();
                    }
                }, { passive: true, capture: true });
            }
        });
        return true;
    }

    if (apply()) return;

    /* Vue may not have rendered yet — retry for up to ~3s. */
    let attempts = 0;
    const intId = setInterval(() => {
        if (apply() || ++attempts > 30) clearInterval(intId);
    }, 100);
}

/* ─── Mark a textarea so it gets TLMS styling + wheel-scroll isolation ─── */
function augmentTextarea(el) {
    if (!el || el._tlmsAugmented) return;
    el._tlmsAugmented = true;
    el.setAttribute("data-tlms", "");
    /* When hovering the textarea, let the wheel scroll the textarea itself
     * instead of zooming the ComfyUI canvas. Only block propagation when
     * there is overflow to scroll, so short text still pans the canvas. */
    el.addEventListener("wheel", (ev) => {
        const canScroll = el.scrollHeight > el.clientHeight;
        if (canScroll) ev.stopPropagation();
    }, { passive: true });
}

/* ─── Enable drag-to-resize on prompt textareas (vertical only).
 *
 * Vue re-renders textareas when the node is dragged, loaded from a
 * workflow, or its `type` toggles. Each re-render creates a NEW <textarea>
 * element, detaches the old one, and the cached `widget.inputEl` becomes
 * stale. So instead of relying on the cached ref, we:
 *   1) find textareas via DOM query on the node's container,
 *   2) apply inline styles + data-tlms to every live textarea we find,
 *   3) set up a MutationObserver so re-inserted textareas get styled too.
 */
function applyTextareaStyles(ta) {
    if (!ta || ta._tlmsStyled) return;
    ta._tlmsStyled = true;
    try {
        ta.style.resize = "vertical";
        ta.style.minHeight = "60px";
        augmentTextarea(ta);
    } catch (e) { /* ignore */ }
}

function setupPromptTextareaStyling(node) {
    if (!node || node.id === undefined) return;

    function styleNow() {
        const nodeEls = document.querySelectorAll(`[data-node-id="${node.id}"]`);
        let touched = 0;
        nodeEls.forEach((nodeEl) => {
            nodeEl.querySelectorAll("textarea").forEach((ta) => {
                if (!ta._tlmsStyled) {
                    applyTextareaStyles(ta);
                    touched++;
                }
            });
        });
        return { found: nodeEls.length, touched };
    }

    styleNow();

    /* Retry for ~3s in case Vue hasn't rendered the textareas yet. */
    let attempts = 0;
    const intId = setInterval(() => {
        const r = styleNow();
        if (r.found && ++attempts > 30) clearInterval(intId);
        if (!r.found && attempts > 30) clearInterval(intId);
    }, 100);

    /* Persistent: after 3s, set up a MutationObserver so re-rendered
     * textareas (dragged, reconfigured, etc.) get re-styled. */
    setTimeout(() => {
        const nodeEls = document.querySelectorAll(`[data-node-id="${node.id}"]`);
        nodeEls.forEach((nodeEl) => {
            if (nodeEl._tlmsObserved) return;
            nodeEl._tlmsObserved = true;
            const obs = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    for (const added of m.addedNodes) {
                        if (added.nodeType !== 1) continue;
                        if (added.tagName === "TEXTAREA") applyTextareaStyles(added);
                        added.querySelectorAll?.("textarea").forEach(applyTextareaStyles);
                    }
                }
            });
            obs.observe(nodeEl, { childList: true, subtree: true });
        });
    }, 3000);
}

/* Back-compat alias — older code paths still call enableVerticalResize. */
const enableVerticalResize = setupPromptTextareaStyling;

/* ─── Narrow a button widget's visual draw to match value-column width ─── */
function narrowButton(w) {
    if (!w || w.type !== "button" || w._tlmsNarrowed) return;
    w._tlmsNarrowed = true;

    const LEFT_FRAC = 0.28;   /* start where number-value columns start */
    const RIGHT_MARGIN = 18;  /* right padding (matches node inner margin) */

    w.draw = function (ctx, node, widget_width, y, H) {
        const bx = widget_width * LEFT_FRAC;
        const bw = widget_width - bx - RIGHT_MARGIN;
        if (bw < 40) {
            /* node too narrow, fall back to full width */
            const m = 15;
            ctx.fillStyle = LiteGraph.WIDGET_BGCOLOR || "#222";
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(m, y, widget_width - m * 2, H, H * 0.5);
            else ctx.rect(m, y, widget_width - m * 2, H);
            ctx.fill();
            ctx.strokeStyle = LiteGraph.WIDGET_OUTLINE_COLOR || "#666";
            ctx.stroke();
            ctx.fillStyle = LiteGraph.WIDGET_TEXT_COLOR || "#ddd";
            ctx.textAlign = "center";
            ctx.fillText(this.name || "", widget_width * 0.5, y + H * 0.7);
            return;
        }

        ctx.fillStyle = this.clicked ? "rgba(149,128,255,0.45)" : (LiteGraph.WIDGET_BGCOLOR || "#222");
        ctx.strokeStyle = LiteGraph.WIDGET_OUTLINE_COLOR || "#666";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, y, bw, H, H * 0.5);
        else ctx.rect(bx, y, bw, H);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = LiteGraph.WIDGET_TEXT_COLOR || "#ddd";
        ctx.textAlign = "center";
        ctx.fillText(this.name || "", bx + bw / 2, y + H * 0.7);
    };
}

function narrowAllButtons(node) {
    if (!node.widgets) return;
    for (const w of node.widgets) narrowButton(w);
}

/* ─── Generic Preact toolbar (segmented row of icon+label buttons) ─── */
const TOOLBAR_BTN_BASE = {
    flex: "1",
    padding: "6px 8px",
    border: "none",
    background: "rgba(149,128,255,0.12)",
    color: "#e0dcff",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    transition: "background 0.12s",
    minWidth: "0",
};
const TOOLBAR_ICON = { fontSize: "14px", opacity: "0.9", flexShrink: "0" };
const TOOLBAR_LABEL = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const TOOLBAR_CONTAINER = {
    display: "flex",
    gap: "0",
    borderRadius: "999px",
    overflow: "hidden",
    border: "1px solid rgba(149,128,255,0.35)",
    boxSizing: "border-box",
    /* width/margin delegated to CSS: see .tlms-toolbar-slot rules in
     * installTlmsCss() — toolbar lands in the node grid's value column
     * via subgrid so it tracks exactly with the field value columns
     * (no more hardcoded 28/72% that drifts on resize). */
};

function ToolbarButton({ icon, label, onClick, title, divider, disabled }) {
    const base = divider
        ? { ...TOOLBAR_BTN_BASE, borderRight: "1px solid rgba(149,128,255,0.3)" }
        : TOOLBAR_BTN_BASE;
    const style = disabled
        ? { ...base, opacity: "0.4", cursor: "not-allowed", background: "rgba(149,128,255,0.06)" }
        : base;
    const iconContent = Array.isArray(icon)
        ? _renderLucide(icon, 14)
        : _html`<span style=${TOOLBAR_ICON}>${icon}</span>`;
    const bgIn = disabled ? null : (e) => e.currentTarget.style.background = "rgba(149,128,255,0.24)";
    const bgOut = disabled ? null : (e) => e.currentTarget.style.background = "rgba(149,128,255,0.12)";
    return _html`
        <button
            onClick=${disabled ? null : onClick}
            onMouseOver=${bgIn}
            onMouseOut=${bgOut}
            disabled=${disabled}
            style=${style}
            title=${title || label}
        >
            ${iconContent}
            <span style=${TOOLBAR_LABEL}>${label}</span>
        </button>
    `;
}

function Toolbar({ items, className }) {
    return _html`
        <div class=${`tlms-toolbar ${className || ""}`} style=${TOOLBAR_CONTAINER}>
            ${items.map((item, i) => _html`
                <${ToolbarButton}
                    key=${item.label}
                    icon=${item.icon}
                    label=${item.label}
                    onClick=${item.onClick}
                    title=${item.title}
                    divider=${i < items.length - 1}
                />
            `)}
        </div>
    `;
}

/* ─── LoRA filename cache ────────────────────────────────────────────
 * Hits /list_loras once per page-load; the list rarely changes mid-
 * session. Returns a promise that callers can `await` safely. */
let _loraListPromise = null;
function getLoraList(force = false) {
    if (force || !_loraListPromise) {
        _loraListPromise = fetch("/the_last_model_switcher/list_loras")
            .then(r => r.json())
            .then(d => Array.isArray(d?.loras) ? d.loras : [])
            .catch(() => []);
    }
    return _loraListPromise;
}

/* Mount a toolbar as a DOM widget on the node. The container gets the
 * `.tlms-toolbar-slot` class which makes it participate in the node's
 * 3-column grid (auto / minmax(0,1fr) / auto) via CSS subgrid so the
 * toolbar row tracks exactly with the field value columns.
 *
 * `itemsOrFn` can be either an array or a function that returns the
 * current array. Use a function when item state (e.g. disabled) depends
 * on mutable node state and call .refresh() to rebuild. */
function mountToolbar(node, widgetName, itemsOrFn, extraClass) {
    const container = document.createElement("div");
    container.className = "tlms-toolbar-slot";
    container.style.cssText = "width:100%;box-sizing:border-box;";

    /* Block pointer/mouse down/up/move from bubbling to the LiteGraph
     * canvas, which would otherwise treat the interaction as a widget-
     * value edit and pop up its "Value […] OK" prompt dialog.
     *
     * IMPORTANT: do NOT swallow click/dblclick/contextmenu here. Those
     * are needed for the Preact-attached onClick handlers on the buttons
     * inside this toolbar to fire. The document-level guard in
     * installTlmsEventGuard() already stops LiteGraph's mousedown flow
     * earlier; this slot-level listener is belt-and-suspenders for the
     * down/up family only. */
    const swallow = (e) => e.stopPropagation();
    for (const ev of [
        "pointerdown", "pointermove", "pointerup",
        "mousedown",   "mousemove",   "mouseup",
    ]) {
        container.addEventListener(ev, swallow, { capture: true });
    }

    node.addDOMWidget(widgetName, "preact", container, {
        serialize: false,
        hideOnZoom: false,
    });
    const refresh = () => {
        const items = typeof itemsOrFn === "function" ? itemsOrFn() : itemsOrFn;
        _render(
            _html`<${Toolbar} items=${items} className=${extraClass || ""} />`,
            container,
        );
    };
    refresh();
    return { container, refresh };
}

/* ─── LoRA section (expandable list of LoRA slots) ───────────────── */
function _parseLoras(json) {
    try {
        const arr = JSON.parse(json || "[]");
        if (!Array.isArray(arr)) return [];
        return arr
            .filter(x => x && typeof x === "object")
            .map(x => ({
                name: String(x.name || ""),
                strength_model: Number.isFinite(+x.strength_model) ? +x.strength_model : 1.0,
                strength_clip:  Number.isFinite(+x.strength_clip)  ? +x.strength_clip  : 1.0,
            }));
    } catch (e) {
        return [];
    }
}

const LORA_ROW_STYLE = {
    display: "flex",
    gap: "6px",
    alignItems: "center",
    padding: "6px 8px",
    background: "rgba(149,128,255,0.06)",
    border: "1px solid rgba(149,128,255,0.2)",
    borderRadius: "6px",
    marginTop: "4px",
};
const LORA_SELECT_STYLE = {
    flex: "1 1 auto",
    minWidth: "0",
    padding: "4px 6px",
    background: "#17161e",
    color: "#e0dcff",
    border: "1px solid rgba(149,128,255,0.3)",
    borderRadius: "4px",
    fontSize: "12px",
};
const LORA_NUMBER_STYLE = {
    width: "52px",
    padding: "4px 6px",
    background: "#17161e",
    color: "#e0dcff",
    border: "1px solid rgba(149,128,255,0.3)",
    borderRadius: "4px",
    fontSize: "12px",
    textAlign: "right",
};
const LORA_ICONBTN_STYLE = {
    padding: "4px",
    background: "rgba(149,128,255,0.12)",
    color: "#e0dcff",
    border: "1px solid rgba(149,128,255,0.3)",
    borderRadius: "4px",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
};

function LoraSection({ initial, expanded, loraList, onChange, onToggle }) {
    const [slots, setSlots] = _usePreactState(initial);
    function update(newSlots) {
        setSlots(newSlots);
        onChange(newSlots);
    }
    function addSlot() {
        update([...slots, { name: "", strength_model: 1.0, strength_clip: 1.0 }]);
    }
    function removeSlot(i) {
        const next = slots.slice();
        next.splice(i, 1);
        update(next);
    }
    function setSlotField(i, field, value) {
        const next = slots.slice();
        next[i] = { ...next[i], [field]: value };
        update(next);
    }

    return _html`
        <div style=${{ width: "100%", boxSizing: "border-box" }}>
            <div style=${{
                display: "flex", alignItems: "center", gap: "6px",
                padding: "4px 0", fontSize: "12px", fontWeight: 600,
                color: "#9580ff", textTransform: "uppercase", letterSpacing: "0.5px",
            }}>
                <button
                    onClick=${onToggle}
                    title=${expanded ? "Collapse LoRA section" : "Expand LoRA section"}
                    style=${{ ...LORA_ICONBTN_STYLE, padding: "2px" }}
                >
                    ${_renderLucide(expanded ? ChevronUp : ChevronDown, 14)}
                </button>
                <span>LoRAs (${slots.length})</span>
                <span style=${{ flex: 1 }} />
                <button
                    onClick=${addSlot}
                    title="Add a new LoRA slot"
                    style=${LORA_ICONBTN_STYLE}
                >
                    ${_renderLucide(Plus, 14)}
                </button>
            </div>
            ${expanded && slots.map((s, i) => _html`
                <div style=${LORA_ROW_STYLE} key=${i}>
                    <select
                        value=${s.name}
                        onChange=${(e) => setSlotField(i, "name", e.currentTarget.value)}
                        style=${LORA_SELECT_STYLE}
                        title="LoRA filename"
                    >
                        <option value="">— select LoRA —</option>
                        ${loraList.map(n => _html`<option value=${n}>${n}</option>`)}
                    </select>
                    <input
                        type="number"
                        step="0.05"
                        value=${s.strength_model}
                        onInput=${(e) => setSlotField(i, "strength_model", parseFloat(e.currentTarget.value) || 0)}
                        style=${LORA_NUMBER_STYLE}
                        title="strength_model"
                    />
                    <input
                        type="number"
                        step="0.05"
                        value=${s.strength_clip}
                        onInput=${(e) => setSlotField(i, "strength_clip", parseFloat(e.currentTarget.value) || 0)}
                        style=${LORA_NUMBER_STYLE}
                        title="strength_clip"
                    />
                    <button
                        onClick=${() => removeSlot(i)}
                        title="Remove this LoRA slot"
                        style=${LORA_ICONBTN_STYLE}
                    >
                        ${_renderLucide(Trash2, 14)}
                    </button>
                </div>
            `)}
        </div>
    `;
}

/* ─── Pop-out prompt editor (modal overlay) ─── */
function openPromptEditor(node) {
    const posW = node.widgets?.find(w => w.name === "positive_prompt");
    const negW = node.widgets?.find(w => w.name === "negative_prompt");
    const infoW = node.widgets?.find(w => w.name === "_tlms_info");

    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:10000;display:flex;align-items:center;justify-content:center;";

    const panel = document.createElement("div");
    panel.style.cssText = "background:#1e1f29;color:#f8f8f2;padding:16px;border-radius:8px;width:85vw;height:85vh;max-width:1400px;display:flex;flex-direction:column;gap:10px;box-shadow:0 8px 32px rgba(0,0,0,0.5);border:1px solid #3b3750;font-family:system-ui,sans-serif;";

    const hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    const title = document.createElement("h3");
    title.textContent = "The Last Model Switcher — Prompt Editor";
    title.style.cssText = "margin:0;font-size:15px;color:#9580ff;font-weight:600;";
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "\u2715";
    closeBtn.style.cssText = "background:transparent;border:none;color:#f8f8f2;font-size:22px;cursor:pointer;padding:0 8px;line-height:1;";
    hdr.appendChild(title);
    hdr.appendChild(closeBtn);

    const body = document.createElement("div");
    body.style.cssText = "flex:1;display:flex;flex-direction:column;gap:10px;overflow:hidden;min-height:0;";

    function makeSection(label, value, readonly, mono) {
        const wrap = document.createElement("div");
        wrap.style.cssText = "display:flex;flex-direction:column;flex:1;min-height:0;gap:4px;";
        const lbl = document.createElement("div");
        lbl.textContent = label;
        lbl.style.cssText = "font-size:11px;color:#7970a9;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;";
        const ta = document.createElement("textarea");
        ta.value = value || "";
        ta.readOnly = !!readonly;
        const ff = mono ? "'Consolas','JetBrains Mono',monospace" : "system-ui,sans-serif";
        ta.style.cssText = `flex:1;width:100%;background:#17161e;color:#f8f8f2;border:1px solid #3b3750;border-radius:6px;padding:12px;font-family:${ff};font-size:13px;line-height:1.5;resize:none;box-sizing:border-box;${readonly?'opacity:0.85;':''}`;
        wrap.appendChild(lbl);
        wrap.appendChild(ta);
        return { wrap, ta };
    }

    const posSection = posW ? makeSection("Positive prompt", posW.value || "", false, false) : null;
    const negSection = negW ? makeSection("Negative prompt", negW.value || "", false, false) : null;
    const infoSection = (infoW && infoW.value) ? makeSection("Info panel (read-only)", infoW.value || "", true, true) : null;

    if (posSection) body.appendChild(posSection.wrap);
    if (negSection) body.appendChild(negSection.wrap);
    if (infoSection) body.appendChild(infoSection.wrap);

    const ftr = document.createElement("div");
    ftr.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
    const hint = document.createElement("div");
    hint.textContent = "Esc to cancel  \u00b7  Ctrl+Enter to save";
    hint.style.cssText = "font-size:11px;color:#7970a9;";
    const btnGroup = document.createElement("div");
    btnGroup.style.cssText = "display:flex;gap:8px;";
    const cancelBtn = document.createElement("button");
    cancelBtn.textContent = "Cancel";
    cancelBtn.style.cssText = "padding:8px 16px;border-radius:6px;border:1px solid #3b3750;background:transparent;color:#f8f8f2;cursor:pointer;";
    const saveBtn = document.createElement("button");
    saveBtn.textContent = "Save & Close";
    saveBtn.style.cssText = "padding:8px 16px;border-radius:6px;border:none;background:#9580ff;color:#17161e;cursor:pointer;font-weight:bold;";
    btnGroup.appendChild(cancelBtn);
    btnGroup.appendChild(saveBtn);
    ftr.appendChild(hint);
    ftr.appendChild(btnGroup);

    panel.appendChild(hdr);
    panel.appendChild(body);
    panel.appendChild(ftr);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    function setWidgetValue(w, val) {
        if (!w) return;
        w.value = val;
        if (w.inputEl) w.inputEl.value = val;
        try { w.callback?.(val); } catch (e) { /* ignore */ }
    }

    function close() {
        try { document.body.removeChild(overlay); } catch (e) { /* ignore */ }
        document.removeEventListener("keydown", onKey);
    }
    function save() {
        if (posW && posSection) setWidgetValue(posW, posSection.ta.value);
        if (negW && negSection) setWidgetValue(negW, negSection.ta.value);
        node.setDirtyCanvas?.(true, true);
        close();
    }
    function onKey(ev) {
        if (ev.key === "Escape") { close(); }
        else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); save(); }
    }

    closeBtn.onclick = close;
    cancelBtn.onclick = close;
    saveBtn.onclick = save;
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    document.addEventListener("keydown", onKey);

    if (posSection) posSection.ta.focus();
}

/* ═══ Extension ═══ */
app.registerExtension({
    name: "Maxomarai.TheLastModelSwitcher",

    /* AI provider config, surfaced in Settings under
     * Maxomarai → The Last Model Switcher. IDs are kept as `tlms.*` so
     * values already written by the legacy "AI Settings" prompt flow
     * carry over transparently. */
    settings: [
        {
            id: "tlms.ai_provider",
            name: "AI Provider",
            tooltip: "Which AI backend powers Identify/Enhance. anthropic/openai (cloud, needs API key); ollama/custom (OpenAI-compatible endpoint).",
            type: "combo",
            options: ["anthropic", "openai", "ollama", "custom"],
            defaultValue: "anthropic",
            category: ["Maxomarai", "The Last Model Switcher", "AI Provider"],
        },
        {
            id: "tlms.ai_model",
            name: "AI Model",
            tooltip: "Model name for the selected provider. Examples: claude-haiku-4-5-20251001, gpt-4o-mini, qwen3:14b, llama3.2. Reasoning models (qwen3, deepseek-r1, qwq) work but may produce shorter or weaker JSON than dedicated chat models.",
            type: "text",
            defaultValue: "",
            category: ["Maxomarai", "The Last Model Switcher", "AI Model"],
        },
        {
            id: "tlms.ai_api_key",
            name: "API Key",
            tooltip: "Stored in plain text in comfy.settings.json — don't share screenshots of this panel. Not needed for ollama/custom.",
            type: "text",
            defaultValue: "",
            category: ["Maxomarai", "The Last Model Switcher", "API Key"],
        },
        {
            id: "tlms.ai_base_url",
            name: "Base URL",
            tooltip: "For ollama/custom only. Default for Ollama: http://localhost:11434/v1/chat/completions",
            type: "text",
            defaultValue: "",
            category: ["Maxomarai", "The Last Model Switcher", "Base URL"],
        },
    ],

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "TheLastModelSwitcher") return;

        const ox = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (msg) {
            ox?.apply(this, arguments);
            if (msg?.text?.[0]) {
                showText(this, msg.text[0]);
            }
            const vals = msg?.output_values?.[0];
            if (vals && this.outputs) {
                if (vals.seed) this._lastSeed = parseInt(vals.seed, 10);

                /* Update value labels on outputs */
                for (let i = 0; i < this.outputs.length; i++) {
                    const out = this.outputs[i];
                    const baseName = OUTPUT_LABELS[i];
                    if (baseName && vals[baseName] !== undefined) {
                        out.label = `${baseName}: ${vals[baseName]}`;
                    }
                }

                /* Update labels and widget visibility based on model type */
                const infoForLabels = {
                    is_flux: vals.is_flux,
                    guidance: parseFloat(vals.guidance_value) || 0,
                    negative_prompt_supported: vals.negative_prompt_supported !== false,
                };
                if (this._updateForModelType) this._updateForModelType(infoForLabels);

                /* Trigger Vue reactivity for output label mutations.
                 * Must use in-place splice (not array reassignment). */
                const snapshot = [...this.outputs];
                this.outputs.splice(0, this.outputs.length, ...snapshot);
                this.graph?.trigger?.("node:slot-label:changed", {
                    nodeId: this.id,
                    slotType: 1,
                });
                pushValuesToConnectedNodes(this, vals);
            }
        };
    },

    nodeCreated(node) {
        if (node.comfyClass !== "TheLastModelSwitcher" && node.type !== "TheLastModelSwitcher") return;

        installTlmsCss();
        installTlmsEventGuard();
        attachVueNodeStyling(node);

        /* Wider default - fits prompt fields and info panel comfortably.
         * Stored so we never shrink below this on updates. */
        const MIN_WIDTH = 500;
        node._tlmsMinWidth = MIN_WIDTH;
        node.size[0] = Math.max(node.size[0] || 0, MIN_WIDTH);

        /* ─── Welcome text ─── */
        requestAnimationFrame(() => {
            const welcome = [
                "▸ The Last Model Switcher",
                "  by Maxomarai",
                "",
                "──────────────────────────────────────────────",
                "  Quick start",
                "──────────────────────────────────────────────",
                "",
                "  1. Select a model from the dropdown above.",
                "  2. Write your prompt(s).",
                "  3. Connect the outputs:",
                "",
                "     model     →  KSampler",
                "     vae       →  VAE Decode",
                "     positive  →  KSampler (positive)",
                "     negative  →  KSampler (negative)",
                "     width     →  EmptyLatentImage",
                "     height    →  EmptyLatentImage",
                "     steps     →  KSampler",
                "     cfg       →  KSampler",
                "     seed      →  KSampler",
                "",
                "  Everything else is automatic.",
                "  FluxGuidance is baked into the positive",
                "  conditioning for Flux models.",
                "",
                "──────────────────────────────────────────────",
                "  Tools on this node",
                "──────────────────────────────────────────────",
                "",
                "  AI Identify Model   Auto-detect optimal settings",
                "  AI Enhance Prompt   Improve your prompt with AI",
                "  Scan for Models     Add newly-downloaded models",
                "  New Random Seed     Fresh random seed",
                "  Reuse Last Seed     Recall the previous seed",
                "  AI Settings         Configure provider",
                "  Test AI Connection  Verify your AI setup",
                "  Edit Presets File   Show presets.json path",
                "  Reload Presets      Reload after manual edits",
            ].join("\n");
            if (!getName(node)) {
                showText(node, welcome);
            }
        });

        /* ─── Polling: detect widget value changes ─── */
        let lastState = {
            model: "", resolution: "", megapixels: "", clip: "",
            width: "", height: "", steps: "", cfg: "", guidance: "", seed: "",
        };
        let updateTimer = null;

        function getWidgetVal(name) {
            const w = node.widgets?.find(w => w.name === name);
            return w ? String(w.value) : "";
        }

        function getCurrentState() {
            return {
                model: getName(node),
                resolution: getResolution(node),
                megapixels: getMegapixels(node),
                clip: (findWidget(node, "clip_variant") || {}).value || "",
                width: getWidgetVal("width"),
                height: getWidgetVal("height"),
                steps: getWidgetVal("steps"),
                cfg: getWidgetVal("cfg"),
                guidance: getWidgetVal("guidance"),
                seed: getWidgetVal("seed"),
            };
        }

        function presetChanged(a, b) {
            return a.model !== b.model || a.resolution !== b.resolution
                || a.megapixels !== b.megapixels || a.clip !== b.clip;
        }

        function valuesChanged(a, b) {
            return a.width !== b.width || a.height !== b.height
                || a.steps !== b.steps || a.cfg !== b.cfg || a.guidance !== b.guidance
                || a.seed !== b.seed;
        }

        function stateChanged(a, b) {
            return presetChanged(a, b) || valuesChanged(a, b);
        }

        function pushCurrentValues() {
            const getVal = (name) => {
                const w = node.widgets?.find(w => w.name === name);
                return w ? w.value : undefined;
            };
            const vals = {
                width: String(getVal("width") || ""),
                height: String(getVal("height") || ""),
                steps: String(getVal("steps") || ""),
                cfg: String(getVal("cfg") || ""),
                seed: String(getVal("seed") || ""),
            };
            pushValuesToConnectedNodes(node, vals);
        }

        /* Update node appearance based on selected model type:
         *  - Output labels: "positive (+guidance X)" for Flux
         *  - Hide guidance widget for non-Flux models
         *  - Hide negative prompt for Flux models (it's ignored)
         * Stored on node so onExecuted can also call it. */
        node._updateForModelType = updateForModelType;
        function updateForModelType(info) {
            if (!info) return;
            const isFlux = info.is_flux;
            const guidanceVal = info.guidance || 0;
            const negSupported = info.negative_prompt_supported !== false && !isFlux;

            /*
             * Update output labels via per-item splice.
             *
             * ComfyUI V2 wraps outputs in Vue's shallowReactive(). Merely
             * mutating `.label` on an existing object is NOT tracked - Vue
             * only re-renders when the array is structurally changed OR when
             * an index is reassigned. We replace each changed item in place,
             * preserving its prototype and properties via Object.assign.
             */
            if (node.outputs) {
                for (let i = 0; i < node.outputs.length; i++) {
                    const out = node.outputs[i];
                    const baseName = OUTPUT_LABELS[i];
                    let newLabel = null;
                    if (baseName === "positive") {
                        newLabel = isFlux && guidanceVal > 0
                            ? `positive (+guidance ${guidanceVal})`
                            : "positive";
                    } else if (baseName === "negative") {
                        newLabel = negSupported ? "negative" : "negative (unused)";
                    }
                    if (newLabel !== null && newLabel !== out.label) {
                        /* Clone object (preserves prototype) and update label */
                        const proto = Object.getPrototypeOf(out);
                        const replacement = Object.assign(Object.create(proto), out, { label: newLabel });
                        node.outputs.splice(i, 1, replacement);
                    }
                }
            }

            /* Hide/show widgets based on relevance */
            const guidanceW = node.widgets?.find(w => w.name === "guidance");
            const negPromptW = node.widgets?.find(w => w.name === "negative_prompt");
            toggleWidget(guidanceW, isFlux, node);
            toggleWidget(negPromptW, negSupported, node);

            node.graph?.trigger?.("node:slot-label:changed", {
                nodeId: node.id,
                slotType: 1,
            });

            /*
             * Update height only - NEVER shrink width below the user's
             * current size or our minimum. Previously setSize(computeSize())
             * reset width on every model change.
             */
            if (node.computeSize) {
                const sz = node.computeSize();
                const currentW = node.size[0] || 0;
                const minW = node._tlmsMinWidth || 500;
                node.size[0] = Math.max(currentW, minW);
                node.size[1] = sz[1];
            }
            node.setDirtyCanvas?.(true, true);
        }

        async function handleChange(cur, prev) {
            if (!cur.model) return;

            const presetDidChange = presetChanged(cur, prev);
            const valuesDidChange = valuesChanged(cur, prev);

            if (presetDidChange) {
                clearTimeout(updateTimer);
                updateTimer = setTimeout(async () => {
                    try {
                        const i = await fetchInfo(cur.model);
                        const modelChanged = cur.model !== prev.model;

                        if (modelChanged) {
                            populateAll(node, i, cur.resolution, cur.megapixels);
                        } else {
                            updateResolution(node, i, cur.resolution, cur.megapixels);
                        }

                        updateForModelType(i);
                        showText(node, formatInfo(i, checkConnections(node, i)));
                        pushCurrentValues();
                    } catch (e) { showText(node, "Error: " + e.message); }
                }, 100);
            } else if (valuesDidChange) {
                pushCurrentValues();
            }
        }

        /* Poll for widget value changes (500ms) */
        const pollInterval = setInterval(() => {
            if (!node.graph) { clearInterval(pollInterval); return; }
            const cur = getCurrentState();
            if (stateChanged(cur, lastState)) {
                const prev = { ...lastState };
                lastState = cur;
                handleChange(cur, prev);
            }
        }, 500);

        /* Poll for connection changes (2s) -> update warnings */
        let lastConnectionHash = "";
        const connectionPoll = setInterval(() => {
            if (!node.graph) { clearInterval(connectionPoll); return; }
            let hash = "";
            if (node.outputs) {
                for (const o of node.outputs) {
                    hash += (o.links ? o.links.length : 0) + ",";
                }
            }
            const posW = node.widgets?.find(w => w.name === "positive_prompt");
            const negW = node.widgets?.find(w => w.name === "negative_prompt");
            hash += "|" + (posW?.value || "").length + "|" + (negW?.value || "").length;

            if (hash !== lastConnectionHash) {
                lastConnectionHash = hash;
                const n = getName(node);
                if (n) {
                    fetchInfo(n).then(i => {
                        showText(node, formatInfo(i, checkConnections(node, i)));
                    }).catch(() => {});
                }
            }
        }, 2000);

        /* Clean up intervals when node is removed */
        const onRemoved = node.onRemoved;
        node.onRemoved = function () {
            clearInterval(pollInterval);
            clearInterval(connectionPoll);
            onRemoved?.apply(this, arguments);
        };

        /* Fallback: onWidgetChanged */
        const ow = node.onWidgetChanged;
        node.onWidgetChanged = function (name, value) {
            ow?.apply(this, arguments);
            const cur = getCurrentState();
            if (stateChanged(cur, lastState)) {
                const prev = { ...lastState };
                lastState = cur;
                handleChange(cur, prev);
            }
        };

        /* ═══════════════════════════════════════════════════
         * BUTTONS / WIDGETS  (in logical order)
         * ═══════════════════════════════════════════════════ */

        /* (a) Model tools — Preact toolbar: Identify + Scan by default,
         * swaps to Apply + Discard while an AI suggestion is pending.
         * Nothing is written to presets.json until the user clicks Apply. */
        node._pendingAiIdentify = null;

        function _fmtDiffLine(label, current, suggested) {
            const cur = current === undefined || current === null ? "—" : String(current);
            const sug = suggested === undefined || suggested === null ? "—" : String(suggested);
            const arrow = cur === sug ? "=" : "→";
            return `  ${label.padEnd(12)}${cur.padEnd(16)} ${arrow}  ${sug}`;
        }

        async function handleIdentify() {
            const n = getName(node);
            if (!n) { showText(node, "No model selected"); return; }

            showText(node, "AI is analyzing this model...");
            try {
                const r = await fetch("/the_last_model_switcher/ai_identify", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ preset_name: n }),
                });
                const d = await r.json();
                if (d.error) { showText(node, "AI Error: " + d.error); return; }

                const ai = d.ai_result || {};
                const cur = d.current || {};
                const provider = d.provider || "";
                const isLocal = provider === "ollama" || provider === "custom";

                const lines = [];
                lines.push("AI IDENTIFICATION — PREVIEW");
                lines.push("=".repeat(48));
                lines.push("");
                if (ai.model_name) lines.push(`  Model:      ${ai.model_name}`);
                if (ai.description) lines.push(`  ${ai.description}`);
                if (ai.confidence) lines.push(`  Confidence: ${ai.confidence}`);
                lines.push("");
                lines.push("  PROPOSED CHANGES (current → suggested):");
                lines.push(_fmtDiffLine("Sampler",   cur.sampler_name, ai.sampler_name));
                lines.push(_fmtDiffLine("Scheduler", cur.scheduler,    ai.scheduler));
                lines.push(_fmtDiffLine("Steps",     cur.steps,        ai.steps));
                lines.push(_fmtDiffLine("CFG",       cur.cfg,          ai.cfg));
                lines.push(_fmtDiffLine("Guidance",  cur.guidance,     ai.guidance));
                lines.push(_fmtDiffLine("Neg prompt",
                    cur.negative_prompt_supported === undefined ? "?" : (cur.negative_prompt_supported ? "yes" : "no"),
                    ai.negative_prompt_supported === undefined ? "?" : (ai.negative_prompt_supported ? "yes" : "no"),
                ));
                if (ai.info_text) {
                    lines.push("");
                    lines.push(`  ${ai.info_text}`);
                }
                lines.push("");
                if (isLocal || (ai.confidence && /low|medium/i.test(ai.confidence))) {
                    lines.push("⚠ WARNING");
                    if (isLocal) {
                        lines.push("  Local/custom models can hallucinate settings.");
                    }
                    if (ai.confidence && /low|medium/i.test(ai.confidence)) {
                        lines.push(`  AI confidence: ${ai.confidence}.`);
                    }
                    lines.push("  Double-check before applying. Nothing is saved yet.");
                    lines.push("");
                }
                lines.push("Click Apply to save to presets.json,");
                lines.push("or Discard to reject and keep current values.");
                showText(node, lines.join("\n"));

                node._pendingAiIdentify = { preset_name: n, ai_result: ai };
                modelToolbar.refresh();
            } catch (e) { showText(node, "AI Error: " + e.message); }
        }

        async function handleIdentifyApply() {
            const pending = node._pendingAiIdentify;
            if (!pending) return;
            showText(node, "Applying AI suggestions to presets.json...");
            try {
                const r = await fetch("/the_last_model_switcher/ai_identify_apply", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(pending),
                });
                const d = await r.json();
                if (d.error) { showText(node, "Apply error: " + d.error); return; }

                const ai = pending.ai_result;
                if (ai.steps) setWidget(node, "steps", ai.steps);
                if (ai.cfg !== undefined && ai.cfg !== null) setWidget(node, "cfg", ai.cfg);
                if (ai.guidance !== undefined && ai.guidance !== null) setWidget(node, "guidance", ai.guidance);
                pushCurrentValues();

                showText(node,
                    "AI settings applied to presets.json.\n" +
                    "Live widget values updated.\n" +
                    "Restart ComfyUI for dropdown/label changes.");
                node._pendingAiIdentify = null;
                modelToolbar.refresh();
            } catch (e) { showText(node, "Apply error: " + e.message); }
        }

        function handleIdentifyDiscard() {
            node._pendingAiIdentify = null;
            modelToolbar.refresh();
            showText(node, "AI suggestions discarded. Presets unchanged.");
        }

        /* (b) enhance_style combo */
        const enhanceStyles = ["enhance", "detailed", "concise", "creative", "fix"];
        node.addWidget("combo", "enhance_style", enhanceStyles[0], () => {}, {
            values: enhanceStyles, serialize: false,
        });

        /* Custom instruction field (optional, overrides style if filled).
         * Guarded against duplicate creation when nodeCreated fires on
         * workflow load. */
        if (!node.widgets?.find(w => w.name === "enhance_instruction")) {
            try {
                const customWidget = ComfyWidgets["STRING"](
                    node, "enhance_instruction",
                    ["STRING", { multiline: true, placeholder: "Custom instruction (optional, overrides style)" }],
                    app
                );
                const w = customWidget.widget;
                w.serialize = false;
                if (!w.value) w.value = "";

                /* In ComfyUI V2, inputEl may not exist or be attached yet.
                 * Apply DOM styling if available, otherwise skip silently. */
                if (w.inputEl) {
                    try {
                        w.inputEl.placeholder = "Custom instruction (optional, overrides style)";
                        w.inputEl.style.fontSize = "10px";
                        w.inputEl.style.opacity = "0.8";
                    } catch (e) { /* ignore styling errors */ }
                }
            } catch (e) {
                console.warn("[TLMS] Could not create enhance_instruction widget:", e);
            }
        }

        /* (c/d/d2) Prompt tools — Preact toolbar: Enhance · Apply · Editor.
         * Apply is disabled unless there's a pending enhanced prompt; the
         * toolbar refreshes whenever that state flips. Handler bodies kept
         * verbatim from the previous button versions. */
        node._pendingEnhanced = null;

        async function handleEnhance() {
            const n = getName(node);
            if (!n) { showText(node, "No model selected"); return; }

            const posW = node.widgets?.find(w => w.name === "positive_prompt");
            if (!posW || !String(posW.value ?? "").trim()) {
                showText(node, "Write a prompt first, then click Enhance.");
                return;
            }

            const styleW = node.widgets?.find(w => w.name === "enhance_style");
            const instrW = node.widgets?.find(w => w.name === "enhance_instruction");
            let style = styleW?.value || "enhance";
            let customInstruction = String(instrW?.value ?? "").trim();

            if (customInstruction) {
                style = "custom";
            }

            let clipType = "";
            try {
                const info = await fetchInfo(n);
                clipType = info?.clip_type || "";
            } catch (e) {}

            showText(node, "AI is enhancing your prompt...");
            try {
                const r = await fetch("/the_last_model_switcher/enhance_prompt", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        prompt: posW.value,
                        model_name: n,
                        clip_type: clipType,
                        style: style,
                        custom_instruction: customInstruction,
                    }),
                });
                const d = await r.json();
                if (d.error) { showText(node, "Error: " + d.error); return; }

                const lines = [];
                lines.push("AI ENHANCED PROMPT");
                lines.push("=".repeat(48));
                lines.push("");
                lines.push("ORIGINAL:");
                lines.push(posW.value);
                lines.push("");
                lines.push("ENHANCED:");
                lines.push(d.enhanced);
                lines.push("");
                lines.push("Click 'Apply' to use it, or edit manually in the prompt field.");
                showText(node, lines.join("\n"));

                node._pendingEnhanced = d.enhanced;
                promptToolbar.refresh(); /* Apply becomes enabled */
            } catch (e) { showText(node, "Error: " + e.message); }
        }

        function handleApply() {
            if (!node._pendingEnhanced) {
                showText(node, "No enhanced prompt pending. Click 'Enhance' first.");
                return;
            }
            const posW = node.widgets?.find(w => w.name === "positive_prompt");
            if (posW) {
                posW.value = node._pendingEnhanced;
                if (posW.inputEl) posW.inputEl.value = node._pendingEnhanced;
                posW.callback?.(node._pendingEnhanced);
            }
            node._pendingEnhanced = null;
            promptToolbar.refresh(); /* Apply becomes disabled again */
            showText(node, "Enhanced prompt applied! You can edit it further if needed.");
        }

        /* Collapsible enhance options (enhance_style + enhance_instruction):
         * the fields are rarely edited but occupy two rows, so we hide them
         * by default and expose them via a chevron button in the toolbar.
         * Visibility preference is saved per-browser in localStorage. */
        const ENHANCE_EXPANDED_KEY = "tlms.enhanceOptionsExpanded";
        let enhanceExpanded = (() => {
            try { return localStorage.getItem(ENHANCE_EXPANDED_KEY) === "1"; }
            catch (e) { return false; }
        })();

        function applyEnhanceVisibility() {
            const styleW = node.widgets?.find(w => w.name === "enhance_style");
            const instrW = node.widgets?.find(w => w.name === "enhance_instruction");
            toggleWidget(styleW, enhanceExpanded, node);
            toggleWidget(instrW, enhanceExpanded, node);
        }

        function toggleEnhanceOptions() {
            enhanceExpanded = !enhanceExpanded;
            try { localStorage.setItem(ENHANCE_EXPANDED_KEY, enhanceExpanded ? "1" : "0"); }
            catch (e) { /* ignore */ }
            applyEnhanceVisibility();
            promptToolbar.refresh();
        }

        const promptToolbar = mountToolbar(node, "_tlms_prompt_toolbar", () => {
            const styleW = node.widgets?.find(w => w.name === "enhance_style");
            const currentStyle = styleW?.value || "enhance";

            const items = [
                {
                    icon: Sparkles, label: "Enhance",
                    title: `Rewrite the positive prompt with AI (style: ${currentStyle})`,
                    onClick: handleEnhance,
                },
            ];
            if (node._pendingEnhanced) {
                items.push({
                    icon: Check, label: "Apply",
                    title: "Replace the positive prompt with the enhanced version",
                    onClick: handleApply,
                });
            }
            items.push({
                icon: enhanceExpanded ? ChevronUp : ChevronDown,
                label: "",
                title: enhanceExpanded
                    ? "Hide enhance options (style, custom instruction)"
                    : `Show enhance options (current style: ${currentStyle})`,
                onClick: toggleEnhanceOptions,
            });
            items.push({
                icon: Maximize2, label: "Editor",
                title: "Open the pop-out prompt editor (large textareas)",
                onClick: () => openPromptEditor(node),
            });
            return items;
        }, "tlms-prompt-toolbar");

        /* Initial collapse: apply saved state on next frame.
         * Calling toggleWidget synchronously here crashes LiteGraph
         * ("Cannot destructure 'canvas' of 'LGraphCanvas.active_canvas'")
         * because active_canvas isn't bound yet during nodeCreated. */
        requestAnimationFrame(() => applyEnhanceVisibility());

        /* ═══ LoRA section ═══════════════════════════════════════════════
         * Renders just below the prompt fields but above width/height. The
         * list of current slots is persisted via the hidden `loras_json`
         * widget (managed by the schema). Available LoRA filenames come
         * from /list_loras (cached). */
        let lorasExpanded;
        try { lorasExpanded = localStorage.getItem(LORA_EXPANDED_KEY) === "1"; }
        catch (e) { lorasExpanded = false; }

        const lorasWidget = node.widgets?.find(w => w.name === "loras_json");
        /* Always hide the backing string widget — it's not meant to be edited raw. */
        if (lorasWidget) toggleWidget(lorasWidget, false, node);

        const loraContainer = document.createElement("div");
        loraContainer.className = "tlms-toolbar-slot tlms-lora-slot";
        loraContainer.style.cssText = "width:100%;box-sizing:border-box;padding:2px 0;";

        /* Swallow pointer/mouse events so LiteGraph doesn't open its value
         * prompt when users click inside the LoRA rows. Click-family events
         * must pass through so Preact's onChange/onInput handlers fire. */
        for (const ev of ["pointerdown","pointermove","pointerup","mousedown","mousemove","mouseup"]) {
            loraContainer.addEventListener(ev, e => e.stopPropagation(), { capture: true });
        }

        node.addDOMWidget("_tlms_lora_section", "preact", loraContainer, {
            serialize: false,
            hideOnZoom: false,
        });

        /* One-time fetch + render with retries until LoRA list arrives. */
        let currentSlots = _parseLoras(lorasWidget?.value || "[]");

        async function renderLoraSection() {
            const loraList = await getLoraList();
            _render(
                _html`<${LoraSection}
                    initial=${currentSlots}
                    expanded=${lorasExpanded}
                    loraList=${loraList}
                    onChange=${(next) => {
                        currentSlots = next;
                        if (lorasWidget) {
                            lorasWidget.value = JSON.stringify(next);
                            lorasWidget.callback?.(lorasWidget.value);
                        }
                    }}
                    onToggle=${() => {
                        lorasExpanded = !lorasExpanded;
                        try { localStorage.setItem(LORA_EXPANDED_KEY, lorasExpanded ? "1" : "0"); }
                        catch (e) { /* ignore */ }
                        renderLoraSection();
                    }}
                />`,
                loraContainer,
            );
        }
        renderLoraSection();

        /* (e) Seed tools — Preact toolbar */
        node._lastSeed = null;

        mountToolbar(node, "_tlms_seed_toolbar", [
            {
                icon: Shuffle,
                label: "Random",
                title: "Generate a fresh random seed",
                onClick: () => {
                    const newSeed = Math.floor(Math.random() * 0xFFFFFFFFFFFF);
                    setWidget(node, "seed", newSeed);
                    pushCurrentValues();
                },
            },
            {
                icon: RotateCcw,
                label: "Reuse last",
                title: "Reuse the last seed that produced an image",
                onClick: () => {
                    if (node._lastSeed === null) {
                        showText(node, "No previous seed to reuse. Run the workflow first.");
                        return;
                    }
                    setWidget(node, "seed", node._lastSeed);
                    pushCurrentValues();
                },
            },
        ], "tlms-seed-toolbar");

        /* Copy/Paste seed is handled via ComfyUI's native right-click menu
         * on the seed widget. Show Model Info is redundant - info updates
         * live in the info panel when model changes. Removed for clarity. */

        async function handleScan() {
            showText(node, "Scanning model directories...");
            try {
                const r = await fetch("/the_last_model_switcher/scan");
                const d = await r.json();
                const lines = [];
                lines.push(`Scan complete! ${d.total_presets} models total.`);
                if (d.added.length) {
                    lines.push("");
                    lines.push(`NEW MODELS FOUND (${d.added.length}):`);
                    d.added.forEach(m => lines.push(`  + ${m.name} [${m.type}]`));
                    lines.push("");
                    lines.push("Restart ComfyUI to see them in the dropdown.");
                } else {
                    lines.push("No new models found.");
                }
                if (d.skipped.length) {
                    lines.push("");
                    lines.push(`Could not identify (${d.skipped.length}):`);
                    d.skipped.forEach(f => lines.push(`  ? ${f}`));
                }
                showText(node, lines.join("\n"));
            } catch (e) { showText(node, "Error scanning: " + e.message); }
        }

        const modelToolbar = mountToolbar(node, "_tlms_model_toolbar", () => {
            if (node._pendingAiIdentify) {
                /* Review mode: only Apply/Discard — hides Identify/Scan to
                 * make it clear that decisions need to be made first. */
                return [
                    { icon: Check,   label: "Apply",   title: "Save AI suggestions to presets.json", onClick: handleIdentifyApply },
                    { icon: LucideX, label: "Discard", title: "Reject AI suggestions, keep current values", onClick: handleIdentifyDiscard },
                ];
            }
            return [
                { icon: ScanSearch, label: "Identify", title: "AI-analyze this model (preview — nothing saved until you Apply)", onClick: handleIdentify },
                { icon: Radar,      label: "Scan",     title: "Scan model directories for newly-added files",                 onClick: handleScan },
            ];
        }, "tlms-model-toolbar");

        /* (h) Admin tools — Preact toolbar: Settings · Test · Presets · Reload.
         * "Settings" is now a deep-link into ComfyUI's Settings dialog
         * under Maxomarai → The Last Model Switcher. The old prompt-step
         * flow was deleted because the same values are now first-class
         * settings entries (registered via app.registerExtension.settings). */
        function handleAiSettings() {
            let opened = false;

            /* Best-effort: try a few known API shapes. The Vue frontend
             * doesn't expose a stable programmatic "open settings" call,
             * so we fall through to guiding the user manually. */
            try {
                const em = app.extensionManager;
                if (em?.setting?.show) { em.setting.show(); opened = true; }
                else if (em?.dialog?.showSettings) { em.dialog.showSettings(); opened = true; }
            } catch (e) { /* ignore */ }

            /* DOM fallback: click the settings gear in the sidebar, if present. */
            if (!opened) {
                const btn = document.querySelector(
                    '[aria-label*="Settings" i], [data-tooltip*="Settings" i], button[title*="Settings" i]'
                );
                if (btn instanceof HTMLElement) { btn.click(); opened = true; }
            }

            const lines = [];
            lines.push("AI SETTINGS");
            lines.push("=".repeat(48));
            lines.push("");
            if (opened) {
                lines.push("Settings dialog opened.");
            } else {
                lines.push("Open Settings (gear icon, top-right) and go to:");
            }
            lines.push("");
            lines.push("  Maxomarai");
            lines.push("    └─ The Last Model Switcher");
            lines.push("         ├─ AI Provider");
            lines.push("         ├─ AI Model");
            lines.push("         ├─ API Key");
            lines.push("         └─ Base URL");
            lines.push("");
            lines.push("Then click 'Test' on this node to verify the connection.");
            showText(node, lines.join("\n"));
        }

        async function handleAiTest() {
            showText(node, "Testing AI connection...");
            try {
                const r = await fetch("/the_last_model_switcher/ai_test", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{}",
                });
                const d = await r.json();
                const lines = [];
                if (d.ok) {
                    lines.push("AI CONNECTION OK");
                    lines.push("=".repeat(48));
                    lines.push("");
                    lines.push(`  Provider: ${d.provider}`);
                    lines.push(`  Model:    ${d.model}`);
                    lines.push(`  Response: ${d.response}`);
                    lines.push("");
                    lines.push("AI features are ready to use.");
                } else {
                    lines.push("AI CONNECTION FAILED");
                    lines.push("=".repeat(48));
                    lines.push("");
                    lines.push(d.error || "Unknown error");
                    lines.push("");
                    lines.push("Click 'AI Settings' to check your configuration.");
                }
                showText(node, lines.join("\n"));
            } catch (e) {
                showText(node, "Test failed: " + e.message);
            }
        }

        async function handleEditPresets() {
            try {
                const r = await fetch("/the_last_model_switcher/presets_path");
                const d = await r.json();
                const path = d.path;
                const lines = [];
                lines.push("PRESETS FILE LOCATION:");
                lines.push("=".repeat(48));
                lines.push("");
                lines.push(path);
                lines.push("");
                lines.push("Open this file in a text editor to add/edit");
                lines.push("model presets manually. After editing, click");
                lines.push("'Reload Presets' to pick up changes.");
                lines.push("");
                lines.push("(Path copied to clipboard)");
                showText(node, lines.join("\n"));
                try { await navigator.clipboard.writeText(path); } catch (e) {}
            } catch (e) { showText(node, "Error: " + e.message); }
        }

        async function handleReloadPresets() {
            try {
                const r = await fetch("/the_last_model_switcher/reload");
                const d = await r.json();
                showText(node, `Presets reloaded: ${d.count} models\n\n${d.names.join("\n")}\n\n(Restart ComfyUI to update dropdown)`);
            } catch (e) { showText(node, "Error reloading: " + e.message); }
        }

        mountToolbar(node, "_tlms_admin_toolbar", [
            { icon: Settings, label: "Settings", title: "Configure AI provider, model, API key", onClick: handleAiSettings },
            { icon: Plug, label: "Test", title: "Test AI connection / credentials", onClick: handleAiTest },
            { icon: FileText, label: "Presets", title: "Show presets.json path (copied to clipboard)", onClick: handleEditPresets },
            { icon: RefreshCw, label: "Reload", title: "Reload presets.json after manual edits", onClick: handleReloadPresets },
        ], "tlms-admin-toolbar");

        /* ═══════════════════════════════════════════════════
         * REORDER WIDGETS
         *
         * Schema widgets (from Python) appear first in order.
         * JS-added buttons need to be moved to logical positions.
         *
         * Desired layout:
         *   model (+ sub-inputs)
         *   [AI Identify Model]       \
         *   [Show Model Info]          > model tools
         *   [Scan for New Models]     /
         *   [enhance_style]           \
         *   [AI Enhance Prompt]        > prompt tools
         *   [Apply Enhanced Prompt]   /
         *   positive_prompt
         *   negative_prompt
         *   seed
         *   [New Random Seed]         \
         *   [Reuse Last Seed]          > seed tools
         *   [Copy Seed]               |
         *   [Paste Seed]             /
         *   width, height, steps, cfg, guidance
         *   weight_dtype (advanced)
         *   [AI Settings]             \
         *   [Edit Presets File]        > admin tools
         *   [Reload Presets]          /
         *   _tlms_info (info panel)
         * ═══════════════════════════════════════════════════ */
        /* Ensure info widget exists before reorder */
        getOrCreateTextWidget(node);

        /*
         * Declarative widget order. Each name is looked up in node.widgets.
         * Widgets found are placed in this order. Any widgets NOT in this
         * list are appended at the end (nothing is ever lost).
         */
        const DESIRED_ORDER = [
            /* Model selection + its dynamic sub-inputs (both bare and
             * "model." prefixed names, since DynamicCombo can use either). */
            "model",
            "clip_variant", "model.clip_variant",
            "resolution", "model.resolution",
            "megapixels", "model.megapixels",

            "_tlms_model_toolbar",

            /* Prompt tools */
            "enhance_style",
            "enhance_instruction",
            "_tlms_prompt_toolbar",

            /* Prompts */
            "positive_prompt",
            "negative_prompt",
            "_tlms_lora_section",

            /* Generation settings */
            "width",
            "height",
            "steps",
            "cfg",
            "guidance",

            /* Seed + tools (near generation settings since they affect output).
             * Seed toolbar is a Preact DOM widget replacing the old two buttons. */
            "seed",
            "_tlms_seed_toolbar",

            /* Advanced */
            "weight_dtype",

            /* Admin tools */
            "_tlms_admin_toolbar",

            /* Info panel last (user preference) */
            "_tlms_info",
        ];

        requestAnimationFrame(() => {
            if (!node.widgets || !node.widgets.length) return;

            const widgetsByName = new Map();
            for (const w of node.widgets) {
                widgetsByName.set(w.name, w);
            }

            const reordered = [];
            const used = new Set();

            /* First pass: widgets in desired order */
            for (const name of DESIRED_ORDER) {
                const w = widgetsByName.get(name);
                if (w && !used.has(w)) {
                    reordered.push(w);
                    used.add(w);
                }
            }

            /* Second pass: any widget not in DESIRED_ORDER (preserves them) */
            for (const w of node.widgets) {
                if (!used.has(w)) {
                    reordered.push(w);
                }
            }

            /* IMPORTANT: ComfyUI V2 wraps node.widgets in Vue's shallowReactive.
             * Assigning node.widgets = [...] is a no-op or fails to trigger
             * reactivity. Must mutate the existing array in place.
             * See: rgthree's moveArrayItem pattern. */
            node.widgets.splice(0, node.widgets.length, ...reordered);

            /* Enable drag-to-resize on prompt textareas. Deferred because
             * inputEl may not yet exist right after widget creation. */
            enableVerticalResize(node);
            setTimeout(() => enableVerticalResize(node), 200);

            /* Narrow button visuals to match value-column width */
            narrowAllButtons(node);

            /* Update height only, never shrink width */
            if (node.computeSize) {
                const sz = node.computeSize();
                const minW = node._tlmsMinWidth || 500;
                node.size[0] = Math.max(node.size[0] || 0, minW);
                node.size[1] = sz[1];
            }
        });
    },
});
