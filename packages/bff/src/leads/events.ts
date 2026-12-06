// The lead events of this demo to the shared bus `demos-leads` (packages/shared/src/lead-events.ts),
// behind a port: `eventBridgeLeadEvents` in the Lambdas and the operator's block script,
// `memoryLeadEvents` in the tests and the local UI server. Publishing is best effort: a failure writes
// one operation line (`LeadEventFailed {type}`, never the email) and the person's flow goes on; the
// shared project's hourly reconciliation recovers what was lost. `PutEvents` has a 2 s deadline and a
// single attempt: a retry could publish the event twice.
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { LEAD_EVENT_BUS, LEAD_EVENT_SOURCE, type LeadEvent, isExcludedLeadEmail } from "@legajo/shared/lead-events";
import { countMetric } from "../channels/adapter";
import { awsClientConfig } from "../lib/clients";
import type { Logger } from "../lib/log";

export const LEAD_EVENT_METRICS = { failed: "LeadEventFailed", published: "LeadEventPublished", skipped: "LeadEventSkipped" } as const;

/** Sends one event to the shared bus; throws when it was not accepted. */
export interface LeadEventSender {
  send(event: LeadEvent): Promise<void>;
}

const PUT_EVENTS_TIMEOUTS = { requestTimeoutMs: 2_000, connectionTimeoutMs: 1_000, maxAttempts: 1 } as const;

let client: EventBridgeClient | undefined;

export function eventBridgeLeadEvents(): LeadEventSender {
  return {
    async send(event) {
      client ??= new EventBridgeClient({ region: "us-east-1", ...awsClientConfig(PUT_EVENTS_TIMEOUTS) });
      const answer = await client.send(new PutEventsCommand({ Entries: [{ EventBusName: LEAD_EVENT_BUS, Source: LEAD_EVENT_SOURCE, DetailType: event.type, Detail: JSON.stringify(event.detail) }] }));
      if ((answer.FailedEntryCount ?? 0) > 0) throw new Error(answer.Entries?.[0]?.ErrorCode ?? "PutEventsFailed");
    },
  };
}

export interface MemoryLeadEvents extends LeadEventSender {
  readonly sent: LeadEvent[];
  /** Makes every later send fail, as an unreachable bus would. */
  failWith(error: Error | undefined): void;
}

export function memoryLeadEvents(): MemoryLeadEvents {
  const sent: LeadEvent[] = [];
  let failure: Error | undefined;
  return {
    sent,
    failWith(error) {
      failure = error;
    },
    async send(event) {
      if (failure !== undefined) throw failure;
      sent.push(event);
    },
  };
}

/** Publishes unless the address is excluded; never throws and never logs the email. */
export async function publishLeadEvent(sender: LeadEventSender, event: LeadEvent, log: Logger): Promise<"PUBLISHED" | "EXCLUDED" | "FAILED"> {
  if (isExcludedLeadEmail(event.detail.email)) {
    countMetric(log, LEAD_EVENT_METRICS.skipped, { type: event.type });
    return "EXCLUDED";
  }
  try {
    await sender.send(event);
    countMetric(log, LEAD_EVENT_METRICS.published, { type: event.type });
    return "PUBLISHED";
  } catch (error) {
    countMetric(log, LEAD_EVENT_METRICS.failed, { type: event.type, error: error instanceof Error ? error.name : "unknown" });
    return "FAILED";
  }
}
