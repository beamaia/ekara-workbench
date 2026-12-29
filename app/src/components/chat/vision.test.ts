import { describe, expect, it } from "vitest";
import { providerSeesImages, readImages } from "./ChatPanel";
import { newTurn } from "../../store/reducers";
import type { Output } from "../../rpc/types";

const png: Output = { output_type: "display_data", data: { "image/png": "iVBORw0KGgo=" } };
const text: Output = { output_type: "stream", name: "stdout", text: "hi\n" };
const turnReading = (cell_id: string, summary = "c1 run r1 (ok)") =>
  newTurn("t1", { tools: { k1: { turn_id: "t1", tool_call_id: "k1", name: "cell_read_output", input: { cell_id }, status: "done", result_summary: summary, ts: "" } } });

describe("no-vision note (CV-r2-06, CV-r3-02)", () => {
  it("knows the agent read images from the cell's outputs, not from the summary text", () => {
    const outs: Record<string, Output[]> = { cimg: [text, png], ctext: [text] };
    expect(readImages(turnReading("cimg"), (id) => outs[id])).toBe(true);
    expect(readImages(turnReading("ctext"), (id) => outs[id])).toBe(false);
    expect(readImages(turnReading("cgone", "this model cannot see images; only their count is shown"), () => undefined)).toBe(true);
  });
  it("follows rpc.md on which providers get images", () => {
    expect(providerSeesImages("mock")).toBe(false);
    expect(providerSeesImages("anthropic", { anthropic: { vision: false } })).toBe(true);
    expect(providerSeesImages("openai")).toBe(true);
    expect(providerSeesImages("openai", { openai: { vision: false } })).toBe(false);
    expect(providerSeesImages("ollama")).toBe(false);
    expect(providerSeesImages("ollama", { ollama: { vision: true } })).toBe(true);
    expect(providerSeesImages("deepseek")).toBe(false);
  });
});
