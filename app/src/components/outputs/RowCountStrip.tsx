import type { RowCountData } from "../../rpc/types";
import { Icon } from "../common/Icon";

/** "orders 120,431 → monthly 36 rows · new nulls: none" (TR-06). */
export function RowCountStrip({ data }: { data: RowCountData }) {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const inRows = data.inputs.reduce((a, b) => a + b.rows, 0);
  const outRows = data.outputs.reduce((a, b) => a + b.rows, 0);
  const nulls = Object.entries(data.new_nulls ?? {}).filter(([, n]) => n > 0);
  const single = data.inputs.length === 1 && data.outputs.length === 1;
  const growth = single && inRows > 0 && outRows > inRows ? outRows / inRows : 0;
  const delta = outRows - inRows;
  return (
    <div className={`rowcount${growth > 1 ? " warn" : ""}`} data-testid="rowcount" title="Rows before and after this cell (TR-06)">
      <Icon name="table" size={13} />
      <span className="rc-flow">
        {data.inputs.map((i, k) => (
          <span key={i.name}>{k > 0 && " + "}<b>{i.name}</b> <span className="num">{fmt(i.rows)}</span></span>
        ))}
        <span className="rc-arrow" aria-label="becomes"> → </span>
        {data.outputs.map((o, k) => (
          <span key={o.name}>{k > 0 && ", "}<b>{o.name}</b> <span className="num">{fmt(o.rows)}</span></span>
        ))}
        {" rows"}
      </span>
      {inRows > 0 && delta !== 0 && (
        <span className="rc-meta num">· {delta > 0 ? "+" : "−"}{fmt(Math.abs(delta))} ({delta > 0 ? "+" : "−"}{Math.abs((delta / inRows) * 100).toFixed(delta / inRows > -0.001 && delta < 0 ? 3 : 1)}%)</span>
      )}
      {growth > 1 && <span className="rc-warn"><Icon name="alert" size={12} /> fan-out {growth.toFixed(2)}×: check join keys</span>}
      <span className="rc-meta">· new nulls: {nulls.length ? nulls.map(([c, n]) => `${c} ${fmt(n)}`).join(", ") : "none"}</span>
    </div>
  );
}
