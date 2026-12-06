// The lead events of this demo to the shared bus `demos-leads` (leads/events.ts) over the in-memory
// sender: `lead.registrado` when the email is confirmed, `lead.verificado` when the phone is, nothing
// for excluded addresses or accounts without a lead, and a failure of the bus never breaks a sign-up.
// The EventBridge side runs against a mocked client: no test calls AWS.
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { LeadEvent } from "@legajo/shared/lead-events";
import { memoryStores } from "../connector/testing";
import { createLogger } from "../lib/log";
import { passPhoneCode, phoneAccount } from "../phone-verification/testing";
import { signupConfirm } from "../signup/service";
import { type TestAccess, testAccessDeps } from "../signup/testing";
import { TEST_PASSWORD, draftOf, startSignup } from "../signup/testing-flows";
import { eventBridgeLeadEvents, publishLeadEvent } from "./events";

const NOW = new Date("2026-12-06T13:30:00.000Z");
const EMAIL = "ana.gomez@despachos-del-sur.com.ar";
let access: TestAccess;
let lines: string[];

beforeEach(() => {
  access = testAccessDeps(memoryStores(), { now: () => NOW });
  lines = [];
});

const log = () => createLogger({ level: "debug", sink: (line) => void lines.push(line) });
const metrics = (name: string) => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.metric === name);

async function confirmedSignup(email: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const { signupId } = await startSignup(access, { email, ...overrides });
  const username = (await access.signups.get(signupId, NOW))?.accountUsername ?? "";
  const code = access.cognito.lastCode(username) ?? "";
  expect(await signupConfirm(access, { signupId, code, password: TEST_PASSWORD }, { ipHash: "ip-a", log: log() })).toMatchObject({ status: "CONFIRMED" });
  return username;
}

describe("[FL-139] lead.registrado when the email is confirmed", () => {
  it("publishes the contract's fields, with the account's sub and the consent of contact", async () => {
    const username = await confirmedSignup(EMAIL, { name: "Ana Gómez (ficticia)", company: "Despachos del Sur (ficticia)", jobTitle: "Despachante", utm: { source: "linkedin", campaign: "otono-2026" } });
    expect(access.leadEvents.sent).toEqual([
      {
        type: "lead.registrado",
        detail: {
          version: 1,
          demo: "legajo",
          cuentaId: `sub-${username}`,
          email: EMAIL,
          nombre: "Ana Gómez (ficticia)",
          empresa: "Despachos del Sur (ficticia)",
          cargo: "Despachante",
          idioma: "es",
          consentimientoContacto: true,
          consentimientoVersion: access.legalVersions.contact,
          utmSource: "linkedin",
          utmCampaign: "otono-2026",
          ocurrioEn: NOW.toISOString(),
        },
      },
    ]);
    expect(LeadEvent.safeParse(access.leadEvents.sent[0]).success).toBe(true);
    expect(lines.join("\n")).not.toContain("ana.gomez");
  });

  it("publishes nothing for a Craftech address, and carries a refused contact consent as false", async () => {
    await confirmedSignup("ana@craftech.io");
    expect(access.leadEvents.sent).toEqual([]);
    expect(metrics("LeadEventSkipped")).toEqual([expect.objectContaining({ type: "lead.registrado" })]);
    await confirmedSignup("bruno@despachos-del-sur.com.ar", { consents: { terms: true, contact: false } });
    expect(access.leadEvents.sent.map((event) => event.type === "lead.registrado" && event.detail.consentimientoContacto)).toEqual([false]);
  });

  it("never breaks the sign-up when the bus fails: one line without the email, and the draft is there", async () => {
    access.leadEvents.failWith(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    await confirmedSignup(EMAIL);
    expect(await draftOf(access, EMAIL)).toBeDefined();
    expect(metrics("LeadEventFailed")).toEqual([expect.objectContaining({ type: "lead.registrado", error: "TimeoutError" })]);
    expect(lines.join("\n")).not.toContain("ana.gomez");
  });
});

describe("[FL-139] lead.verificado when the phone is verified", () => {
  it("publishes the verified phone once, at enrolment, never at a later sign-in", async () => {
    const username = await confirmedSignup(EMAIL);
    const account = phoneAccount({ username, email: EMAIL, sub: `sub-${username}` });
    expect(await passPhoneCode(access, account)).toEqual({ status: "CLEARED" });
    const verified = access.leadEvents.sent.filter((event) => event.type === "lead.verificado");
    expect(verified).toEqual([{ type: "lead.verificado", detail: { version: 1, demo: "legajo", cuentaId: `sub-${username}`, email: EMAIL, telefono: "+5491155550101", ocurrioEn: NOW.toISOString() } }]);
    expect(LeadEvent.safeParse(verified[0]).success).toBe(true);
    expect(await passPhoneCode(access, { ...account, sessionId: "jti-2" })).toEqual({ status: "CLEARED" });
    expect(access.leadEvents.sent.filter((event) => event.type === "lead.verificado")).toHaveLength(1);
  });

  it("publishes nothing for staff or a reserved guest, who have no lead", async () => {
    expect(await passPhoneCode(access, phoneAccount({ username: "guest-03", email: "guest-03@despachos-del-sur.com.ar" }), "+5491155550103")).toEqual({ status: "CLEARED" });
    expect(access.leadEvents.sent).toEqual([]);
  });
});

describe("[FL-139] PutEvents to demos-leads", () => {
  const eventBridge = mockClient(EventBridgeClient);
  beforeEach(() => eventBridge.reset());
  const event = { type: "cuenta.bloqueada", detail: { version: 1, demo: "legajo", cuentaId: "sub-1", email: EMAIL, ocurrioEn: NOW.toISOString() } } as const;

  it("puts one entry on the shared bus with the contract's source and detail type", async () => {
    eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: "e-1" }] });
    expect(await publishLeadEvent(eventBridgeLeadEvents(), event, log())).toBe("PUBLISHED");
    expect(eventBridge.commandCalls(PutEventsCommand)[0]?.args[0].input).toEqual({
      Entries: [{ EventBusName: "demos-leads", Source: "craftech.demos", DetailType: "cuenta.bloqueada", Detail: JSON.stringify(event.detail) }],
    });
  });

  it("counts a rejected entry or an error as a failure, once and without retrying", async () => {
    eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: "InternalFailure" }] });
    expect(await publishLeadEvent(eventBridgeLeadEvents(), event, log())).toBe("FAILED");
    eventBridge.on(PutEventsCommand).rejects(Object.assign(new Error("denied"), { name: "AccessDeniedException" }));
    expect(await publishLeadEvent(eventBridgeLeadEvents(), event, log())).toBe("FAILED");
    expect(eventBridge.commandCalls(PutEventsCommand)).toHaveLength(2);
    expect(metrics("LeadEventFailed").map((line) => line.error)).toEqual(["Error", "AccessDeniedException"]);
  });
});
