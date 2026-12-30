import { useApp, type LeftView } from "../../store/app";
import { Icon, type IconName } from "../common/Icon";
import { LeftColumn } from "./LeftColumn";
import { Outline } from "./Outline";
import { RunLog, UsagePanel } from "../bottom/BottomPanel";
import { ErrorBoundary } from "../common/ErrorBoundary";

const ITEMS: { view: LeftView; icon: IconName; label: string; aria: string }[] = [
  { view: "files", icon: "layers", label: "Notebooks & files", aria: "Toggle files column" },
  { view: "outline", icon: "list", label: "Outline: the notebook's sections", aria: "Outline" },
  { view: "activity", icon: "activity", label: "Activity: runs, agent tool calls and file events", aria: "Activity" },
  { view: "runlog", icon: "clock", label: "Run log: cell runs", aria: "Run log" },
  { view: "usage", icon: "dollar", label: "Usage and spend", aria: "Usage" },
];

/** The 52 px icon rail (Night shift). Each item opens a flyout that reuses an existing panel. */
export function Rail() {
  const open = useApp((s) => s.leftOpen);
  const view = useApp((s) => s.leftView);
  const openLeft = useApp((s) => s.openLeft);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  return (
    <nav className="rail" aria-label="Panels">
      {ITEMS.map((it) => {
        const on = open && view === it.view;
        return (
          <button key={it.view} type="button" className={`rail-btn${on ? " on" : ""}`} title={it.label} aria-label={it.aria} aria-pressed={on}
            data-testid={`rail-${it.view}`} onClick={() => openLeft(it.view)}>
            <Icon name={it.icon} size={17} />
          </button>
        );
      })}
      <span className="rail-spacer" />
      <button type="button" className="rail-btn" title="Settings: model, keys, budgets" aria-label="Settings" data-testid="open-settings" onClick={() => setSettingsOpen(true)}>
        <Icon name="gear" size={17} />
      </button>
    </nav>
  );
}

const TITLES: Record<LeftView, string> = { files: "Notebooks and files", outline: "Outline", activity: "Activity", runlog: "Run log", usage: "Usage" };

/** The flyout's content: today's panels, with a pin (dock beside the notebook) and a close button. */
export function Flyout({ narrow }: { narrow: boolean }) {
  const view = useApp((s) => s.leftView);
  const pinned = useApp((s) => s.leftPinned);
  const setPinned = useApp((s) => s.setLeftPinned);
  const openLeft = useApp((s) => s.openLeft);
  return (
    <>
      <div className="flyout-head">
        <span className="flyout-title">{TITLES[view]}</span>
        <span style={{ flex: 1 }} />
        {!narrow && (
          <button type="button" className={`icon-btn sm${pinned ? " active" : ""}`} aria-pressed={pinned} data-testid="flyout-pin"
            title={pinned ? "Unpin: float over the notebook and close on Escape or a click outside" : "Pin: keep it open beside the notebook"}
            aria-label={pinned ? "Unpin panel" : "Pin panel"} onClick={() => setPinned(!pinned)}>
            <Icon name="pin" size={13} />
          </button>
        )}
        <button type="button" className="icon-btn sm" aria-label="Close panel" title="Close (Esc)" onClick={() => openLeft(view)}><Icon name="x" size={13} /></button>
      </div>
      <div className="flyout-body">
        <ErrorBoundary label={TITLES[view]}>
          {view === "files" ? <LeftColumn />
            : view === "outline" ? <Outline />
            : view === "activity" ? <RunLog key="activity" initialKinds={{ run: true, tool: true, file: true, profile: true }} />
            : view === "runlog" ? <RunLog key="runlog" initialKinds={{ run: true, tool: false, file: false, profile: false }} />
            : <UsagePanel />}
        </ErrorBoundary>
      </div>
    </>
  );
}
