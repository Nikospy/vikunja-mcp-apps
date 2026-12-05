import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import { fail, ok } from "../respond.js";
import { guard, hexColorSchema, idSchema, labelView } from "./helpers.js";

export function registerLabelTools(server: McpServer, ctx: ToolContext): void {
  const { client } = ctx;

  server.registerTool(
    "vikunja_manage_label",
    {
      title: "Manage label",
      description: `Create, rename/recolor or delete a label.
Call this when vikunja_create_task or vikunja_update_task warns that a label name did not resolve.
create needs title (returns the existing label if one with that name already exists); update and delete need id.
Deleting a label removes it from every task that carried it; the tasks themselves stay.`,
      inputSchema: z.object({
        action: z.enum(["create", "update", "delete"]).describe("What to do. create needs title; update and delete need id."),
        id: idSchema.optional().describe("Label id. Required for update and delete."),
        title: z.string().min(1).max(250).optional().describe("Label title. Required for create."),
        description: z.string().max(5000).optional().describe("Label description."),
        color: hexColorSchema.optional().describe('Hex color, e.g. "#4287f5".'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ action, id, title, description, color }) =>
      guard(
        "vikunja_manage_label",
        {
          403: ["Only the label's creator can edit or delete it; this one belongs to someone else."],
          404: ["No label with that id. List labels with vikunja_workspace_metadata (include=[\"labels\"])."],
        },
        async () => {
          if (action === "create") {
            if (!title) return fail("create needs a title.", ["Call again with action=create and title=<label name>."]);
            const existing = (await client.getLabels(false)).find(
              (l) => l.title.trim().toLowerCase() === title.trim().toLowerCase(),
            );
            if (existing) {
              return ok({ ...labelView(existing), already_existed: true }, [
                `A label named "${existing.title}" already exists (id ${existing.id}); nothing was created.`,
                "Pass its name in labels of vikunja_create_task or vikunja_update_task.",
              ]);
            }
            const label = await client.createLabel({ title, description, color });
            return ok(labelView(label), [
              `Label "${label.title}" (id ${label.id}) can now be passed by name in labels of vikunja_create_task or vikunja_update_task.`,
            ]);
          }

          if (id === undefined) {
            return fail(`${action} needs the label id.`, ["Find ids with vikunja_workspace_metadata (include=[\"labels\"])."]);
          }

          if (action === "update") {
            if (title === undefined && description === undefined && color === undefined) {
              return fail("Nothing to update: pass title, description or color.");
            }
            const label = await client.updateLabel(id, { title, description, color });
            return ok(labelView(label), ["Tasks already carrying this label pick up the change automatically."]);
          }

          await client.deleteLabel(id);
          return ok({ id, deleted: true }, [
            "The label was removed from every task that carried it. The tasks themselves are untouched.",
          ]);
        },
      ),
  );
}
