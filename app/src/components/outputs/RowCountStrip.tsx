import type { RowCountData } from "../../rpc/types";
import { Icon } from "../common/Icon";

const fmt = (n: number) => n.toLocaleString("en-US");
const pct = (change: number, base: number) => {
  const p = (change / base) * 100;
  const abs = Math.abs(p);
  return `${p > 0 ? "+" : "−"}${abs < 0.1 ? abs.toFixed(2) : abs.toFixed(1)}%`;
};

/**
 * TR-06 row counts. v0.2: each output names the input it derives from, so the strip compares like with like
 * ("orders 5,000 → joined 5,028 (+28, +0.6%)"); new frames are labelled new; only the core flags fan-out.
 */
export function RowCountStrip({ data }: { data: RowCountData }) {
  const rowsOf = (name: string) => data.inputs.find((i) => i.name === name)?.rows;
  const nulls = Object.entries(data.new_nulls ?? {}).filter(([, n]) => n > 0);
  const v2 = data.outputs.some((o) => o.from !== undefined);
  const f = data.fanout;
  return (
    <div className={`rowcount${f ? " warn" : ""}`} data-testid="rowcount" title="Rows before and after this cell (TR-06)">
      <Icon name="table" size={13} />
      <span className="rc-flows">
        {v2
          ? data.outputs.map((o) => {
              const src = o.base ?? o.from?.[0]; // v0.4 names the primary input (the left frame of a join)
              const base = src !== undefined ? rowsOf(src) : undefined;
              const change = o.change; // from the core; the UI never computes deltas or fan-out
              // A group-by or aggregate makes groups, not losses: neutral wording, no percentage (DA-r3-02).
              if (o.kind === "aggregate")
                return (
                  <span key={o.name} className="rc-flow rc-agg" data-testid="rowcount-aggregate" title="An aggregation: fewer rows is expected, nothing was dropped">
                    {src !== undefined && base !== undefined
                      ? <><b>{src}</b> aggregated <span className="num">{fmt(base)}</span> rows</>
                      : <>aggregated</>}
                    <span className="rc-arrow" aria-label="into"> → </span>
                    <b>{o.name}</b> <span className="num">{fmt(o.rows)}</span> group{o.rows === 1 ? "" : "s"}
                  </span>
                );
              return (
                <span key={o.name} className="rc-flow">
                  {src !== undefined && base !== undefined ? (
                    <><b>{src}</b>{o.from!.filter((x) => x !== src).length > 0 && <span className="rc-meta" title={`also reads ${o.from!.filter((x) => x !== src).join(", ")}`}> (+ {o.from!.filter((x) => x !== src).join(", ")})</span>} <span className="num">{fmt(base)}</span><span className="rc-arrow" aria-label="becomes"> → </span></>
                  ) : null}
                  <b>{o.name}</b> <span className="num">{fmt(o.rows)}</span>{" rows"}
                  {src === undefined || base === undefined
                    ? <span className="rc-meta"> (new)</span>
                    : change ? <span className="rc-meta num"> ({change > 0 ? "+" : "−"}{fmt(Math.abs(change))}, {pct(change, base)})</span> : change === 0 ? <span className="rc-meta"> (same)</span> : null}
                </span>
              );
            })
          : (
            <span className="rc-flow">
              {data.inputs.map((i, k) => <span key={i.name}>{k > 0 && " + "}<b>{i.name}</b> <span className="num">{fmt(i.rows)}</span></span>)}
              <span className="rc-arrow" aria-label="becomes"> → </span>
              {data.outputs.map((o, k) => <span key={o.name}>{k > 0 && ", "}<b>{o.name}</b> <span className="num">{fmt(o.rows)}</span></span>)}{" rows"}
            </span>
          )}
      </span>
      {f && (
        <span className="rc-warn" data-testid="fanout">
          <Icon name="alert" size={12} /> fan-out {f.factor < 1.1 ? f.factor.toFixed(3) : f.factor.toFixed(2)}× joining <b>{f.left}</b>{f.key?.length ? <> on <code>{f.key.join(", ")}</code></> : null}
          {f.duplicated_keys ? <>: {fmt(f.duplicated_keys)} duplicated key{f.duplicated_keys === 1 ? "" : "s"}{f.example ? <> (e.g. <code>{JSON.stringify(f.example)}</code>)</> : null}</> : null}
        </span>
      )}
      <span className="rc-meta">· new nulls: {nulls.length ? nulls.map(([c, n]) => `${c} ${fmt(n)}`).join(", ") : "none"}</span>
    </div>
  );
}
