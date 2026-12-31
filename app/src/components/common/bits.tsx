import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { contained, containEvents, useOverlay } from "./overlay";
import type { Actor, CellState } from "../../rpc/types";
import { actorTitle } from "../../lib/format";
import { Icon } from "./Icon";

export function Avatar({ actor, size }: { actor?: Actor; size?: "lg" }) {
  const kind = actor?.kind === "reviewer" ? "agent" : actor?.kind ?? "external";
  return (
    <span className={`avatar a-${kind}${size ? " " + size : ""}`} title={actorTitle(actor)} aria-label={actorTitle(actor)} role="img">
      {kind === "user" ? <Icon name="user" size={size ? 14 : 11} /> : kind === "agent" ? <Icon name="spark" size={size ? 14 : 11} /> : <Icon name="dot" size={size ? 14 : 11} fill />}
    </span>
  );
}

const STATE_LABEL: Record<CellState, string> = { ok: "ok", stale: "stale", error: "error", never_run: "not run", running: "running", queued: "queued", interrupted: "interrupted", dead: "kernel died" };
const STATE_TITLE: Record<CellState, string> = {
  ok: "Output is current for this code and its inputs",
  stale: "Code or an upstream cell changed since this output was produced",
  error: "The last run failed",
  never_run: "This cell has not run in the current kernel",
  running: "Running now",
  queued: "Waiting in the kernel queue",
  interrupted: "You stopped the last run; its output is partial",
  dead: "The kernel stopped during the last run; all variables were lost",
};

export function StateBadge({ state, extra }: { state: CellState; extra?: ReactNode }) {
  return (
    <span className={`pill s-${state}`} title={STATE_TITLE[state]} data-state={state}>
      <span className="dot" />
      {STATE_LABEL[state]}
      {extra}
    </span>
  );
}

export interface MenuItem {
  label: string;
  icon?: Parameters<typeof Icon>[0]["name"];
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  separator?: boolean;
  /** a checkable item (menuitemcheckbox) that keeps the menu open when toggled */
  checked?: boolean;
  /** a non-interactive group label; the items after it (until the next separator) are indented under it */
  heading?: boolean;
  indent?: boolean;
  testId?: string;
}

/** A popup menu anchored to an element; closes on outside click and Escape. */
export function Menu({ anchor, items, onClose, align = "left", className = "" }: { anchor: HTMLElement; items: MenuItem[]; onClose: () => void; align?: "left" | "right"; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -999, left: -999 });
  const [active, setActive] = useState(-1);
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const m = ref.current!.getBoundingClientRect();
    let left = align === "right" ? r.right - m.width : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8));
    let top = r.bottom + 4;
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, r.top - m.height - 4);
    setPos({ top, left });
    ref.current?.focus();
  }, [anchor, align]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [anchor, onClose]);
  useOverlay(ref, onClose, { trap: false, focus: false, restore: anchor });
  const selectable = items.map((it, i) => (!it.separator && !it.heading && !it.disabled ? i : -1)).filter((i) => i >= 0);
  return createPortal(
    <div className={`menu ${className}`} ref={ref} role="menu" tabIndex={-1} style={pos} {...containEvents}
      onKeyDown={contained((e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const k = selectable.indexOf(active);
          const next = e.key === "ArrowDown" ? selectable[(k + 1) % selectable.length] : selectable[(k - 1 + selectable.length) % selectable.length];
          setActive(next);
        } else if ((e.key === "Enter" || e.key === " ") && active >= 0) { e.preventDefault(); items[active].onSelect?.(); if (items[active].checked === undefined) onClose(); }
      })}>
      {items.map((it, i) =>
        it.separator ? <div key={i} className="menu-sep" role="separator" /> : it.heading ? (
          <div key={i} className="menu-heading" role="presentation" data-testid={it.testId}>
            {it.icon && <Icon name={it.icon} size={13} />}<span>{it.label}</span>{it.hint && <span className="menu-hint">{it.hint}</span>}
          </div>
        ) : (
          <button key={i} role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={it.checked} type="button" disabled={it.disabled} data-testid={it.testId}
            className={`menu-item${it.danger ? " danger" : ""}${it.indent ? " indent" : ""}${i === active ? " active" : ""}`}
            onMouseEnter={() => setActive(i)} onClick={() => { it.onSelect?.(); if (it.checked === undefined) onClose(); }}>
            {it.checked !== undefined && <span className={`menu-check${it.checked ? " on" : ""}`} aria-hidden>{it.checked && <Icon name="check" size={11} />}</span>}
            {it.icon && <Icon name={it.icon} size={14} />}
            {it.label}
            {it.hint && <span className="menu-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

/** A button that opens a Menu. */
export function MenuButton({ items, children, className = "icon-btn", title, align, label, menuClassName, testId }: { items: MenuItem[] | (() => MenuItem[]); children: ReactNode; className?: string; title?: string; align?: "left" | "right"; label?: string; menuClassName?: string; testId?: string }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return (
    <>
      <button type="button" className={className} title={title} aria-label={label ?? title} aria-haspopup="menu" aria-expanded={!!el} data-testid={testId}
        onClick={(e) => { e.stopPropagation(); setEl(el ? null : e.currentTarget); }}>
        {children}
      </button>
      {el && <Menu anchor={el} items={typeof items === "function" ? items() : items} onClose={() => setEl(null)} align={align} className={menuClassName} />}
    </>
  );
}

export function Dialog({ title, onClose, children, footer, width }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // Focus, Escape, trap and restore belong to the overlay stack (CV-rc-01).
  useOverlay(ref, onClose, { initial: "input, select, textarea, button:not(.dialog-close)" });
  return createPortal(
    <div className="overlay" {...containEvents} onMouseDown={contained((e) => { if (e.target === e.currentTarget) onClose(); })}>
      <div className="dialog" tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} ref={ref} style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <span style={{ flex: 1 }} />
          <button type="button" className="icon-btn dialog-close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function DrawerShell({ title, subtitle, onClose, children, actions, className = "" }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  useOverlay(ref, onClose, { initial: ".drawer-close" });
  return createPortal(
    <div className="drawer-wrap" {...containEvents} onMouseDown={contained((e) => { if (e.target === e.currentTarget) onClose(); })}>
      <aside className={`drawer ${className}`} ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : "Details"}>
        <div className="drawer-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2>{title}</h2>
            {subtitle && <div className="hint">{subtitle}</div>}
          </div>
          {actions}
          <button type="button" className="icon-btn drawer-close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/** Seconds since `since`, updated every 100 ms while mounted. */
export function useElapsed(since: number | undefined): number | undefined {
  const [, force] = useState(0);
  useEffect(() => {
    if (since === undefined) return;
    const t = setInterval(() => force((x) => x + 1), 100);
    return () => clearInterval(t);
  }, [since]);
  return since === undefined ? undefined : (Date.now() - since) / 1000;
}

/** A native select drawn like the rest of Ekara's controls: no OS arrow, a token-coloured chevron (DES-r1-05). */
export function Select({ className = "", wrapClassName = "", ...rest }: React.SelectHTMLAttributes<HTMLSelectElement> & { wrapClassName?: string }) {
  return (
    <span className={`select-wrap${className.includes("sm") ? " sm" : ""} ${wrapClassName}`}>
      <select className={`select ${className}`} {...rest} />
    </span>
  );
}

/** DES-r3-11: text with `code` rendered as inline code, never raw backticks (template descriptions). */
export function InlineCode({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/).map((p, i) => (/^`[^`]+`$/.test(p) ? <code key={i}>{p.slice(1, -1)}</code> : p))}</>;
}
