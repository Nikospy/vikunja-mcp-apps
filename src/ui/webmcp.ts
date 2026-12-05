/**
 * Tools the open view offers to the model (MCP Apps "app tools"). ext-apps 2.1 mirrors them into
 * WebMCP (document.modelContext) when the page provides it, so browser agents can drive the view
 * the same way. They act on what the user sees: filter, highlight, select, read the selection.
 */
import type { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import type { AnyView } from "../shared/views";
import { allCards, findCard } from "./lib/model";
import type { Store } from "./store";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

export function registerViewTools(app: App, get: () => { store: Store | null; view: AnyView | null }) {
  const cardsLine = (view: AnyView, ids: number[]) =>
    ids
      .map((id) => findCard(view, id))
      .filter(Boolean)
      .map((c) => `#${c!.id} ${c!.title} [${c!.projectTitle}]${c!.done ? " (done)" : ""}`)
      .join("\n");

  app.registerTool(
    "view_filter",
    {
      title: "Filter the open view",
      description: "Show only tasks whose title, project, identifier or labels contain the text. Empty text clears the filter.",
      inputSchema: z.object({ text: z.string() }),
    },
    async ({ text: q }) => {
      const { store, view } = get();
      if (!store || !view) return text("The view is not ready yet.");
      store.setQuery(q);
      const n = allCards(view).filter((c) => !q || `${c.title} ${c.projectTitle} ${c.identifier} ${c.labels.map((l) => l.title).join(" ")}`.toLowerCase().includes(q.toLowerCase())).length;
      return text(q ? `Filtered to ${n} tasks matching "${q}".` : "Filter cleared.");
    },
  );

  app.registerTool(
    "view_highlight_tasks",
    {
      title: "Highlight tasks in the open view",
      description: "Visually mark tasks (e.g. the ones you are talking about). An empty list clears highlights.",
      inputSchema: z.object({ task_ids: z.array(z.number().int()) }),
    },
    async ({ task_ids }) => {
      const { store, view } = get();
      if (!store || !view) return text("The view is not ready yet.");
      store.setHighlight(task_ids);
      const found = task_ids.filter((id) => findCard(view, id));
      return text(found.length ? `Highlighted ${found.length} of ${task_ids.length} tasks.` : "None of these tasks are in the open view.");
    },
  );

  app.registerTool(
    "view_open_task",
    {
      title: "Open a task's details in the view",
      description: "Open the side panel for one task so the user can see and edit it.",
      inputSchema: z.object({ task_id: z.number().int() }),
    },
    async ({ task_id }) => {
      const { store, view } = get();
      if (!store || !view) return text("The view is not ready yet.");
      if (!findCard(view, task_id)) return text(`Task #${task_id} is not in the open view.`);
      store.select(task_id);
      return text(`Opened #${task_id}.`);
    },
  );

  app.registerTool(
    "view_get_state",
    {
      title: "Read what the user sees",
      description: "Returns the open view, the active filter, the selected task and highlighted tasks.",
      inputSchema: z.object({}),
    },
    async () => {
      const { store, view } = get();
      if (!store || !view) return text("The view is not ready yet.");
      const lines = [
        `View: ${view.view}${"title" in view ? ` "${view.title}"` : ""}, ${allCards(view).length} tasks loaded.`,
        `Filter: ${store.query || "(none)"}`,
        `Selected: ${store.selectedId !== null ? cardsLine(view, [store.selectedId]) : "(none)"}`,
        `Highlighted: ${store.highlight.size ? cardsLine(view, [...store.highlight]) : "(none)"}`,
      ];
      return text(lines.join("\n"));
    },
  );

  app.registerTool(
    "view_refresh",
    {
      title: "Reload the open view",
      description: "Reload the view's data from Vikunja, e.g. after you changed tasks with other tools.",
      inputSchema: z.object({}),
    },
    async () => {
      const { store } = get();
      if (!store) return text("The view is not ready yet.");
      await store.refresh();
      return text("Reloaded.");
    },
  );
}
