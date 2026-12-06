// The lead events' IAM (infra/lead-events-spec.ts): PutEvents only, only on the demos' shared bus, for
// exactly the functions whose capabilities say so; the boundary names the same bus.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LEAD_EVENT_BUS_ARN } from "../packages/shared/src/lead-events";
import { type CapabilityName, LAMBDA_CAPABILITIES } from "./iam-capabilities";
import { LEAD_EVENTS_FUNCTIONS, LEAD_EVENTS_STATEMENTS } from "./lead-events-spec";

describe("[FL-139] the lead events' permission", () => {
  it("is events:PutEvents on demos-leads only", () => {
    expect(LEAD_EVENT_BUS_ARN).toBe("arn:aws:events:us-east-1:776805327629:event-bus/demos-leads");
    expect(LEAD_EVENTS_STATEMENTS).toEqual([{ actions: ["events:PutEvents"], resources: [LEAD_EVENT_BUS_ARN] }]);
  });

  it("belongs to Bff and WorldJanitor, and to no other function", () => {
    const holders = Object.entries(LAMBDA_CAPABILITIES)
      .filter(([, spec]) => (spec.capabilities as readonly CapabilityName[]).includes("LEAD_EVENTS"))
      .map(([fn]) => fn);
    expect(holders.sort()).toEqual([...LEAD_EVENTS_FUNCTIONS].sort());
  });

  it("is allowed by the boundary for that bus only", () => {
    const role = readFileSync(resolve(process.cwd(), "infra/bootstrap/ci-role.yaml"), "utf8");
    expect(role).toMatch(/Sid: SharedLeadEventsBus\s+Effect: Allow\s+Action: events:PutEvents\s+Resource: !Sub "arn:\$\{AWS::Partition\}:events:us-east-1:\$\{AWS::AccountId\}:event-bus\/demos-leads"/);
  });
});
