import 'dotenv/config';
import '@arch-register/server/nodeSetup';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createDatabase } from '@arch-register/server/db/factory';
import { createLogger } from '@arch-register/server/utils/logger';
import { createJobServer, type JobHandler } from './worker';
import { createStorage } from '@arch-register/server/storage/storage';
import { createExternalContentJobHandler } from '@arch-register/server/domain/external-content/externalContentJobs';
import { createApiSpecificationUrlRefreshJobHandler } from '@arch-register/server/domain/artifact/apiSpecificationJobs';
import { API_SPECIFICATION_URL_REFRESH_JOB_TYPE } from '@arch-register/server/domain/artifact/artifactOperations';
import { createWebhookDeliveryHandler } from '@arch-register/server/domain/webhook/webhookDelivery';
import {
  AUDIT_FANOUT_JOB_TYPE,
  createAuditFanoutJobHandler
} from '@arch-register/server/domain/audit/auditFanoutJob';
import { createAutomationRuleExecutionHandler } from '@arch-register/server/domain/automation/automationRuleExecution';
import { AUTOMATION_RULE_JOB_TYPE } from '@arch-register/server/domain/automation/automationRuleEvaluation';
import { createGovernanceNotificationJobHandler } from '@arch-register/server/domain/governance/governanceNotifications';
import {
  createGovernanceDeadlineScanJobHandler,
  ensureAllGovernanceDeadlineScanSchedules,
  GOVERNANCE_DEADLINE_SCAN_JOB_TYPE
} from '@arch-register/server/domain/governance/governanceDeadlineScanJob';
import { createApplicationGovernanceRegistry } from '@arch-register/server/domain/governance/governanceRegistryFactory';
import { createDocumentMetadataGenerationScanJobHandler } from '@arch-register/server/domain/document/documentMetadataGenerationJob';
import { createTechnologyEolJobHandler } from '@arch-register/server/domain/jobs/technologyEolJob';
import { TECHNOLOGY_EOL_JOB_TYPE } from '@arch-register/server/domain/jobs/technologyEolMapping';
import {
  CURRENCY_RATES_JOB_TYPE,
  createCurrencyRatesJobHandler,
  ensureAllCurrencyRatesSchedules
} from '@arch-register/server/domain/jobs/currencyRateJob';
import {
  createAssessmentRecurrenceJobHandler,
  ASSESSMENT_RECURRENCE_JOB_TYPE
} from '@arch-register/server/domain/project/assessmentRecurrenceJob';
import {
  createSchemaDraftReviewJobHandler,
  SCHEMA_DRAFT_REVIEW_JOB_TYPE
} from '@arch-register/server/domain/schemaDraft/schemaDraftReviewJob';
import {
  createEntityCompletenessJobHandler,
  ENTITY_COMPLETENESS_JOB_TYPE,
  ENTITY_COMPLETENESS_SCAN_JOB_TYPE
} from '@arch-register/server/domain/catalog/entityCompletenessJob';
import {
  createDerivedRecalculationJobHandler,
  DERIVED_RECALC_SCAN_JOB_TYPE
} from '@arch-register/server/domain/derived/derivedRecalculationJob';
import { METADATA_GENERATION_SCAN_JOB_TYPE } from '@arch-register/server/domain/document/aiMetadataGenerationConstants';
import { createEmailDeliveryConfigFromEnv } from '@arch-register/server/domain/notification/emailProviders';
import {
  createNotificationDeliveryJobHandler,
  ensureAllNotificationDeliverySchedules,
  NOTIFICATION_DELIVERY_JOB_TYPE
} from '@arch-register/server/domain/notification/emailDelivery';
import {
  createContentReconciliationJobHandler,
  requireRecoverableStorage,
  ensureAllContentReconciliationSchedules,
  CONTENT_RECONCILIATION_SCAN_JOB_TYPE
} from '@arch-register/server/domain/project/contentReconciliationJob';
import {
  createConformanceScanJobHandler,
  ensureAllConformanceSchedules,
  CONFORMANCE_SCAN_JOB_TYPE
} from '@arch-register/server/domain/conformance/conformanceJob';

const logger = createLogger('job-server');

const positiveInteger = (name: string, fallback: number) => {
  const raw = String(process.env[name] ?? fallback).trim();
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a positive integer`);
  return value;
};

const main = async () => {
  const db = await createDatabase();
  if (db.core.driver === 'sqlite' && process.env['JOB_SERVER_ALLOW_SQLITE'] !== 'true') {
    await db.core.close();
    throw new Error(
      'The job server requires PostgreSQL. Set JOB_SERVER_ALLOW_SQLITE=true only for local single-worker development.'
    );
  }

  const workerId = process.env['JOB_SERVER_ID'] ?? hostname();
  if (workerId.trim().length === 0) throw new Error('JOB_SERVER_ID must not be empty');
  const serverName = process.env['JOB_SERVER_NAME'] ?? hostname();
  if (serverName.trim().length === 0) throw new Error('JOB_SERVER_NAME must not be empty');
  const instanceId = randomUUID();
  const maxConcurrency = positiveInteger('JOB_SERVER_MAX_CONCURRENCY', 2);
  const pollIntervalMs = positiveInteger('JOB_SERVER_POLL_INTERVAL_MS', 1000);
  const leaseDurationMs = positiveInteger('JOB_SERVER_LEASE_DURATION_MS', 30000);
  const heartbeatIntervalMs = positiveInteger('JOB_SERVER_HEARTBEAT_INTERVAL_MS', 5000);
  const serverPingIntervalMs = positiveInteger('JOB_SERVER_PING_INTERVAL_MS', 60000);
  const jobTimeoutMs = positiveInteger('JOB_SERVER_JOB_TIMEOUT_MS', 10 * 60 * 1000);
  const shutdownTimeoutMs = positiveInteger('JOB_SERVER_SHUTDOWN_TIMEOUT_MS', 30 * 1000);
  const handlers = new Map<string, JobHandler>();
  const storage = createStorage();
  await ensureAllNotificationDeliverySchedules(db);
  await ensureAllContentReconciliationSchedules(db);
  await ensureAllConformanceSchedules(db);
  await ensureAllGovernanceDeadlineScanSchedules(db);
  await ensureAllCurrencyRatesSchedules(db);
  const governanceRegistry = createApplicationGovernanceRegistry();
  handlers.set('external-content.refresh', createExternalContentJobHandler(db, storage));
  handlers.set(
    API_SPECIFICATION_URL_REFRESH_JOB_TYPE,
    createApiSpecificationUrlRefreshJobHandler(db)
  );
  handlers.set('webhook.delivery', createWebhookDeliveryHandler(db));
  handlers.set(AUDIT_FANOUT_JOB_TYPE, createAuditFanoutJobHandler(db));
  handlers.set(AUTOMATION_RULE_JOB_TYPE, createAutomationRuleExecutionHandler(db));
  handlers.set('governance.notification', createGovernanceNotificationJobHandler(db));
  handlers.set(
    GOVERNANCE_DEADLINE_SCAN_JOB_TYPE,
    createGovernanceDeadlineScanJobHandler(db, governanceRegistry)
  );
  handlers.set(
    METADATA_GENERATION_SCAN_JOB_TYPE,
    createDocumentMetadataGenerationScanJobHandler(db, storage)
  );
  handlers.set(TECHNOLOGY_EOL_JOB_TYPE, createTechnologyEolJobHandler(db));
  handlers.set(CURRENCY_RATES_JOB_TYPE, createCurrencyRatesJobHandler(db));
  handlers.set(ASSESSMENT_RECURRENCE_JOB_TYPE, createAssessmentRecurrenceJobHandler(db));
  const entityCompletenessJobHandler = createEntityCompletenessJobHandler(db);
  handlers.set(ENTITY_COMPLETENESS_JOB_TYPE, entityCompletenessJobHandler);
  handlers.set(ENTITY_COMPLETENESS_SCAN_JOB_TYPE, entityCompletenessJobHandler);
  handlers.set(SCHEMA_DRAFT_REVIEW_JOB_TYPE, createSchemaDraftReviewJobHandler(db));
  handlers.set(DERIVED_RECALC_SCAN_JOB_TYPE, createDerivedRecalculationJobHandler(db));
  handlers.set(
    NOTIFICATION_DELIVERY_JOB_TYPE,
    createNotificationDeliveryJobHandler(db, createEmailDeliveryConfigFromEnv())
  );
  handlers.set(
    CONTENT_RECONCILIATION_SCAN_JOB_TYPE,
    createContentReconciliationJobHandler(db, requireRecoverableStorage(storage))
  );
  handlers.set(CONFORMANCE_SCAN_JOB_TYPE, createConformanceScanJobHandler(db));
  const server = createJobServer({
    db,
    handlers,
    workerId,
    serverName,
    instanceId,
    maxConcurrency,
    pollIntervalMs,
    leaseDurationMs,
    heartbeatIntervalMs,
    serverPingIntervalMs,
    jobTimeoutMs,
    shutdownTimeoutMs
  });

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = () => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      logger.info('Shutting down job server...');
      try {
        await server.stop();
      } catch (error) {
        logger.error(
          'Job server shutdown encountered an error',
          error instanceof Error ? error : new Error(String(error))
        );
      } finally {
        try {
          await db.core.close();
        } catch (error) {
          logger.error(
            'Failed to close the job server database',
            error instanceof Error ? error : new Error(String(error))
          );
        }
        process.exit(0);
      }
    })();
    return shutdownPromise;
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  logger.info(
    `Job server ${serverName} (${workerId}) started with concurrency ${maxConcurrency} using ${db.core.driver}`
  );
  await server.start();
};

main().catch(error => {
  logger.error(
    'Failed to start job server',
    error instanceof Error ? error : new Error(String(error))
  );
  process.exit(1);
});
