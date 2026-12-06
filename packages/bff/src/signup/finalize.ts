// `finalizeSignup(signupId)` (ADR-0015 §1, §1.3 and §1.4): the only place a lead is born, idempotent,
// called by `signup.confirm` and by the hourly sweep. It runs only with the proof that the owner of the
// mailbox used the code, one of exactly two:
//
//   1  `SIGNUP#.verifiedAt` (written right after a successful ConfirmSignUp or ConfirmForgotPassword)
//   2  branch NEW and this sign-up's own `usr-<ulid>` is CONFIRMED, created after `startedAt`
//
// An EXISTING_GUEST sign-up without `verifiedAt` is never finalized: that the account exists and is
// confirmed proves nothing about who filled the form. Then: an existing lead of the email merges the new
// sign-up; otherwise the lead waits as a draft (`DRAFT#<username>`) until the account verifies its phone
// by SMS, which is where it is born and noticed (ADR-0021, phone-verification/enrol.ts); the GUEST group
// only on a user with no group, the event `lead.registrado` to the shared bus of lead events (best effort,
// leads/events.ts), and the sign-up deleted.
import { LEAD_EVENT_DEMO } from "@legajo/shared/lead-events";
import { countMetric } from "../channels/adapter";
import { LEAD_EVENT_METRICS, publishLeadEvent } from "../leads/events";
import type { Logger } from "../lib/log";
import type { PendingSignup } from "../leads/lead";
import type { AccessDeps } from "./deps";
import { SIGNUP_METRICS } from "./dispatch";

export type FinalizeDeps = Pick<AccessDeps, "signups" | "leads" | "cognito" | "invoker" | "now" | "newUlid" | "leadEvents">;

export type FinalizeOutcome = "FINALIZED" | "NO_PROOF" | "GONE";

/** Proof of §1.3; reads Cognito only for the second form. */
export async function hasVerificationProof(deps: Pick<FinalizeDeps, "cognito">, signup: PendingSignup): Promise<boolean> {
  if (signup.verifiedAt !== undefined) return true;
  if (signup.branch !== "NEW") return false;
  const own = await deps.cognito.getUser(signup.username);
  return own?.status === "CONFIRMED" && own.createdAt.getTime() > Date.parse(signup.startedAt);
}

/** The asynchronous notice of a new lead; a lead left PENDING is noticed by the hourly sweep. */
export async function queueNotice(deps: Pick<FinalizeDeps, "invoker">, leadKey: string, log: Logger): Promise<void> {
  try {
    await deps.invoker.invoke("LeadNotice", { leadKey });
  } catch (error) {
    log.warn("signup.finalize.notice_not_queued", { error: error instanceof Error ? error.name : "unknown" });
  }
}

/** `lead.registrado` of a confirmed email: the account's `sub` from Cognito; any failure only logs. */
async function publishRegistered(deps: FinalizeDeps, signup: PendingSignup, username: string, log: Logger): Promise<void> {
  try {
    const sub = (await deps.cognito.getUser(username))?.sub;
    if (sub === undefined) throw new Error("NoSub");
    const contact = signup.consents.contact;
    await publishLeadEvent(
      deps.leadEvents,
      {
        type: "lead.registrado",
        detail: {
          version: 1,
          demo: LEAD_EVENT_DEMO,
          cuentaId: sub,
          email: signup.email.toLowerCase(),
          ...(signup.name === undefined ? {} : { nombre: signup.name }),
          ...(signup.company === undefined ? {} : { empresa: signup.company }),
          ...(signup.jobTitle === undefined ? {} : { cargo: signup.jobTitle }),
          idioma: signup.language,
          consentimientoContacto: contact.accepted,
          consentimientoVersion: contact.version,
          ...(signup.utm.source === undefined ? {} : { utmSource: signup.utm.source }),
          ...(signup.utm.campaign === undefined ? {} : { utmCampaign: signup.utm.campaign }),
          ocurrioEn: deps.now().toISOString(),
        },
      },
      log,
    );
  } catch (error) {
    countMetric(log, LEAD_EVENT_METRICS.failed, { type: "lead.registrado", error: error instanceof Error ? error.name : "unknown" });
  }
}

export async function finalizeSignup(deps: FinalizeDeps, signupId: string, log: Logger): Promise<FinalizeOutcome> {
  const signup = await deps.signups.get(signupId, deps.now());
  if (signup === undefined) return "GONE";
  if (!(await hasVerificationProof(deps, signup))) return "NO_PROOF";
  const now = deps.now();
  const username = signup.accountUsername ?? signup.username;
  const fields = {
    email: signup.email,
    emailHash: signup.emailHash,
    ...(signup.name === undefined ? {} : { name: signup.name }),
    ...(signup.company === undefined ? {} : { company: signup.company }),
    ...(signup.jobTitle === undefined ? {} : { jobTitle: signup.jobTitle }),
    consents: signup.consents,
    language: signup.language,
    utm: signup.utm,
    ...(signup.referrer === undefined ? {} : { referrer: signup.referrer }),
    signupAt: signup.startedAt,
    confirmedAt: signup.verifiedAt ?? now.toISOString(),
  };
  const existing = await deps.leads.get(signup.emailHash);
  let created = false;
  if (existing === undefined) {
    await deps.leads.saveDraft({ ...fields, username, ...(signup.phone === undefined ? {} : { phone: signup.phone }) }, now);
  } else {
    const saved = await deps.leads.saveVerifiedLead({ ...fields, newLeadId: deps.newUlid(), cognitoUsername: username }, now);
    created = saved.created;
    if (created) await queueNotice(deps, saved.lead.emailHash, log);
  }
  await deps.cognito.addGuestGroup(username);
  await publishRegistered(deps, signup, username, log);
  await deps.signups.delete(signupId);
  countMetric(log, SIGNUP_METRICS.confirmed, { created, draft: existing === undefined });
  return "FINALIZED";
}
