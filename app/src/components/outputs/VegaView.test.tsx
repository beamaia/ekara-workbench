import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { VegaView, specToTable } from "./VegaView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(spec: Record<string, unknown>) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(<VegaView spec={spec} cellId="c1" />));
  const until = async (cond: () => boolean, ms = 8000) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out; html: ${el.innerHTML.slice(0, 300)}`);
      await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    }
  };
  return { el, until, unmount: () => root.unmount() };
}

const values = [{ t: "a", p: "a", n: 9 }, { t: "a", p: "b", n: 1 }, { t: "b", p: "a", n: 2 }, { t: "b", p: "b", n: 8 }];

describe("VegaView render failures (round 4)", () => {
  it("an invalid spec shows an error card with the message and the spec, not a blank output", async () => {
    const { el, until, unmount } = await mount({ data: { values }, mark: "no-such-mark", encoding: { x: { field: "p" } } });
    await until(() => !!el.querySelector("[data-testid=chart-error]"));
    const card = el.querySelector("[data-testid=chart-error]")!;
    expect(card.textContent).toContain("Chart failed to render");
    expect(card.querySelector(".err-msg")!.textContent!.length).toBeGreaterThan(5);
    await act(async () => el.querySelector<HTMLButtonElement>("[data-testid=chart-error-spec]")!.click());
    expect(card.querySelector("pre")!.textContent).toContain('"no-such-mark"');
    expect(el.querySelector<HTMLElement>(".vega-host")!.hidden).toBe(true);
    unmount();
  });

  it("the layered heatmap that broke in round 3 (shared colour scale, text layer scale: null) is reported", async () => {
    // Exactly what ekara.chart(d, mark="rect", x="p", y="t", color="n", text=True) emitted at 0c9f8c3.
    const spec = {
      $schema: "https://vega.github.io/schema/vega-lite/v5.json",
      data: { values: values.map((v) => ({ ...v, __ekara_text_color: v.n > 5 ? "black" : "white" })) },
      encoding: { x: { field: "p", type: "nominal" }, y: { field: "t", type: "nominal" } },
      layer: [
        { mark: { type: "rect", tooltip: true }, encoding: { color: { field: "n", type: "quantitative", scale: { scheme: "viridis" } } } },
        { mark: { type: "text", baseline: "middle" }, encoding: { text: { field: "n", type: "quantitative" }, color: { field: "__ekara_text_color", type: "nominal", scale: null, legend: null } } },
      ],
    };
    const { el, until, unmount } = await mount(spec);
    await until(() => !!el.querySelector("[data-testid=chart-error]") || !!el.querySelector(".vega-host svg"));
    // vega-lite rejects this exact spec (the round-3 bug): the output must say so, never stay blank.
    expect(el.querySelector("[data-testid=chart-error]")).not.toBeNull();
    expect(el.querySelector(".err-msg")!.textContent).toContain("Cannot read properties of null");
    unmount();
  });

  it("a valid spec draws and shows no error card", async () => {
    const { el, until, unmount } = await mount({ data: { values }, mark: "bar", encoding: { x: { field: "p", type: "nominal" }, y: { field: "n", type: "quantitative" } } });
    await until(() => !!el.querySelector(".vega-host svg"));
    expect(el.querySelector("[data-testid=chart-error]")).toBeNull();
    unmount();
  });
});

describe("Show data (CV-r5b minor)", () => {
  it("leaves out the fields Ekara adds for drawing, such as the heatmap label ink", () => {
    const t = specToTable({ data: { values: [{ actual: 0, predicted: 1, count: 9, __ekara_text_color: "white" }] } } as never)!;
    expect(t.columns.map((c) => c.name)).toEqual(["actual", "predicted", "count"]);
    expect(t.rows).toEqual([[0, 1, 9]]);
    expect(t.shape).toEqual([1, 3]);
  });
});
