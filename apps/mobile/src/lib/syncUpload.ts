import type {
  ImportedGoal,
  ImportedGoalLink,
  ImportedTask,
  LocalWorkspaceExport,
} from "../store/local/localUploadOverrides";

/** Mirrors `IMPORT_LIMITS` in convex/localImport.ts. */
export const UPLOAD_BATCH = { goals: 100, tasks: 50, goalLinks: 100 } as const;

export type ImportBatch = { goals: ImportedGoal[]; tasks: ImportedTask[]; goalLinks: ImportedGoalLink[] };

export type ImportBatchResult = { taskIds: Array<{ localId: string; cloudId: string }> };

export type UploadProgress = { done: number; total: number };

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

/** The batches for one workspace, in the order the server needs them:
 *  goals, then tasks, then the links that name both. */
export function planUpload(workspace: LocalWorkspaceExport): ImportBatch[] {
  return [
    ...chunks(workspace.goals, UPLOAD_BATCH.goals).map((goals) => ({ goals, tasks: [], goalLinks: [] })),
    ...chunks(workspace.tasks, UPLOAD_BATCH.tasks).map((tasks) => ({ goals: [], tasks, goalLinks: [] })),
    ...chunks(workspace.goalLinks, UPLOAD_BATCH.goalLinks).map((goalLinks) => ({ goals: [], tasks: [], goalLinks })),
  ];
}

/**
 * Sends a workspace to the cloud, batch by batch. Every batch is idempotent
 * on the server, so after a failure the caller runs the whole upload again
 * and the batches already sent change nothing. Returns each task's cloud id.
 */
export async function uploadWorkspace(
  workspace: LocalWorkspaceExport,
  importBatch: (batch: ImportBatch) => Promise<ImportBatchResult>,
  onProgress: (progress: UploadProgress) => void = () => undefined,
): Promise<Map<string, string>> {
  const batches = planUpload(workspace);
  const total = workspace.goals.length + workspace.tasks.length + workspace.goalLinks.length;
  const cloudIds = new Map<string, string>();
  let done = 0;
  onProgress({ done, total });
  for (const batch of batches) {
    const result = await importBatch(batch);
    for (const { localId, cloudId } of result.taskIds) cloudIds.set(localId, cloudId);
    done += batch.goals.length + batch.tasks.length + batch.goalLinks.length;
    onProgress({ done, total });
  }
  const missing = workspace.tasks.filter((task) => !cloudIds.has(task.localId));
  if (missing.length > 0) throw new Error(`${missing.length} tasks did not upload`);
  return cloudIds;
}
