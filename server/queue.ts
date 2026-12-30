import {
  addAuditLog,
  createProcessingJob,
  getDocumentById,
  getJobById,
  getSettings,
  listIncompleteJobs,
  updateDocument,
  updateProcessingJob,
} from './db';
import { NON_RETRYABLE_ERROR_CODES, processDocumentPipeline } from './pipeline';
import type { ProcessingJobRecord, UserRole } from '../src/lib/types';

interface QueuedTask {
  jobId: string;
  documentId: string;
  actor: string;
  role: UserRole;
}

const JOB_TIMEOUT_MS = 5 * 60_000;
const pendingQueue: QueuedTask[] = [];
const queuedOrActiveJobIds = new Set<string>();
let activeWorkers = 0;

export function enqueueDocumentJob(
  documentId: string,
  actor = 'Reviewer',
  role: UserRole = 'admin'
): ProcessingJobRecord {
  const settings = getSettings();
  const job = createProcessingJob(documentId, settings.max_retries);
  updateDocument(documentId, {
    status: 'queued',
    error_message: null,
  });

  if (!queuedOrActiveJobIds.has(job.id)) {
    queuedOrActiveJobIds.add(job.id);
    pendingQueue.push({ jobId: job.id, documentId, actor, role });
  }
  drainQueue();
  return job;
}

/**
 * Re-queues interrupted queued/running jobs persisted in SQLite after a server restart.
 * Jobs that have already reached max_attempts are marked failed with an explicit restart note.
 */
export function recoverIncompleteJobs(): { recovered: number; exhausted: number } {
  const incomplete = listIncompleteJobs();
  let recovered = 0;
  let exhausted = 0;

  for (const job of incomplete) {
    if (queuedOrActiveJobIds.has(job.id)) continue;

    if (job.attempts >= Math.max(1, job.max_attempts)) {
      const msg = 'Job was interrupted by a server restart after exhausting max retry attempts.';
      updateProcessingJob(job.id, {
        status: 'failed',
        stage: 'Interrupted (max retries reached)',
        error_message: msg,
        completed_at: new Date().toISOString(),
      });
      updateDocument(job.document_id, {
        status: 'failed',
        error_message: msg,
      });
      addAuditLog('job.recovery_exhausted', 'document', job.document_id, 'System', 'admin', {
        job_id: job.id,
        attempts: job.attempts,
      });
      exhausted++;
      continue;
    }

    updateProcessingJob(job.id, {
      status: 'queued',
      stage: 'Recovered after server restart — queued',
      error_message: null,
    });
    updateDocument(job.document_id, {
      status: 'queued',
      error_message: null,
    });
    queuedOrActiveJobIds.add(job.id);
    pendingQueue.push({
      jobId: job.id,
      documentId: job.document_id,
      actor: 'Restart Recovery',
      role: 'admin',
    });
    addAuditLog('job.recovered', 'document', job.document_id, 'System', 'admin', {
      job_id: job.id,
      prior_status: job.status,
      attempts: job.attempts,
    });
    recovered++;
  }

  if (recovered > 0) {
    drainQueue();
  }
  return { recovered, exhausted };
}

export function getQueueStats(): { pending: number; active: number } {
  return { pending: pendingQueue.length, active: activeWorkers };
}

function drainQueue(): void {
  const maxConcurrency = Math.max(1, Math.min(getSettings().worker_concurrency, 6));
  while (activeWorkers < maxConcurrency && pendingQueue.length > 0) {
    const task = pendingQueue.shift();
    if (!task) break;
    activeWorkers++;
    void executeTask(task).finally(() => {
      activeWorkers--;
      queuedOrActiveJobIds.delete(task.jobId);
      drainQueue();
    });
  }
}

async function executeTask(task: QueuedTask): Promise<void> {
  const job = getJobById(task.jobId);
  if (!job) return;

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const attempt = job.attempts + 1;

  updateProcessingJob(task.jobId, {
    status: 'running',
    stage: 'Starting worker',
    progress: 5,
    attempts: attempt,
    started_at: startedAt,
    error_message: null,
  });

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      processDocumentPipeline(task.documentId, task.actor, task.role, ({ stage, progress }) => {
        updateProcessingJob(task.jobId, { stage, progress });
      }),
      new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Processing job exceeded maximum runtime (${Math.round(JOB_TIMEOUT_MS / 60_000)}m).`));
        }, JOB_TIMEOUT_MS);
      }),
    ]);

    updateProcessingJob(task.jobId, {
      status: 'completed',
      stage: 'Completed',
      progress: 100,
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - t0,
      error_message: null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const doc = getDocumentById(task.documentId);
    const nonRetryable = Boolean(doc?.error_code && NON_RETRYABLE_ERROR_CODES.has(doc.error_code));

    updateProcessingJob(task.jobId, {
      status: 'failed',
      stage: nonRetryable ? 'Rejected (integrity/format check)' : 'Failed',
      error_message: message,
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - t0,
    });

    if (doc) {
      updateDocument(task.documentId, {
        status: 'failed',
        error_message: message,
        retry_count: doc.retry_count + (nonRetryable ? 0 : 1),
        processing_time_ms: Date.now() - t0,
      });
    }

    addAuditLog('job.failed', 'document', task.documentId, task.actor, task.role, {
      job_id: task.jobId,
      attempt,
      error_code: doc?.error_code ?? null,
      error: message,
    });
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
