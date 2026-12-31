import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import plugin from ".";
import { Resources, type ResourceSample as Sample, type ResourceUsage } from "../../api";
import { ActivityBar } from "../../components/ActivityBar";
import { StatusBar } from "../../components/Chrome";
import { useApp } from "../../store";
import { remote, target } from "../../test/fixtures";
import { linuxUsage, macUsage } from "../../test/resources";
import { createAPI, type Disposer } from "../api";
import { removeContributions, useContributions } from "../registry";
import { runs } from "./UsageChart";
import { INTERVAL_MS, useMonitor } from "./monitor";

vi.mock("../../terminals");

const says = (usage: ResourceUsage) => vi.mocked(Resources.Read).mockResolvedValue(usage);
let stop: Disposer = () => {};

/** Disables the plugin, as host.ts does. */
function disable() {
  stop();
  removeContributions("resource-monitor");
}

/** Turns the plugin on and waits for the first reading. */
async function start() {
  await act(async () => {
    stop = (await plugin.activate(createAPI("resource-monitor", []))) as Disposer;
  });
}

function Page() {
  return useContributions((s) => s.pages)[0]?.render();
}

const sample = (time: number, over: Partial<Sample> = {}): Sample => ({ time, cpu: 10, cores: 4, load: [1, 2, 3], memUsed: 2 * 1024 ** 3, memTotal: 8 * 1024 ** 3, ...over });

beforeEach(() => {
  says(macUsage());
  useApp.setState(useApp.getInitialState(), true);
});

afterEach(() => act(disable));

it("shows the CPU and memory in use in the status bar, and opens the page", async () => {
  await start();
  render(<StatusBar />);
  const cpu = screen.getByRole("button", { name: "CPU 4%" });
  expect(cpu).toHaveAttribute("title", "CPU in use on this Mac. Click for graphs.");
  expect(screen.getByRole("button", { name: "RAM 9.1/24 GB 38%" })).toHaveAttribute("title", "Memory in use on this Mac. Click for graphs.");
  await userEvent.click(cpu);
  expect(useApp.getState()).toMatchObject({ pages: ["page:resource-monitor"], active: "page:resource-monitor" });
  useApp.setState({ active: null });
  await userEvent.click(screen.getByRole("button", { name: /^RAM/ }));
  expect(useApp.getState()).toMatchObject({ pages: ["page:resource-monitor"], active: "page:resource-monitor" });

  act(disable);
  expect(screen.queryByRole("button", { name: /^(CPU|RAM)/ })).not.toBeInTheDocument();
  expect(useApp.getState()).toMatchObject({ pages: [], active: null });
});

it("has a button in the bar at the left edge", async () => {
  await start();
  render(<ActivityBar />);
  await userEvent.click(screen.getByRole("button", { name: "Resource Monitor" }));
  expect(useApp.getState().active).toBe("page:resource-monitor");
  act(disable);
  expect(screen.queryByRole("button", { name: "Resource Monitor" })).not.toBeInTheDocument();
});

it("shows a dash once the host is gone", async () => {
  says(linuxUsage());
  useApp.setState({ conn: remote, target, root: "/repo" });
  await start();
  render(
    <>
      <StatusBar />
      <Page />
    </>,
  );
  expect(screen.getByRole("button", { name: "RAM 128/512 MB 25%" })).toHaveAttribute("title", "Memory in use on me@box. Click for graphs.");
  expect(screen.getByText("What is in use on me@box")).toBeInTheDocument();
  act(() => useApp.setState({ conn: null }));
  expect(screen.getByRole("button", { name: "CPU –" })).toHaveAttribute("title", "CPU in use: disconnected");
  expect(screen.getByRole("button", { name: "RAM –" })).toBeInTheDocument();
  expect(screen.getByText(/^Disconnected\./)).toBeInTheDocument();
});

it("shows the numbers behind the graphs, and why there are none", async () => {
  await start();
  render(<Page />);
  expect(within(screen.getByRole("region", { name: "CPU" })).getByText("4%")).toBeInTheDocument();
  expect(screen.getByText("12 cores")).toBeInTheDocument();
  expect(screen.getByText("9.1/24 GB")).toBeInTheDocument();
  expect(screen.getByText("14.9 GB")).toBeInTheDocument();
  expect(screen.getByText(/^1\.35 +2\.04 +4\.31/)).toBeInTheDocument();
  act(() => useMonitor.setState({ samples: [sample(1, { cores: 1 })] }));
  expect(screen.getByText("1 core")).toBeInTheDocument();
  act(() => useMonitor.setState({ error: "No such luck" }));
  expect(screen.getByRole("alert")).toHaveTextContent("No such luck");
  expect(screen.queryByText("Load average")).not.toBeInTheDocument();
});

it("picks a reading with the pointer or the arrow keys", async () => {
  await start();
  render(<Page />);
  const now = Date.now();
  act(() => useMonitor.setState({ samples: [sample(now - 200_000, { cpu: 80 }), sample(now - 100_000, { cpu: 50 }), sample(now, { cpu: 20 })] }));
  const chart = screen.getByRole("group", { name: "CPU over the last 5 minutes, now 20%" });
  chart.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
  // 300 pixels for 300 seconds: the readings are at 100, 200 and 300.
  fireEvent.pointerMove(chart, { clientX: 120 });
  expect(screen.getByRole("status")).toHaveTextContent("80%");
  fireEvent.pointerMove(chart, { clientX: 290 });
  expect(screen.getByRole("status")).toHaveTextContent("20%");
  fireEvent.pointerLeave(chart);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(screen.getByRole("status")).toHaveTextContent("50%");
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(screen.getByRole("status")).toHaveTextContent("20%");
  fireEvent.keyDown(chart, { key: "a" });
  fireEvent.blur(chart);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  const memory = screen.getByRole("group", { name: /^Memory/ });
  fireEvent.keyDown(memory, { key: "ArrowLeft" });
  expect(screen.getByRole("status")).toHaveTextContent("25%2/8 GB");
});

it("has nothing to pick before the first reading", async () => {
  await start();
  act(() => useMonitor.setState({ samples: [] }));
  render(<Page />);
  const chart = screen.getByRole("group", { name: "CPU over the last 5 minutes" });
  fireEvent.pointerMove(chart, { clientX: 10 });
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("leaves a gap where readings are missing", () => {
  const [a, b, c] = [sample(0), sample(INTERVAL_MS + 1000), sample(60_000)];
  expect(runs([a, b, c])).toEqual([[a, b], [c]]);
  expect(runs([])).toEqual([]);
});
