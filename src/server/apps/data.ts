/** Lookups shared by the view builders: projects, labels, sprints and the card context. */
import type { SprintInfo } from "../../shared/views.js";
import type { ToolContext } from "../context.js";
import type { CardContext } from "../domain/cards.js";
import { listSprints } from "../domain/sprints.js";
import type { VLabel, VProject } from "../vikunja/types.js";

export interface Base {
  projects: VProject[];
  projectMap: Map<number, VProject>;
  labels: VLabel[];
  sprints: SprintInfo[];
  cardCtx: CardContext;
  vikunjaUrl: string;
}

export async function loadBase(ctx: ToolContext): Promise<Base> {
  const [projects, labels, vikunjaUrl] = await Promise.all([
    ctx.client.getProjects(),
    ctx.client.getLabels(),
    ctx.client.frontendUrl(),
  ]);
  const sprints = listSprints(labels, ctx.config.timezone);
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  return {
    projects,
    projectMap,
    labels,
    sprints,
    vikunjaUrl,
    cardCtx: { vikunjaUrl, projects: projectMap, sprintLabelIds: new Set(sprints.map((s) => s.id)) },
  };
}

/** Saved filters show up as projects with negative ids; they have no kanban view of their own. */
export function realProjects(projects: VProject[]): VProject[] {
  return projects.filter((p) => p.id > 0 && !p.is_archived);
}

/** Project by id or name (exact, then prefix, then substring; case-insensitive). */
export function resolveProject(projects: VProject[], ref: number | string): VProject | undefined {
  if (typeof ref === "number" || /^-?\d+$/.test(String(ref))) return projects.find((p) => p.id === Number(ref));
  const name = String(ref).toLowerCase().trim();
  return (
    projects.find((p) => p.title.toLowerCase() === name) ??
    projects.find((p) => p.title.toLowerCase().startsWith(name)) ??
    projects.find((p) => p.title.toLowerCase().includes(name))
  );
}

/** Ids of a project and all its descendants. */
export function projectTree(projects: VProject[], rootId: number): Set<number> {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of projects) {
      if (p.parent_project_id && ids.has(p.parent_project_id) && !ids.has(p.id)) {
        ids.add(p.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function projectNames(projects: VProject[], limit = 15): string {
  const names = realProjects(projects).map((p) => `${p.title} (${p.id})`);
  return names.slice(0, limit).join(", ") + (names.length > limit ? ", …" : "");
}
