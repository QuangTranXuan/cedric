/**
 * In-page highlight ring, injected into the CRM page with addInitScript. EspoDriver calls
 * window.__cedricUI.highlight(selector, caption) before it acts, so the visitor sees in the live
 * view where Cedric is about to click. Plain JS string: no bundler needed at runtime.
 */
export const RING_SCRIPT = String.raw`(() => {
  if (window.__cedricUI) return;
  const HIGHLIGHT_MS = 4500;
  const CSS = ${'`'}
:host { all: initial; }
.ring {
  position: fixed; z-index: 2147483645; pointer-events: none; border-radius: 8px;
  border: 3px solid #f5b544; box-shadow: 0 0 0 6px rgba(245,181,68,.25), 0 0 24px rgba(245,181,68,.45);
  transition: opacity .25s, transform .25s; opacity: 0; transform: scale(1.04);
}
.ring.on { opacity: 1; transform: scale(1); }
.ring span {
  position: absolute; left: -3px; top: -30px; white-space: nowrap; padding: 3px 9px; border-radius: 6px;
  font: 600 12px/1.4 ui-sans-serif, -apple-system, "Segoe UI", sans-serif; color: #15171d; background: #f5b544;
}
${'`'};
  let ring = null, label = null, timer = 0, frame = 0;

  const mount = () => {
    if (ring && ring.isConnected) return;
    const host = document.createElement('div');
    host.id = 'cedric-ring-host';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style><div class="ring" aria-hidden="true"><span></span></div>';
    document.documentElement.appendChild(host);
    ring = root.querySelector('.ring');
    label = ring.querySelector('span');
  };

  const clear = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (ring) ring.classList.remove('on');
  };

  const highlight = (selector, caption) => {
    const target = document.querySelector(selector);
    if (!target) return;
    mount();
    clear();
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    label.textContent = caption || '';
    label.hidden = !caption;
    const follow = () => {
      const r = target.getBoundingClientRect();
      Object.assign(ring.style, { left: (r.left - 6) + 'px', top: (r.top - 6) + 'px', width: (r.width + 12) + 'px', height: (r.height + 12) + 'px' });
      frame = requestAnimationFrame(follow); // Track the element while Espo re-lays out.
    };
    follow();
    ring.classList.add('on');
    timer = setTimeout(clear, HIGHLIGHT_MS);
  };

  window.__cedricUI = { highlight, clear };
})();`;
