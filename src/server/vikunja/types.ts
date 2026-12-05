/** Shapes returned by the Vikunja /api/v2 endpoints this server uses (only the fields we read). */

export interface VUser {
  id: number;
  username: string;
  name?: string;
}

export interface VLabel {
  id: number;
  title: string;
  description?: string;
  hex_color?: string;
}

export interface VProjectView {
  id: number;
  title: string;
  project_id: number;
  view_kind: "list" | "gantt" | "table" | "kanban";
  bucket_configuration_mode?: "none" | "manual" | "filter";
  default_bucket_id?: number;
  done_bucket_id?: number;
  position?: number;
}

export interface VProject {
  id: number;
  title: string;
  description?: string;
  identifier?: string;
  hex_color?: string;
  parent_project_id?: number;
  is_archived?: boolean;
  is_favorite?: boolean;
  position?: number;
  views?: VProjectView[];
}

export interface VBucket {
  id: number;
  title: string;
  project_view_id: number;
  limit: number;
  count?: number;
  position: number;
  tasks?: VTask[] | null;
}

export interface VReminder {
  reminder?: string;
  relative_period?: number;
  relative_to?: "due_date" | "start_date" | "end_date";
}

export interface VTask {
  id: number;
  title: string;
  description?: string;
  project_id: number;
  done: boolean;
  done_at?: string;
  due_date?: string;
  start_date?: string;
  end_date?: string;
  priority?: number;
  percent_done?: number;
  hex_color?: string;
  identifier?: string;
  index?: number;
  labels?: VLabel[] | null;
  assignees?: VUser[] | null;
  reminders?: VReminder[] | null;
  repeat_after?: number;
  repeat_mode?: number;
  related_tasks?: Record<string, VTask[] | null> | null;
  bucket_id?: number;
  position?: number;
  is_favorite?: boolean;
  created?: string;
  updated?: string;
  created_by?: VUser;
}

export interface VComment {
  id: number;
  comment: string;
  author?: VUser;
  created?: string;
  updated?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}
