// The lead events of this demo (packages/shared/src/lead-events.ts) as IAM data: `Bff` (signup.confirm
// and the phone enrolment) and `WorldJanitor` (the hourly sweep that finalizes a sign-up) publish to the
// demos' shared bus `demos-leads`, created and consumed by `craftech/demos` in the `labs` repository.
// Only `events:PutEvents`, only on that bus. The bus carries no `sst:app` tag of this app, so the
// bootstrap's boundary names it too (infra/bootstrap/ci-role.yaml `SharedLeadEventsBus`). infra/bff.ts
// and infra/scheduler.ts turn these into the functions' `permissions`; infra/lead-events-spec.test.ts
// checks them.
//
// Verify:
//   aws --profile craftech-demos iam simulate-principal-policy --policy-source-arn <Bff role ARN> \
//     --action-names events:PutEvents --resource-arns arn:aws:events:us-east-1:776805327629:event-bus/demos-leads   → allowed
import { LEAD_EVENT_BUS_ARN } from "../packages/shared/src/lead-events";

export interface LeadEventsStatement {
  readonly actions: string[];
  readonly resources: string[];
}

export const LEAD_EVENTS_STATEMENTS: readonly LeadEventsStatement[] = [{ actions: ["events:PutEvents"], resources: [LEAD_EVENT_BUS_ARN] }];

/** The functions that publish lead events; the block script runs with the operator's credentials. */
export const LEAD_EVENTS_FUNCTIONS = ["Bff", "WorldJanitor"] as const;
