// The lead events every demo of the account publishes to the shared bus `demos-leads` (EventBridge,
// account Demos, us-east-1), created and consumed by the `craftech/demos` project of the `labs`
// repository, which is the only one that talks to HubSpot. Field names are the contract's, in Spanish,
// on purpose: seven demos publish the same shape. This app publishes only; it never reads the bus.
import { z } from "zod";

export const LEAD_EVENT_BUS = "demos-leads";
export const LEAD_EVENT_BUS_ARN = "arn:aws:events:us-east-1:776805327629:event-bus/demos-leads";
export const LEAD_EVENT_SOURCE = "craftech.demos";
/** This demo, in the contract's list (`brain`, `crafthealth`, `lote-claro`, `sala`, `reclamo`, `legajo`, `cuadrilla`). */
export const LEAD_EVENT_DEMO = "legajo";

export const LeadEventType = z.enum(["lead.registrado", "lead.verificado", "cuenta.bloqueada", "cuenta.desbloqueada"]);
export type LeadEventType = z.infer<typeof LeadEventType>;

const Common = {
  version: z.literal(1),
  demo: z.literal(LEAD_EVENT_DEMO),
  cuentaId: z.string().min(1),
  email: z.email().refine((email) => email === email.toLowerCase(), "lower case"),
  ocurrioEn: z.iso.datetime(),
};

export const LeadRegisteredDetail = z
  .object({
    ...Common,
    nombre: z.string().optional(),
    empresa: z.string().optional(),
    cargo: z.string().optional(),
    idioma: z.enum(["es", "en"]),
    consentimientoContacto: z.boolean(),
    consentimientoVersion: z.string().optional(),
    utmSource: z.string().optional(),
    utmCampaign: z.string().optional(),
  })
  .strict();
export const LeadVerifiedDetail = z.object({ ...Common, telefono: z.string().regex(/^\+[1-9]\d{7,14}$/) }).strict();
export const AccountStateDetail = z.object(Common).strict();

export type LeadRegisteredDetail = z.infer<typeof LeadRegisteredDetail>;
export type LeadVerifiedDetail = z.infer<typeof LeadVerifiedDetail>;
export type AccountStateDetail = z.infer<typeof AccountStateDetail>;

/** One event as the demo hands it to the bus: `DetailType` and `Detail`. */
export const LeadEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("lead.registrado"), detail: LeadRegisteredDetail }),
  z.object({ type: z.literal("lead.verificado"), detail: LeadVerifiedDetail }),
  z.object({ type: z.enum(["cuenta.bloqueada", "cuenta.desbloqueada"]), detail: AccountStateDetail }),
]);
export type LeadEvent = z.infer<typeof LeadEvent>;

/** Domains whose accounts are never leads: Craftech's own (this app's stage and test mailboxes included) and SES's simulator. */
const EXCLUDED_DOMAINS = ["craftech.io", "simulator.amazonses.com"];

/** True for an address no lead event is ever published for. */
export function isExcludedLeadEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase().replace(/\.$/, "");
  return EXCLUDED_DOMAINS.some((excluded) => domain === excluded || domain.endsWith(`.${excluded}`));
}
