import { Queue } from "bullmq";

export const BUILD_QUEUE = "builds";

export interface BuildJob {
  deploymentId: string;
}

export function createBuildQueue(redisUrl: string) {
  const queue = new Queue<BuildJob>(BUILD_QUEUE, {
    // Fail straight away when Redis is down instead of holding the request open.
    connection: { url: redisUrl, enableOfflineQueue: false },
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  queue.on("error", (error) => console.error("build queue:", error.message));
  return queue;
}

/** Safe to repeat: the deployment id is the job id, so a queued job is never duplicated. */
export async function enqueueBuild(queue: Queue<BuildJob>, deploymentId: string) {
  await queue.add("build", { deploymentId }, { jobId: deploymentId });
}
