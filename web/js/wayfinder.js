import { app } from "../../../scripts/app.js";

function getSetting(id, defaultValue) {
  try {
    const v = app.extensionManager?.setting?.get(id);
    return v == null ? defaultValue : v;
  } catch {
    return defaultValue;
  }
}

// Push slider-driven settings into CSS custom properties so the keyframe
// animation picks them up without JS touching every node's filter each frame.
function applyCssSettings() {
  const root = document.documentElement;
  if (!root) return;
  root.style.setProperty(
    "--spline-hl-intensity",
    String(getSetting("comfyui.SplineHighlight.GlowIntensity", 1))
  );
  root.style.setProperty(
    "--spline-hl-speed",
    String(getSetting("comfyui.SplineHighlight.PulseSpeed", 1))
  );
}

app.registerExtension({
  /* Internal name kept as SplineHighlight so existing settings IDs remain
   * stable — no data migration needed. User-facing label is "Wayfinder"
   * (see category: ["Maxomarai", "Wayfinder", ...]). */
  name: "comfyui.SplineHighlight",

  settings: [
    {
      id: "comfyui.SplineHighlight.TypeColoredDragLink",
      name: "Type-colored drag link",
      tooltip:
        "When dragging a link from a socket, color the in-progress line with the socket's type color instead of ComfyUI's default green. Turn off to restore the default behavior.",
      type: "boolean",
      defaultValue: true,
      category: ["Maxomarai", "Wayfinder", "Type-colored drag link"],
    },
    {
      id: "comfyui.SplineHighlight.DragHighlight",
      name: "Highlight linked nodes while dragging",
      tooltip:
        "While a link is being dragged: dim unconnected nodes, glow the source/target nodes in their own color, and pulse the primary link. Turn off for a plain drag experience.",
      type: "boolean",
      defaultValue: true,
      category: ["Maxomarai", "Wayfinder", "Drag highlight"],
    },
    {
      id: "comfyui.SplineHighlight.IdleColorGlow",
      name: "Breathing glow on colored nodes",
      tooltip:
        "Nodes with a picked palette color get a subtle breathing glow even when you're not dragging. Turn off if you find the idle animation distracting.",
      type: "boolean",
      defaultValue: true,
      category: ["Maxomarai", "Wayfinder", "Idle color glow"],
    },
    {
      id: "comfyui.SplineHighlight.GlowIntensity",
      name: "Node glow intensity",
      tooltip:
        "Scales the brightness and size of the node glow. 1.0 = default, lower = subtler, higher = stronger.",
      type: "slider",
      defaultValue: 1.0,
      attrs: { min: 0.3, max: 2.0, step: 0.05 },
      category: ["Maxomarai", "Wayfinder", "Node glow intensity"],
      onChange: () => applyCssSettings(),
    },
    {
      id: "comfyui.SplineHighlight.PulseSpeed",
      name: "Pulse speed",
      tooltip:
        "Multiplier for the breathing pulse speed. 1.0 = default (one full cycle per ~2.5s). Higher = faster.",
      type: "slider",
      defaultValue: 1.0,
      attrs: { min: 0.3, max: 3.0, step: 0.1 },
      category: ["Maxomarai", "Wayfinder", "Pulse speed"],
      onChange: () => applyCssSettings(),
    },
    {
      id: "comfyui.SplineHighlight.OverrideGlowColor",
      name: "Override glow color",
      tooltip:
        "When on, the node glow uses the color picked below instead of each node's own color.",
      type: "boolean",
      defaultValue: false,
      category: ["Maxomarai", "Wayfinder", "Override glow color"],
    },
    {
      id: "comfyui.SplineHighlight.GlowColor",
      name: "Glow color",
      tooltip: "Color used when 'Override glow color' is on.",
      type: "color",
      defaultValue: "#64b4ff",
      category: ["Maxomarai", "Wayfinder", "Glow color"],
    },
    {
      id: "comfyui.SplineHighlight.OverrideUntypedLinkColor",
      name: "Override untyped link color",
      tooltip:
        "When on, links and drag lines with untyped sockets (STRING, INT, etc.) — including the glow on the primary spline during drag — use the color picked below instead of the theme's default link color.",
      type: "boolean",
      defaultValue: false,
      category: ["Maxomarai", "Wayfinder", "Override untyped link color"],
    },
    {
      id: "comfyui.SplineHighlight.UntypedLinkColor",
      name: "Untyped link color",
      tooltip: "Color used when 'Override untyped link color' is on.",
      type: "color",
      defaultValue: "#99AA99",
      category: ["Maxomarai", "Wayfinder", "Untyped link color"],
    },
  ],

  async setup() {
    applyCssSettings();
    let isDragging = false;
    let pulsePhase = 0;
    let animFrameId = null;
    let activeLinkId = null;
    let activeNodeIds = new Set();
    // Secondary chain: links and nodes that continue beyond A→B
    let secondaryLinkIds = new Set();
    let secondaryNodeIds = new Set();
    let patched = false;

    // --- CSS ---
    const style = document.createElement("style");
    style.textContent = `
      .spline-hl-active [data-node-id] {
        opacity: 0.85 !important;
        transition: opacity 0.12s ease;
      }
      @keyframes spline-hl-breathe {
        0%, 100% {
          filter: drop-shadow(
            0 0 calc(12px * var(--spline-hl-intensity, 1))
            rgba(var(--spline-hl-rgb, 100 180 255) / calc(0.55 * var(--spline-hl-intensity, 1)))
          );
        }
        50% {
          filter: drop-shadow(
            0 0 calc(26px * var(--spline-hl-intensity, 1))
            rgba(var(--spline-hl-rgb, 100 180 255) / calc(0.95 * var(--spline-hl-intensity, 1)))
          );
        }
      }
      .spline-hl-active [data-node-id].spline-hl-on {
        opacity: 1 !important;
        animation: spline-hl-breathe calc(2.5s / var(--spline-hl-speed, 1)) ease-in-out infinite;
        transition: opacity 0.12s ease;
      }
      .spline-hl-active [data-node-id].spline-hl-secondary {
        opacity: 0.95 !important;
        transition: opacity 0.12s ease;
      }
    `;
    document.head.appendChild(style);

    let graphContainer = null;
    function getGraphContainer() {
      if (graphContainer) return graphContainer;
      graphContainer =
        document.getElementById("graph-canvas-container") ||
        document.querySelector(".graph-canvas-container");
      return graphContainer;
    }

    // --- Animation ---
    // One perpetual loop drives both the drag pulse and the idle breathing glow.
    // During drag: 60fps, dirty both canvas layers (nodes animate, links animate).
    // During idle: 30fps, dirty foreground only (no link animation needed).
    let lastLoopTick = 0;
    function startAnimation() {
      if (animFrameId) return;
      const tick = (ts) => {
        const interval = isDragging ? 16 : 33;
        if (ts - lastLoopTick >= interval) {
          const speed = getSetting("comfyui.SplineHighlight.PulseSpeed", 1);
          pulsePhase = ((performance.now() * speed) / 400) % (Math.PI * 2);
          if (app.graph) app.graph.setDirtyCanvas(true, isDragging);
          lastLoopTick = ts;
        }
        animFrameId = requestAnimationFrame(tick);
      };
      animFrameId = requestAnimationFrame(tick);
    }

    function stopAnimation() {
      // Reset drag state only; the main loop keeps running for idle breathing.
      pulsePhase = 0;
      isDragging = false;
      activeLinkId = null;
      activeNodeIds.clear();
      secondaryLinkIds.clear();
      secondaryNodeIds.clear();
      removeHighlights();
      if (app.graph) app.graph.setDirtyCanvas(true, true);
    }

    function applyHighlights() {
      const c = getGraphContainer();
      if (!c) return;
      c.classList.add("spline-hl-active");
      const graph = app.graph;
      activeNodeIds.forEach((id) => {
        const el = c.querySelector(`[data-node-id="${id}"]`);
        if (!el) return;
        el.classList.add("spline-hl-on");
        const node = graph ? getNode(graph, id) : null;
        const rgb = node ? resolveNodeGlowRgb(node) : null;
        if (rgb) el.style.setProperty("--spline-hl-rgb", `${rgb.r} ${rgb.g} ${rgb.b}`);
        else el.style.removeProperty("--spline-hl-rgb");
      });
      secondaryNodeIds.forEach((id) => {
        if (activeNodeIds.has(id)) return;
        const el = c.querySelector(`[data-node-id="${id}"]`);
        if (el) el.classList.add("spline-hl-secondary");
      });
    }

    function removeHighlights() {
      const c = getGraphContainer();
      if (c) c.classList.remove("spline-hl-active");
      document.querySelectorAll(".spline-hl-on, .spline-hl-secondary").forEach((el) => {
        el.classList.remove("spline-hl-on", "spline-hl-secondary");
        el.style.removeProperty("--spline-hl-rgb");
      });
    }

    // --- Trace the full chain beyond A→B ---
    function traceSecondaryChain(graph) {
      secondaryLinkIds.clear();
      secondaryNodeIds.clear();
      if (!graph || activeLinkId == null) return;

      const linkData = graph.links?.[activeLinkId];
      if (!linkData) return;

      // Trace forward from target node (all outputs)
      if (linkData.target_id >= 0) {
        traceForward(graph, linkData.target_id, new Set());
      }
      // Trace backward from origin node (all inputs)
      if (linkData.origin_id >= 0) {
        traceBackward(graph, linkData.origin_id, new Set());
      }
    }

    function isActiveLinkId(lid) {
      // Handle type mismatches (string vs number)
      return lid == activeLinkId;
    }

    function getNode(graph, nodeId) {
      // Prefer the public accessor; fall back to the private map for older builds.
      return graph.getNodeById?.(nodeId) ?? graph._nodes_by_id?.[nodeId] ?? null;
    }

    // Matches "Reroute", "rgthree.Reroute", "Reroute (rgthree)", and similar.
    function isRerouteNode(node) {
      if (!node) return false;
      return /reroute/i.test(String(node.type || ""));
    }

    function traceForward(graph, nodeId, visited) {
      if (nodeId == null || nodeId < 0 || visited.has(nodeId)) return;
      visited.add(nodeId);
      const node = getNode(graph, nodeId);
      if (!node) return;

      const outputs = node.outputs;
      if (!outputs) return;
      for (let i = 0; i < outputs.length; i++) {
        const out = outputs[i];
        if (!out?.links?.length) continue;
        for (let j = 0; j < out.links.length; j++) {
          const lid = out.links[j];
          if (lid == null || isActiveLinkId(lid)) continue;
          secondaryLinkIds.add(lid);
          const ld = graph.links?.[lid];
          if (ld && ld.target_id >= 0) {
            secondaryNodeIds.add(ld.target_id);
            traceForward(graph, ld.target_id, visited);
          }
        }
      }
    }

    function traceBackward(graph, nodeId, visited) {
      if (nodeId == null || nodeId < 0 || visited.has(nodeId)) return;
      visited.add(nodeId);
      const node = getNode(graph, nodeId);
      if (!node) return;

      const inputs = node.inputs;
      if (!inputs) return;
      for (let i = 0; i < inputs.length; i++) {
        const inp = inputs[i];
        const lid = inp?.link;
        if (lid == null || isActiveLinkId(lid)) continue;
        secondaryLinkIds.add(lid);
        const ld = graph.links?.[lid];
        if (ld && ld.origin_id >= 0) {
          secondaryNodeIds.add(ld.origin_id);
          traceBackward(graph, ld.origin_id, visited);
        }
      }
    }

    // --- Identify dragged link ---
    function identifyDraggedLink() {
      const c = app.canvas;
      const graph = app.graph;
      if (!c || !graph) return;

      activeLinkId = null;
      activeNodeIds.clear();

      // Reroute node drag: pick the input link as "primary" so the whole
      // chain through the reroute lights up (upstream via traceBackward,
      // downstream via traceForward on the reroute's target_id).
      const nd = c.node_dragged;
      if (isRerouteNode(nd)) {
        let lid = nd.inputs?.[0]?.link;
        if (lid == null) {
          const outLinks = nd.outputs?.[0]?.links;
          if (outLinks?.length) lid = outLinks[0];
        }
        if (lid != null) {
          const ld = graph.links?.[lid];
          if (ld) {
            activeLinkId = lid;
            if (ld.origin_id >= 0) activeNodeIds.add(ld.origin_id);
            if (ld.target_id >= 0) activeNodeIds.add(ld.target_id);
            activeNodeIds.add(nd.id);
            traceSecondaryChain(graph);
            return;
          }
        }
      }

      const lc = c.linkConnector;
      if (lc?.renderLinks?.length > 0) {
        const rl = lc.renderLinks[0];
        const link = rl.link || rl.existingLink;
        if (link) {
          activeLinkId = link.id;
          const ld = graph.links?.[activeLinkId];
          if (ld) {
            if (ld.origin_id >= 0) activeNodeIds.add(ld.origin_id);
            if (ld.target_id >= 0) activeNodeIds.add(ld.target_id);
            traceSecondaryChain(graph);
            return;
          }
        }
      }

      const cls = c.connecting_links;
      if (!cls?.length) return;
      const cl = cls[0];
      const node = cl.node;
      if (!node) return;

      const isOut = !!cl.output;
      const si = cl.slot;

      if (lc?.state?.draggingExistingLinks) {
        const arr = lc.inputLinks?.length ? lc.inputLinks : lc.outputLinks;
        if (arr?.length > 0 && arr[0].link) {
          activeLinkId = arr[0].link.id;
          const ld = graph.links?.[activeLinkId];
          if (ld) {
            if (ld.origin_id >= 0) activeNodeIds.add(ld.origin_id);
            if (ld.target_id >= 0) activeNodeIds.add(ld.target_id);
            traceSecondaryChain(graph);
            return;
          }
        }
      }

      activeNodeIds.add(node.id);
      if (isOut && node.outputs?.[si]?.links?.length === 1) {
        activeLinkId = node.outputs[si].links[0];
        const ld = graph.links?.[activeLinkId];
        if (ld?.target_id >= 0) activeNodeIds.add(ld.target_id);
      } else if (!isOut && node.inputs?.[si]?.link != null) {
        activeLinkId = node.inputs[si].link;
        const ld = graph.links?.[activeLinkId];
        if (ld?.origin_id >= 0) activeNodeIds.add(ld.origin_id);
      }
      traceSecondaryChain(graph);
    }

    function checkDragState() {
      const c = app.canvas;
      if (!c) return;
      const links = c.connecting_links;

      // Activate on link endpoint drag OR on reroute-node drag.
      const linkActive = links?.length > 0;
      const rerouteActive = isRerouteNode(c.node_dragged);
      const active = linkActive || rerouteActive;

      if (active && !isDragging) {
        syncDragColors();
        if (!getSetting("comfyui.SplineHighlight.DragHighlight", true)) return;
        isDragging = true;
        identifyDraggedLink();
        if (activeLinkId == null) {
          isDragging = false;
          return;
        }
        applyHighlights();
        startAnimation();
      } else if (!active && isDragging) {
        stopAnimation();
      }
    }

    // --- Patch canvas prototypes ---
    // ComfyUI has no public drag hook; prototype-patching drawNode/drawConnections
    // is the same approach rgthree-comfy uses. Docs flag this as deprecated, so
    // every lookup into canvas internals is feature-detected.
    function patchPrototypes() {
      if (patched) return false;
      const LGC = window.LGraphCanvas || app.canvas?.constructor;
      if (!LGC?.prototype?.drawNode || !LGC.prototype.drawConnections) return false;

      const origDrawNode = LGC.prototype.drawNode;
      LGC.prototype.drawNode = function (node, ctx) {
        // checkDragState runs in drawConnections (same frame, earlier in the pipeline),
        // so by the time drawNode is called state is already up-to-date.
        if (!isDragging || activeLinkId == null) {
          // Idle breathing glow for nodes with a picked palette color.
          if (getSetting("comfyui.SplineHighlight.IdleColorGlow", true)) {
            const idleRgb = resolveIdleGlowRgb(node);
            if (idleRgb) {
              const intensity = getSetting("comfyui.SplineHighlight.GlowIntensity", 1);
              const speed = getSetting("comfyui.SplineHighlight.PulseSpeed", 1);
              ctx.save();
              const ip = 0.5 + 0.5 * Math.sin((performance.now() * speed) / 1000);
              ctx.shadowColor = `rgba(${idleRgb.r},${idleRgb.g},${idleRgb.b},${(0.08 + 0.07 * ip) * intensity})`;
              ctx.shadowBlur = (5 + 4 * ip) * intensity;
              ctx.shadowOffsetX = 0;
              ctx.shadowOffsetY = 0;
              const r = origDrawNode.call(this, node, ctx);
              ctx.restore();
              return r;
            }
          }
          return origDrawNode.call(this, node, ctx);
        }

        if (!getSetting("comfyui.SplineHighlight.DragHighlight", true))
          return origDrawNode.call(this, node, ctx);

        const isActive = activeNodeIds.has(node.id);
        const isSecondary = secondaryNodeIds.has(node.id);

        if (!isActive && !isSecondary) {
          ctx.save();
          ctx.globalAlpha = (ctx.globalAlpha ?? 1) * 0.85;
          const r = origDrawNode.call(this, node, ctx);
          ctx.restore();
          return r;
        }

        if (isActive) {
          ctx.save();
          const p = 0.5 + 0.5 * Math.sin(pulsePhase);
          const g = resolveNodeGlowRgb(node);
          const intensity = getSetting("comfyui.SplineHighlight.GlowIntensity", 1);
          ctx.shadowColor = `rgba(${g.r},${g.g},${g.b},${(0.45 + 0.2 * p) * intensity})`;
          ctx.shadowBlur = (18 + 10 * p) * intensity;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
          const r = origDrawNode.call(this, node, ctx);
          ctx.restore();
          return r;
        }

        // Secondary node: full opacity, no glow
        return origDrawNode.call(this, node, ctx);
      };

      const origDrawConnections = LGC.prototype.drawConnections;
      LGC.prototype.drawConnections = function (ctx) {
        checkDragState();

        if (
          !isDragging ||
          activeLinkId == null ||
          !getSetting("comfyui.SplineHighlight.DragHighlight", true)
        )
          return origDrawConnections.call(this, ctx);

        const graph = this.graph;

        // Temporarily unset _dragging on the active link so it gets
        // rendered into renderedPaths (otherwise input-drags are invisible).
        // try/finally guarantees the link state is restored even if the
        // original draw throws — otherwise a throw would leak the mutation.
        const linkObj = graph?.links?.[activeLinkId];
        const hadDragging = linkObj && "_dragging" in linkObj;
        const wasDragging = linkObj?._dragging;
        if (linkObj) linkObj._dragging = undefined;

        ctx.save();
        try {
          ctx.globalAlpha = (ctx.globalAlpha ?? 1) * 0.05;
          origDrawConnections.call(this, ctx);
        } finally {
          ctx.restore();
          if (linkObj) {
            if (hadDragging) linkObj._dragging = wasDragging;
            else delete linkObj._dragging;
          }
        }

        if (!this.renderedPaths) return;

        const pulse = 0.5 + 0.5 * Math.sin(pulsePhase);

        // Collect paths for primary and secondary links
        const primaryPaths = [];
        const secondaryPaths = [];

        for (const item of this.renderedPaths) {
          if (!item.path) continue;
          const itemId = item.id;
          const itemLinkIds = item.linkIds;

          // Primary: the active link itself, or reroutes carrying it
          const isPrimary =
            itemId == activeLinkId ||
            (itemLinkIds && (itemLinkIds.has?.(activeLinkId) || itemLinkIds.has?.(+activeLinkId)));

          if (isPrimary) {
            primaryPaths.push(item.path);
            continue;
          }

          // Secondary: continuation links, or reroutes carrying them
          let isSecLink = secondaryLinkIds.has(itemId) || secondaryLinkIds.has(+itemId);
          if (!isSecLink && itemLinkIds) {
            for (const lid of itemLinkIds) {
              if (secondaryLinkIds.has(lid) || secondaryLinkIds.has(+lid)) {
                isSecLink = true;
                break;
              }
            }
          }
          if (isSecLink) {
            secondaryPaths.push(item.path);
          }
        }

        // --- Draw secondary links: subtle, no glow, thin dashes ---
        if (secondaryPaths.length > 0) {
          const linkData = graph?.links?.[activeLinkId];
          const secColor = resolveLinkColor(linkData, this);

          const flowSpeed = 40;
          const flowOffset = (performance.now() / 1000) * flowSpeed;

          for (const path of secondaryPaths) {
            // Subtle solid line
            ctx.save();
            ctx.strokeStyle = secColor;
            ctx.lineWidth = (this.connections_width || 3) + 0.5;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.globalAlpha = 0.35;
            ctx.stroke(path);
            ctx.restore();

            // Subtle flowing dashes
            ctx.save();
            ctx.strokeStyle = secColor;
            ctx.lineWidth = 1.5;
            ctx.lineCap = "round";
            ctx.globalAlpha = 0.25;
            ctx.setLineDash([4, 20]);
            ctx.lineDashOffset = -flowOffset;
            ctx.stroke(path);
            ctx.restore();
          }
        }

        // --- Draw primary link: full glow + flow ---
        if (primaryPaths.length > 0) {
          const linkData = graph?.links?.[activeLinkId];
          const linkColor = resolveLinkColor(linkData, this);

          const flowSpeed = 80;
          const flowOffset = (performance.now() / 1000) * flowSpeed;

          for (const path of primaryPaths) {
            // Glow base
            ctx.save();
            ctx.strokeStyle = linkColor;
            ctx.lineWidth = (this.connections_width || 3) + 3 + 2 * pulse;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.shadowColor = linkColor;
            ctx.shadowBlur = 12 + 10 * pulse;
            ctx.globalAlpha = 0.7 + 0.15 * pulse;
            ctx.stroke(path);
            ctx.restore();

            // Flowing dashes
            ctx.save();
            ctx.strokeStyle = "#fff";
            ctx.lineWidth = 2;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.globalAlpha = 0.6 + 0.3 * pulse;
            ctx.setLineDash([8, 16]);
            ctx.lineDashOffset = -flowOffset;
            ctx.shadowColor = linkColor;
            ctx.shadowBlur = 6;
            ctx.stroke(path);
            ctx.restore();

            // Thin core
            ctx.save();
            ctx.strokeStyle = linkColor;
            ctx.lineWidth = 1;
            ctx.lineCap = "round";
            ctx.globalAlpha = 0.5;
            ctx.stroke(path);
            ctx.restore();
          }

          // Slot glow dots
          if (graph && linkData) {
            const srcNode = getNode(graph, linkData.origin_id);
            const tgtNode = getNode(graph, linkData.target_id);
            if (srcNode) {
              const p = srcNode.getConnectionPos(false, linkData.origin_slot);
              if (p) drawSlotGlow(ctx, p, pulse, linkColor);
            }
            if (tgtNode) {
              const p = tgtNode.getConnectionPos(true, linkData.target_slot);
              if (p) drawSlotGlow(ctx, p, pulse, linkColor);
            }
          }
        }
      };

      // Patch the live drag-spline renderer so the in-progress link uses its
      // type color instead of the hard-coded green. We intercept both the
      // color arg passed to linkRenderer.renderDraggingLink (line color) and
      // the ctx.fillStyle setter that follows (endpoint shape color). The
      // fillStyle substitution only triggers when the value matches the color
      // we just saw in renderDraggingLink, so later unrelated fillStyle sets
      // (e.g. inside _renderSnapHighlight) are left alone.
      if (LGC.prototype._drawConnectingLinks) {
        const origDCL = LGC.prototype._drawConnectingLinks;
        LGC.prototype._drawConnectingLinks = function (ctx) {
          if (!getSetting("comfyui.SplineHighlight.TypeColoredDragLink", true)) {
            return origDCL.call(this, ctx);
          }
          const lc = this.linkConnector;
          const renderLinks = lc?.renderLinks;
          if (!lc?.isConnecting || !renderLinks?.length) {
            return origDCL.call(this, ctx);
          }

          const LGC_ = window.LGraphCanvas || this.constructor;
          const typeColors = LGC_?.link_type_colors || {};
          const canvas = this;
          const colorFor = (rl) => {
            const t = rl?.fromSlot?.type;
            if (t && typeColors[t]) return typeColors[t];
            // Untyped (e.g. STRING/INT without a palette entry). Honor the
            // user's "Override untyped link color" setting; otherwise fall back
            // to the theme's default link color (matches the slot-dot color).
            if (getSetting("comfyui.SplineHighlight.OverrideUntypedLinkColor", false)) {
              return getSetting("comfyui.SplineHighlight.UntypedLinkColor", "#99AA99");
            }
            return canvas.default_link_color || "#9A9";
          };

          let currentIdx = 0;
          let expectedColor = null;

          const lr = this.linkRenderer;
          const origRender = lr?.renderDraggingLink;
          if (lr && origRender) {
            lr.renderDraggingLink = function (c, from, to, color, ...rest) {
              expectedColor = color;
              const tc = colorFor(renderLinks[currentIdx]);
              return origRender.call(this, c, from, to, tc || color, ...rest);
            };
          }

          const proto = Object.getPrototypeOf(ctx);
          const desc = Object.getOwnPropertyDescriptor(proto, "fillStyle");
          const installed = !!(desc?.set && desc?.get);
          if (installed) {
            Object.defineProperty(ctx, "fillStyle", {
              configurable: true,
              enumerable: false,
              get() {
                return desc.get.call(this);
              },
              set(val) {
                if (
                  val === expectedColor &&
                  currentIdx < renderLinks.length
                ) {
                  const tc = colorFor(renderLinks[currentIdx]);
                  desc.set.call(this, tc || val);
                  currentIdx++;
                  expectedColor = null;
                } else {
                  desc.set.call(this, val);
                }
              },
            });
          }

          try {
            origDCL.call(this, ctx);
          } finally {
            if (installed) delete ctx.fillStyle;
            if (lr && origRender) lr.renderDraggingLink = origRender;
          }
        };
      }

      patched = true;
      console.log("[SplineHighlight] Patched successfully");
      return true;
    }

    if (patchPrototypes()) {
      syncDragColors();
      startAnimation();
    } else {
      // LGraphCanvas isn't on window yet — poll briefly until it is.
      // Bounded so we don't leak the interval if the frontend never exposes it.
      const deadline = performance.now() + 30000;
      const iv = setInterval(() => {
        if (patchPrototypes()) {
          syncDragColors();
          startAnimation();
          clearInterval(iv);
        } else if (performance.now() > deadline) {
          clearInterval(iv);
        }
      }, 200);
    }

    // --- Helpers ---
    function drawSlotGlow(ctx, pos, pulse, color) {
      // Bounce: elastic ease-out feel using a faster sin cycle
      const t = performance.now() / 400;
      const bounce = Math.sin(t) * 0.5 + 0.5; // 0..1
      const scale = 1 + 0.3 * bounce; // 1.0..1.3

      ctx.save();

      // Outer glow ring (bounces)
      const r = (5 + 2 * pulse) * scale;
      ctx.beginPath();
      ctx.arc(pos[0], pos[1], r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.globalAlpha = (0.3 + 0.2 * pulse) * (1.3 - 0.3 * bounce);
      ctx.shadowColor = color;
      ctx.shadowBlur = (10 + 8 * pulse) * scale;
      ctx.fill();

      // Inner solid dot (stays steady)
      ctx.beginPath();
      ctx.arc(pos[0], pos[1], 3, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.globalAlpha = 0.9;
      ctx.shadowBlur = 4;
      ctx.shadowColor = color;
      ctx.fill();

      ctx.restore();
    }

    function parseRgb(color) {
      if (typeof color !== "string") return null;
      if (color.startsWith("#")) {
        let hex = color.slice(1);
        if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
        if (hex.length !== 6) return null;
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);
        if (isNaN(r) || isNaN(g) || isNaN(b)) return null;
        return { r, g, b };
      }
      const m = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
      if (!m) return null;
      return { r: +m[1], g: +m[2], b: +m[3] };
    }

    function brightenRgb(rgb, amount) {
      return {
        r: Math.min(255, Math.round(rgb.r + (255 - rgb.r) * amount)),
        g: Math.min(255, Math.round(rgb.g + (255 - rgb.g) * amount)),
        b: Math.min(255, Math.round(rgb.b + (255 - rgb.b) * amount)),
      };
    }

    // Scale RGB uniformly so the brightest channel hits `target`. Preserves hue
    // and saturation — unlike brightenRgb, which fades toward white.
    function boostRgb(rgb, target = 230) {
      const m = Math.max(rgb.r, rgb.g, rgb.b);
      if (m >= target || m === 0) return rgb;
      const scale = target / m;
      return {
        r: Math.min(255, Math.round(rgb.r * scale)),
        g: Math.min(255, Math.round(rgb.g * scale)),
        b: Math.min(255, Math.round(rgb.b * scale)),
      };
    }

    function brightenColor(color, amount) {
      const rgb = parseRgb(color);
      if (!rgb) return typeof color === "string" ? color : "#64b4ff";
      const b = brightenRgb(rgb, amount);
      return `rgb(${b.r},${b.g},${b.b})`;
    }

    // Make the live drag-spline (the one you pull from a socket) adopt the
    // type color instead of the hard-coded green "#7F7". Works by mirroring
    // LGraphCanvas.link_type_colors into canvas.default_connection_color_byType,
    // which takes precedence in ComfyUI's built-in colourGetter. Re-run on drag
    // start so palette switches and late-registered types are picked up.
    function syncDragColors() {
      const c = app.canvas;
      if (!c) return;
      const LGC = window.LGraphCanvas || c.constructor;
      const src = LGC?.link_type_colors;
      if (!src) return;
      if (!c.default_connection_color_byType) c.default_connection_color_byType = {};
      for (const [type, color] of Object.entries(src)) {
        if (color) c.default_connection_color_byType[type] = color;
      }
    }

    // Mirror LiteGraph's own link-color cascade so the glow matches exactly
    // the color the spline itself is rendered in, regardless of palette
    // customization or per-link color overrides. Untyped links consult the
    // user's "Untyped link color override" setting before falling back to the
    // theme's default.
    function resolveLinkColor(linkData, canvas) {
      if (linkData?.color) return linkData.color;
      const type = linkData?.type;
      if (type) {
        const instanceColors = canvas?.link_type_colors;
        if (instanceColors?.[type]) return instanceColors[type];
        const LGC = window.LGraphCanvas || canvas?.constructor;
        if (LGC?.link_type_colors?.[type]) return LGC.link_type_colors[type];
      }
      if (getSetting("comfyui.SplineHighlight.OverrideUntypedLinkColor", false)) {
        return getSetting("comfyui.SplineHighlight.UntypedLinkColor", "#99AA99");
      }
      return canvas?.default_link_color || "#9A9";
    }

    // Idle glow: only nodes with a picked palette color breathe. Nodes without a
    // custom color stay static so default-grey nodes don't all pulse the same color.
    function resolveIdleGlowRgb(node) {
      const picked = node?.bgcolor || node?.color;
      if (!picked) return null;
      if (getSetting("comfyui.SplineHighlight.OverrideGlowColor", false)) {
        const rgb = parseRgb(getSetting("comfyui.SplineHighlight.GlowColor", "#64b4ff"));
        if (rgb) return rgb;
      }
      const rgb = parseRgb(picked);
      return rgb ? brightenRgb(rgb, 0.3) : null;
    }

    // Cascade: picked palette color → LiteGraph's theme default (palette-aware,
    // so a light/dark/custom palette all glow in the theme's own grey) →
    // active link type color → hard-coded blue as last resort.
    // Palette-picked colors are quite dark (e.g. red = #533), so boost them
    // hard so the glow has real brightness.
    function resolveNodeGlowRgb(node) {
      if (getSetting("comfyui.SplineHighlight.OverrideGlowColor", false)) {
        const rgb = parseRgb(getSetting("comfyui.SplineHighlight.GlowColor", "#64b4ff"));
        if (rgb) return rgb;
      }
      const LG = window.LiteGraph;
      const picked =
        node?.bgcolor ||
        node?.color ||
        LG?.NODE_DEFAULT_BGCOLOR ||
        LG?.NODE_DEFAULT_COLOR;
      if (picked) {
        const rgb = parseRgb(picked);
        // Pure black would boost to pure black (invisible) — fall through.
        if (rgb && (rgb.r || rgb.g || rgb.b)) return boostRgb(rgb);
      }
      const LGC = window.LGraphCanvas || app.canvas?.constructor;
      const ld = app.graph?.links?.[activeLinkId];
      const typeColor = ld?.type && LGC?.link_type_colors?.[ld.type];
      if (typeColor) {
        const rgb = parseRgb(typeColor);
        if (rgb) return rgb;
      }
      return { r: 100, g: 180, b: 255 };
    }
  },
});
