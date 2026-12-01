import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { automationScopeValidator } from "./automationScopes";
import {
  taskImageOperationalCategoryValidator,
  taskImageOperationalCodeValidator,
} from "./taskImageOperationalValues";

export default defineSchema({
  mobileReleaseControl: defineTable({
    key: v.literal("mobile"),
    latestVersion: v.string(),
    supportedRuntime: v.string(),
    supportedFingerprint: v.string(),
    minimumRuntime: v.optional(v.string()),
    revision: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  mobileReleaseAttempts: defineTable({
    version: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("staged"),
      v.literal("published"),
      v.literal("failed"),
    ),
    delivery: v.union(
      v.literal("ota"),
      v.literal("native"),
      v.literal("rollback"),
    ),
    sourceSha: v.string(),
    sourceRef: v.string(),
    title: v.string(),
    releaseNotes: v.string(),
    pullRequests: v.array(v.number()),
    nativeRuntime: v.string(),
    nativeFingerprint: v.string(),
    easUpdateId: v.optional(v.string()),
    easBranch: v.optional(v.string()),
    githubTag: v.optional(v.string()),
    artifactUrl: v.optional(v.string()),
    checksumUrl: v.optional(v.string()),
    rollbackOfVersion: v.optional(v.string()),
    restoresVersion: v.optional(v.string()),
    failureReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    stagedAt: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
    failedAt: v.optional(v.number()),
  })
    .index("by_version", ["version"])
    .index("by_source_sha", ["sourceSha"])
    .index("by_source_status", ["sourceSha", "status"])
    .index("by_runtime_status", ["nativeRuntime", "status"])
    .index("by_status", ["status"])
    .index("by_published_at", ["publishedAt"])
    .index("by_status_published_at", ["status", "publishedAt"]),
  mobileReleaseOperations: defineTable({
    operation: v.union(
      v.literal("set_minimum_runtime"),
      v.literal("rollback"),
      v.literal("reconcile"),
    ),
    target: v.string(),
    reason: v.string(),
    metadataJson: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_created_at", ["createdAt"]),
  goals: defineTable({
    clientId: v.string(),
    text: v.string(),
    description: v.optional(v.string()),
    deadline: v.optional(v.string()),
    priority: v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3"))),
    /** Set when the goal is settled (marked done); absent on open and legacy goals. */
    completedAt: v.optional(v.number()),
    ownerTokenIdentifier: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_client_id", ["ownerTokenIdentifier", "clientId"]),
  goalLinks: defineTable({
    taskId: v.string(),
    goalClientId: v.string(),
    ownerTokenIdentifier: v.string(),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_task", ["ownerTokenIdentifier", "taskId"])
    .index("by_owner_goal", ["ownerTokenIdentifier", "goalClientId"]),
  goalProgress: defineTable({
    ownerTokenIdentifier: v.string(), goalClientId: v.string(), total: v.number(), done: v.number(),
  }).index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_goal", ["ownerTokenIdentifier", "goalClientId"]),
  goalProgressContributions: defineTable({
    ownerTokenIdentifier: v.string(), taskId: v.string(), goalClientId: v.string(), done: v.boolean(),
  }).index("by_owner_task", ["ownerTokenIdentifier", "taskId"]),
  goalProgressBackfills: defineTable({
    ownerTokenIdentifier: v.string(), ready: v.boolean(), cursor: v.union(v.string(), v.null()),
  }).index("by_owner", ["ownerTokenIdentifier"]),
  watchTasks: defineTable({
    ownerTokenIdentifier: v.string(), taskId: v.string(), title: v.string(),
    status: v.union(v.literal("inbox"),v.literal("scheduled"),v.literal("completed")),
    deadline: v.optional(v.string()), time: v.optional(v.string()), completedAt: v.optional(v.number()),
    priority: v.optional(v.union(v.literal("p1"),v.literal("p2"),v.literal("p3"))),
    description: v.optional(v.string()), tags: v.optional(v.array(v.string())), estimatedMinutes: v.optional(v.number()),
    goalId: v.optional(v.string()),
  }).index("by_owner_task", ["ownerTokenIdentifier", "taskId"])
    // `status` lets the watcher subscribe to inbox and timeline rows as separate
    // index ranges, so a write to one part does not re-read the other.
    .index("by_owner_completion_status", ["ownerTokenIdentifier", "completedAt", "status"]),
  watchBackfills: defineTable({
    ownerTokenIdentifier: v.string(), ready: v.boolean(), cursor: v.union(v.string(), v.null()),
  }).index("by_owner", ["ownerTokenIdentifier"]),
  overdueReflowOperations: defineTable({
    ownerTokenIdentifier: v.string(),
    operationId: v.string(),
    status: v.union(v.literal("applied"), v.literal("undone")),
    appliedAt: v.number(),
    undoneAt: v.optional(v.number()),
    taskBefore: v.array(
      v.object({
        taskId: v.id("tasks"),
        scheduledDate: v.string(),
        position: v.number(),
      })
    ),
    taskAfter: v.array(
      v.object({
        taskId: v.id("tasks"),
        scheduledDate: v.string(),
        position: v.number(),
      })
    ),
    goalBefore: v.array(
      v.object({
        goalClientId: v.string(),
        deadline: v.optional(v.string()),
      })
    ),
    goalAfter: v.array(
      v.object({
        goalClientId: v.string(),
        deadline: v.optional(v.string()),
      })
    ),
    dateStatesBefore: v.array(
      v.object({
        date: v.string(),
        entries: v.array(
          v.object({
            taskId: v.id("tasks"),
            position: v.number(),
          })
        ),
      })
    ),
    dateStatesAfter: v.array(
      v.object({
        date: v.string(),
        entries: v.array(
          v.object({
            taskId: v.id("tasks"),
            position: v.number(),
          })
        ),
      })
    ),
  })
    .index("by_owner_operation_id", ["ownerTokenIdentifier", "operationId"])
    .index("by_owner_applied_at", ["ownerTokenIdentifier", "appliedAt"]),
  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    image: v.optional(v.string()),
    tokenIdentifier: v.string(),
    legacyDataClaimedAt: v.optional(v.number()),
    /** Cloud sync approval. Absent or false means not approved. The owner
     *  flips it by hand in the Convex dashboard; there is no admin UI. */
    cloudAccess: v.optional(v.boolean()),
    /** First time this user asked for cloud sync from the mobile app. */
    cloudAccessRequestedAt: v.optional(v.number()),
  }).index("by_token", ["tokenIdentifier"]),
  automationCredentials: defineTable({
    ownerTokenIdentifier: v.string(),
    label: v.string(),
    credentialHash: v.string(),
    credentialPreview: v.string(),
    scopes: v.array(automationScopeValidator),
    status: v.union(v.literal("active"), v.literal("revoked")),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_label", ["ownerTokenIdentifier", "label"])
    .index("by_owner_status", ["ownerTokenIdentifier", "status"])
    .index("by_credential_hash", ["credentialHash"]),
  automationBootstrapTokens: defineTable({
    ownerTokenIdentifier: v.string(),
    label: v.string(),
    tokenHash: v.string(),
    scopes: v.array(automationScopeValidator),
    status: v.union(v.literal("active"), v.literal("used"), v.literal("expired"), v.literal("revoked")),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    usedAt: v.optional(v.number()),
    exchangedCredentialId: v.optional(v.id("automationCredentials")),
    revokedAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_status", ["ownerTokenIdentifier", "status"])
    .index("by_token_hash", ["tokenHash"]),
  automationAuditEvents: defineTable({
    ownerTokenIdentifier: v.string(),
    credentialId: v.optional(v.id("automationCredentials")),
    bootstrapTokenId: v.optional(v.id("automationBootstrapTokens")),
    eventType: v.union(
      v.literal("bootstrap_issued"),
      v.literal("bootstrap_exchanged"),
      v.literal("credential_revoked"),
      v.literal("credential_updated"),
      v.literal("credential_deleted"),
      v.literal("credential_used")
    ),
    metadataJson: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_owner_created_at", ["ownerTokenIdentifier", "createdAt"])
    .index("by_credential_created_at", ["credentialId", "createdAt"]),
  automationIdempotencyKeys: defineTable({
    ownerTokenIdentifier: v.string(),
    key: v.string(),
    operation: v.string(),
    requestJson: v.string(),
    responseJson: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_owner_key", ["ownerTokenIdentifier", "key"])
    .index("by_expires_at", ["expiresAt"]),
  automationOperations: defineTable({
    ownerTokenIdentifier: v.string(),
    operationId: v.string(),
    operationGroupId: v.optional(v.string()),
    operation: v.string(),
    status: v.union(v.literal("applied"), v.literal("undone")),
    targetType: v.optional(v.string()),
    targetId: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    beforeJson: v.string(),
    afterJson: v.string(),
    undoExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    undoneAt: v.optional(v.number()),
  })
    .index("by_owner_operation_id", ["ownerTokenIdentifier", "operationId"])
    .index("by_owner_created_at", ["ownerTokenIdentifier", "createdAt"])
    .index("by_owner_group_created_at", ["ownerTokenIdentifier", "operationGroupId", "createdAt"]),
  /** Maps a local-mode document to the cloud document its upload created,
   *  so a retried or resumed upload never creates it twice. */
  localImports: defineTable({
    ownerTokenIdentifier: v.string(),
    localId: v.string(),
    cloudId: v.string(),
  }).index("by_owner_local", ["ownerTokenIdentifier", "localId"]),
  tasks: defineTable({
    title: v.string(),
    description: v.optional(v.string()),
    // Legacy fields are cleared for native tasks during the deadline-model cutover.
    // Gmail/Calendar integration tasks may still retain them until those
    // integrations move to the same canonical deadline/timestamp model.
    type: v.optional(v.union(v.literal("open"), v.literal("deadline"))),
    scheduledDate: v.optional(v.string()),
    deadline: v.optional(v.string()),
    scheduledAt: v.optional(v.number()),
    /** Time-of-day for timed Tasks, in "HH:MM" 24-hour format. Only valid when
     *  `deadline` is present. Inbox Tasks (no deadline) must not carry a time. */
    time: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    position: v.number(),
    status: v.optional(
      v.union(
        v.literal("inbox"),
        v.literal("scheduled"),
        v.literal("completed"),
        v.literal("cancelled")
      )
    ),
    source: v.optional(
      v.union(
        v.literal("manual"),
        v.literal("ai-agent"),
        v.literal("gmail"),
        v.literal("gcal")
      )
    ),
    estimatedMinutes: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
    priority: v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3"))),
    createdBy: v.string(),
    ownerTokenIdentifier: v.optional(v.string()),
    imageCollectionRevision: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** Set when a task is soft-deleted. A scheduled cron purges these after a
     *  30-minute grace window so the user can undo. */
    cancelledAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_cancelled_at", ["cancelledAt"])
    .index("by_owner_title", ["ownerTokenIdentifier", "title"])
    .index("by_status", ["status"])
    .index("by_owner_status", ["ownerTokenIdentifier", "status"])
    .index("by_owner_status_date_position", ["ownerTokenIdentifier", "status", "scheduledDate", "position"])
    .index("by_owner_status_position", ["ownerTokenIdentifier", "status", "position"])
    .index("by_owner_deadline_position", ["ownerTokenIdentifier", "deadline", "position"])
    // Existing timestamps keep this range current across complete/reopen/undo/import.
    .index("by_owner_active_deadline", ["ownerTokenIdentifier", "completedAt", "cancelledAt", "deadline", "position"])
    .index("by_owner_active_legacy_date", ["ownerTokenIdentifier", "completedAt", "cancelledAt", "deadline", "scheduledDate"])
    .index("by_owner_legacy_completed", ["ownerTokenIdentifier", "status", "completedAt"])
    .index("by_owner_legacy_cancelled", ["ownerTokenIdentifier", "status", "cancelledAt"])
    .index("by_owner_completed_at", ["ownerTokenIdentifier", "completedAt"])
    .index("by_owner_cancelled_at", ["ownerTokenIdentifier", "cancelledAt"])
    .index("by_owner_position", ["ownerTokenIdentifier", "position"]),
  taskImageUploads: defineTable({
    uploadId: v.string(),
    ownerTokenIdentifier: v.string(),
    state: v.union(
      v.literal("staged"),
      v.literal("claimed"),
      v.literal("uploading"),
      v.literal("verifying"),
      v.literal("ready"),
      v.literal("failed")
    ),
    safeFailureCode: v.optional(v.string()),
    encodingClass: v.union(v.literal("jpeg"), v.literal("png")),
    width: v.number(),
    height: v.number(),
    bytes: v.number(),
    variantSet: v.literal("task-image-v1"),
    policyHash: v.string(),
    taskImageId: v.optional(v.id("taskImages")),
    providerPublicId: v.optional(v.string()),
    providerVersion: v.optional(v.number()),
    providerAttempt: v.number(),
    grantRequestKey: v.optional(v.string()),
    grantIssuedAt: v.optional(v.number()),
    claimedAt: v.optional(v.number()),
    verificationStartedAt: v.optional(v.number()),
    providerReconciledAt: v.optional(v.number()),
    pendingEager: v.optional(v.object({
      version: v.optional(v.number()),
      eager: v.array(v.object({ transformation: v.string(), format: v.string(), width: v.number(), height: v.number(), bytes: v.number() })),
    })),
    sealedAt: v.optional(v.number()),
    master: v.optional(
      v.object({
        format: v.union(v.literal("jpg"), v.literal("png")),
        width: v.number(),
        height: v.number(),
        bytes: v.number(),
      })
    ),
    variants: v.optional(
      v.object({
        card: v.object({
          format: v.literal("webp"),
          width: v.number(),
          height: v.number(),
          bytes: v.number(),
        }),
        detail: v.object({
          format: v.literal("webp"),
          width: v.number(),
          height: v.number(),
          bytes: v.number(),
        }),
      })
    ),
    verifiedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner_upload_id", ["ownerTokenIdentifier", "uploadId"])
    .index("by_owner_state", ["ownerTokenIdentifier", "state"])
    .index("by_state_updated_at", ["state", "updatedAt"])
    .index("by_provider_public_id", ["providerPublicId"]),
  taskImages: defineTable({
    ownerTokenIdentifier: v.string(),
    taskId: v.id("tasks"),
    uploadRecordId: v.optional(v.id("taskImageUploads")),
    position: v.number(),
    caption: v.optional(v.string()),
    removedAt: v.optional(v.number()),
    recoverableUntil: v.optional(v.number()),
    previousPosition: v.optional(v.number()),
    state: v.union(
      v.literal("pending"),
      v.literal("uploading"),
      v.literal("verifying"),
      v.literal("ready"),
      v.literal("failed")
    ),
    safeFailureCode: v.optional(v.string()),
    failureRetryable: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner_task", ["ownerTokenIdentifier", "taskId"])
    .index("by_task_position", ["taskId", "position"])
    .index("by_recoverable_until", ["recoverableUntil"])
    .index("by_upload", ["uploadRecordId"]),
  taskImageCleanupTombstones: defineTable({
    ownerTokenIdentifier: v.string(),
    taskId: v.optional(v.id("tasks")),
    taskImageId: v.optional(v.id("taskImages")),
    uploadRecordId: v.id("taskImageUploads"),
    providerPublicId: v.optional(v.string()),
    providerVersion: v.optional(v.number()),
    state: v.union(v.literal("pending"), v.literal("retry")),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    lastFailureCode: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_upload_record", ["uploadRecordId"])
    .index("by_due", ["state", "nextAttemptAt"])
    .index("by_task", ["taskId"])
    .index("by_owner", ["ownerTokenIdentifier"]),
  taskImageProviderState: defineTable({
    key: v.literal("cloudinary"),
    pooledPercentage: v.optional(v.number()),
    transformations: v.optional(v.number()),
    storageBytes: v.optional(v.number()),
    bandwidthBytes: v.optional(v.number()),
    usageObservedAt: v.optional(v.number()),
    grantsBlocked: v.boolean(),
    lastRefreshAttemptAt: v.number(),
    lastRefreshSucceededAt: v.optional(v.number()),
    lastRefreshFailureCode: v.optional(v.literal("provider_usage_unavailable")),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  taskImageOperationalCounters: defineTable({
    key: v.string(),
    category: taskImageOperationalCategoryValidator,
    code: taskImageOperationalCodeValidator,
    count: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  integrations: defineTable({
    provider: v.union(v.literal("google_calendar"), v.literal("gmail")),
    status: v.union(
      v.literal("connected"),
      v.literal("disconnected"),
      v.literal("error")
    ),
    syncEnabled: v.boolean(),
    accountEmail: v.optional(v.string()),
    tokenExpiresAt: v.optional(v.number()),
    lastSyncedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    ownerTokenIdentifier: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_provider", ["provider"])
    .index("by_owner_provider", ["ownerTokenIdentifier", "provider"]),
  /** A Google account linked as an import source. Independent of the Google
   *  account used to sign in to Pravah; an owner may link any number. */
  googleAccounts: defineTable({
    ownerTokenIdentifier: v.string(),
    /** Stable Google account id (`sub` claim). */
    googleSub: v.string(),
    email: v.string(),
    /** AES-GCM encrypted refresh token, `v1:<iv>:<ciphertext>`. Cleared when
     *  Google rejects it so the account reads as needing reconnect. */
    encRefreshToken: v.optional(v.string()),
    grantedScopes: v.array(v.string()),
    status: v.union(v.literal("active"), v.literal("needs_reconnect")),
    /** Calendars to read for imports. Defaults to the primary calendar. */
    calendarIds: v.array(v.string()),
    lastCalendarImportAt: v.optional(v.number()),
    lastGmailScanAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerTokenIdentifier"])
    .index("by_owner_sub", ["ownerTokenIdentifier", "googleSub"]),
  /** Single-use OAuth `state` for linking a Google account. The callback has
   *  no Pravah session, so the hashed state is what binds it to an owner. */
  googleLinkSessions: defineTable({
    ownerTokenIdentifier: v.string(),
    stateHash: v.string(),
    codeVerifier: v.string(),
    requestedScopes: v.array(v.string()),
    returnTo: v.union(v.literal("mobile"), v.literal("web")),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_state_hash", ["stateHash"])
    .index("by_owner", ["ownerTokenIdentifier"]),
  /** What happened to each external item offered for import: imported into a
   *  task, or dismissed in a preview. Dedupes later previews and confirms. */
  importLedger: defineTable({
    ownerTokenIdentifier: v.string(),
    provider: v.union(v.literal("google_calendar"), v.literal("gmail")),
    googleAccountId: v.id("googleAccounts"),
    externalKey: v.string(),
    groupKey: v.optional(v.string()),
    decision: v.union(v.literal("imported"), v.literal("dismissed")),
    taskId: v.optional(v.id("tasks")),
    externalUpdatedAt: v.optional(v.string()),
    decidedAt: v.number(),
  })
    .index("by_owner_provider_key", ["ownerTokenIdentifier", "provider", "externalKey"])
    .index("by_owner_task", ["ownerTokenIdentifier", "taskId"]),
  syncCursors: defineTable({
    provider: v.union(v.literal("google_calendar"), v.literal("gmail")),
    cursor: v.string(),
    ownerTokenIdentifier: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_provider", ["provider"])
    .index("by_owner_provider", ["ownerTokenIdentifier", "provider"]),
  externalTaskMappings: defineTable({
    provider: v.union(v.literal("google_calendar"), v.literal("gmail")),
    externalId: v.string(),
    taskId: v.id("tasks"),
    externalUpdatedAt: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    isDeleted: v.boolean(),
    ownerTokenIdentifier: v.optional(v.string()),
    lastSyncedAt: v.number(),
  })
    .index("by_provider_external_id", ["provider", "externalId"])
    .index("by_task_id", ["taskId"])
    .index("by_owner_provider_external_id", ["ownerTokenIdentifier", "provider", "externalId"]),
  reviewQueue: defineTable({
    provider: v.union(v.literal("gmail"), v.literal("google_calendar")),
    sourceType: v.union(v.literal("gmail_candidate")),
    externalId: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    scheduledDate: v.optional(v.string()),
    deadline: v.optional(v.string()),
    estimatedMinutes: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected")),
    rejectionReason: v.optional(v.string()),
    payloadJson: v.optional(v.string()),
    ownerTokenIdentifier: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    reviewedAt: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_provider_external_id", ["provider", "externalId"])
    .index("by_owner_status", ["ownerTokenIdentifier", "status"])
    .index("by_owner_provider_external_id", ["ownerTokenIdentifier", "provider", "externalId"])
    .index("by_owner_provider_status_deadline", ["ownerTokenIdentifier", "provider", "status", "deadline"]),
  syncRuns: defineTable({
    provider: v.union(v.literal("google_calendar"), v.literal("gmail")),
    direction: v.union(v.literal("import")),
    status: v.union(v.literal("running"), v.literal("success"), v.literal("failed")),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    importedCount: v.number(),
    updatedCount: v.number(),
    skippedCount: v.number(),
    errorMessage: v.optional(v.string()),
    ownerTokenIdentifier: v.optional(v.string()),
  })
    .index("by_provider_started_at", ["provider", "startedAt"])
    .index("by_status", ["status"])
    .index("by_owner_provider_started_at", ["ownerTokenIdentifier", "provider", "startedAt"])
    .index("by_owner_status", ["ownerTokenIdentifier", "status"]),
});
