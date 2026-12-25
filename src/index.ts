// Easy!Appointments MCP server by Operator Kits.
import { z } from "zod";
import { Licence } from "./licence.js";
import { env, round2, startServer, today, tool, UserError } from "./kit.js";

const VERSION = "1.0.0";
const BUY_URL = "https://buy.polar.sh/polar_cl_RsUFhrLGLaQDM9BsC9Kopiv2knjXEYrRRFxHX2xwrcf";
const BASE = env("EASYAPPOINTMENTS_URL").replace(/\/+$/, "").replace(/\/index\.php(\/api\/v1)?$/, "") + "/index.php/api/v1";
const TOKEN = env("EASYAPPOINTMENTS_TOKEN");
const READ_ONLY = /^(1|true|yes)$/i.test(process.env.EASYAPPOINTMENTS_READ_ONLY || "");

const licence = new Licence({
  product: "easyappointments-mcp",
  organizationId: "9bf11abe-456f-4450-8e1a-c1bfe5e77351",
  benefitId: "de6a4f3a-6efb-4348-8546-a1c483c82f67",
  buyUrl: BUY_URL,
});

// ---------- HTTP ----------
async function api(method: string, path: string, body?: unknown, query: Record<string, any> = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const r = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": `easyappointments-mcp/${VERSION}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new UserError("Easy!Appointments refused the token (Settings > Integrations > API: copy the API token into EASYAPPOINTMENTS_TOKEN).");
    const msg = data?.message || data?.raw || "";
    throw new UserError(`Easy!Appointments ${r.status} on ${method} ${path}: ${msg}`.slice(0, 600));
  }
  return data;
}
async function listAll(path: string, query: Record<string, any> = {}, max = 3000) {
  const rows: any[] = [];
  for (let page = 1; rows.length < max; page++) {
    const d = await api("GET", path, undefined, { ...query, page, length: 100 });
    const arr = Array.isArray(d) ? d : [];
    rows.push(...arr);
    if (arr.length < 100) break;
  }
  return rows;
}

// ---------- Helpers ----------
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
function addMinutes(start: string, min: number) {
  const [d, t] = start.split(" ");
  const [y, m, dd] = d.split("-").map(Number);
  const [hh, mm] = t.split(":").map(Number);
  return fmt(new Date(y, m - 1, dd, hh, mm + min));
}
const norm = (s: string) => (s.length === 16 ? s + ":00" : s).replace("T", " ");
const mins = (a: string, b: string) => (Date.parse(b.replace(" ", "T")) - Date.parse(a.replace(" ", "T"))) / 60000;

let cache: { services?: any[]; providers?: any[]; at?: number } = {};
async function catalog() {
  if (!cache.at || Date.now() - cache.at > 60000) {
    const [services, providers] = await Promise.all([listAll("/services"), listAll("/providers")]);
    cache = { services, providers, at: Date.now() };
  }
  return cache as { services: any[]; providers: any[] };
}
// The API returns camelCase users, but with=customer embeds the raw DB row (snake_case).
const personName = (p: any) => [p?.firstName ?? p?.first_name, p?.lastName ?? p?.last_name].filter(Boolean).join(" ") || undefined;
async function shapeAppt(a: any) {
  const { services, providers } = await catalog();
  const s = services.find((x) => x.id === a.serviceId);
  const p = providers.find((x) => x.id === a.providerId);
  return {
    id: a.id,
    start: a.start,
    end: a.end,
    service: s?.name,
    service_id: a.serviceId,
    provider: personName(p),
    provider_id: a.providerId,
    customer_id: a.customerId,
    ...(a.customer ? { customer: personName(a.customer), customer_email: a.customer.email || undefined, customer_phone: a.customer.phone || a.customer.phone_number || a.customer.mobile_number || undefined } : {}),
    location: a.location || undefined,
    notes: a.notes || undefined,
    status: a.status || undefined,
  };
}
async function appointments(from: string, to: string, extra: Record<string, any> = {}) {
  const rows = await listAll("/appointments", { from, till: to, with: "customer", sort: "+start", ...extra });
  // Older versions ignore from/till: filter here as well.
  return rows.filter((a: any) => a.start && a.start.slice(0, 10) >= from && a.start.slice(0, 10) <= to && !a.isUnavailability && !a.is_unavailability);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** Free stretches of 15 min or more in the provider's working day, after breaks and appointments. */
function freeGaps(date: string, plan: any, appts: any[]) {
  const [y, m, d] = date.split("-").map(Number);
  const day = plan?.[WEEKDAYS[new Date(y, m - 1, d).getDay()]];
  const busy: [number, number][] = appts.map((a) => [toMin(a.start.slice(11, 16)), toMin(a.end.slice(11, 16))]);
  for (const b of day?.breaks || []) busy.push([toMin(b.start), toMin(b.end)]);
  busy.sort((a, b) => a[0] - b[0]);
  let cur = day?.start ? toMin(day.start) : busy.length ? busy[0][0] : 0;
  const end = day?.end ? toMin(day.end) : busy.length ? Math.max(...busy.map((x) => x[1])) : 0;
  const out: { from: string; to: string; minutes: number }[] = [];
  for (const [s, e] of busy) {
    if (s - cur >= 15) out.push({ from: toHHMM(cur), to: toHHMM(Math.min(s, end)), minutes: Math.min(s, end) - cur });
    cur = Math.max(cur, e);
  }
  if (end - cur >= 15) out.push({ from: toHHMM(cur), to: toHHMM(end), minutes: end - cur });
  return out.filter((g) => g.minutes >= 15);
}
async function serviceFor(id: number) {
  const s = (await catalog()).services.find((x) => x.id === id);
  if (!s) throw new UserError(`Unknown service ${id}. Use ea_list_services.`);
  return s;
}
/** Blocked times (unavailabilities) of a provider that touch a date, as [startMin, endMin] in that day. */
async function blockedOn(providerId: number, date: string): Promise<[number, number][]> {
  let rows: any[] = [];
  try { rows = await listAll("/unavailabilities", { from: date, till: date }); } catch { return []; }
  const out: [number, number][] = [];
  for (const u of rows) {
    if (Number(u.providerId ?? u.id_users_provider) !== providerId || !u.start || !u.end) continue;
    const sd = u.start.slice(0, 10), ed = u.end.slice(0, 10);
    if (sd > date || ed < date) continue;
    out.push([sd < date ? 0 : toMin(u.start.slice(11, 16)), ed > date ? 24 * 60 : toMin(u.end.slice(11, 16))]);
  }
  return out;
}
async function slots(providerId: number, serviceId: number, date: string): Promise<string[]> {
  const d = await api("GET", "/availabilities", undefined, { providerId, serviceId, date });
  const times: string[] = Array.isArray(d) ? d : [];
  if (!times.length) return times;
  // Some Easy!Appointments versions leave blocked times in the availability list: drop any slot that overlaps one.
  const blocked = await blockedOn(providerId, date);
  if (!blocked.length) return times;
  const len = Number((await serviceFor(serviceId)).duration) || 30;
  return times.filter((t) => { const s = toMin(t), e = s + len; return !blocked.some(([bs, be]) => s < be && e > bs); });
}
async function providersFor(serviceId: number, providerId?: number) {
  const { providers } = await catalog();
  return providers.filter((p) => (providerId ? p.id === providerId : (p.services || []).map(Number).includes(serviceId)));
}

const customerInput = {
  customer_id: z.number().int().optional().describe("Existing customer id; else give name and email or phone"),
  first_name: z.string().optional(), last_name: z.string().optional(), email: z.string().optional(), phone: z.string().optional(),
};
async function resolveCustomer(a: any) {
  if (a.customer_id) return a.customer_id;
  const q = a.email || a.phone;
  if (q) {
    const found = (await api("GET", "/customers", undefined, { q, length: 5 })) as any[];
    const hit = (found || []).find((c) => (a.email && c.email?.toLowerCase() === a.email.toLowerCase()) || (a.phone && c.phone === a.phone));
    if (hit) return hit.id;
  }
  if (!a.last_name && !a.first_name) throw new UserError("Give customer_id, or the customer's name with an email or phone.");
  if (!a.email && !a.phone) throw new UserError("A new customer needs an email or a phone number.");
  try {
    const c = await api("POST", "/customers", { firstName: a.first_name || "", lastName: a.last_name || a.first_name, email: a.email || "", phone: a.phone || "" });
    return c.id;
  } catch (e: any) {
    if (/required fields/i.test(String(e?.message))) {
      const missing = [!a.first_name && "first_name", !a.last_name && "last_name", !a.email && "email", !a.phone && "phone"].filter(Boolean).join(", ");
      throw new UserError(`This Easy!Appointments requires more customer details to create a customer. Ask the user for: ${missing || "the missing fields"}, then try again.`);
    }
    throw e;
  }
}

const range = { from: z.string().optional().describe("YYYY-MM-DD, default today"), to: z.string().optional().describe("YYYY-MM-DD, default from + 7 days") };

// ---------- Tools ----------
const tools = [
  // ----- free: read -----
  tool({
    name: "ea_list_services", title: "List services", tier: "free",
    description: "Bookable services with duration, price and the providers who offer them.",
    input: {},
    run: async () => {
      const { services, providers } = await catalog();
      return services.map((s) => ({
        id: s.id, name: s.name, duration_minutes: Number(s.duration), price: s.price !== undefined ? Number(s.price) : undefined, currency: s.currency || undefined,
        attendants: Number(s.attendantsNumber) || 1, location: s.location || undefined,
        providers: providers.filter((p) => (p.services || []).map(Number).includes(s.id)).map((p) => ({ id: p.id, name: personName(p) })),
      }));
    },
  }),
  tool({
    name: "ea_list_providers", title: "List providers", tier: "free",
    description: "Staff who take appointments, with their services and weekly working hours.",
    input: {},
    run: async () => {
      const { services, providers } = await catalog();
      return providers.map((p) => {
        const plan = p.settings?.workingPlan ? (typeof p.settings.workingPlan === "string" ? JSON.parse(p.settings.workingPlan) : p.settings.workingPlan) : undefined;
        return {
          id: p.id, name: personName(p), email: p.email || undefined,
          services: (p.services || []).map((id: any) => services.find((s) => s.id === Number(id))?.name || id),
          hours: plan ? Object.fromEntries(Object.entries(plan).map(([d, v]: any) => [d, v ? `${v.start}-${v.end}` : "off"])) : undefined,
        };
      });
    },
  }),
  tool({
    name: "ea_list_appointments", title: "List appointments", tier: "free",
    description: "Appointments in a date range (default: next 7 days), optionally for one provider or customer.",
    input: { ...range, provider_id: z.number().int().optional(), customer_id: z.number().int().optional() },
    run: async (a) => {
      const from = a.from || today();
      const to = a.to || addDays(from, 7);
      let rows = await appointments(from, to);
      if (a.provider_id) rows = rows.filter((x: any) => x.providerId === a.provider_id);
      if (a.customer_id) rows = rows.filter((x: any) => x.customerId === a.customer_id);
      return { from, to, count: rows.length, appointments: await Promise.all(rows.slice(0, 200).map(shapeAppt)) };
    },
  }),
  tool({
    name: "ea_get_appointment", title: "Get appointment", tier: "free",
    description: "One appointment with customer details.",
    input: { appointment_id: z.number().int() },
    run: async (a) => shapeAppt(await api("GET", `/appointments/${a.appointment_id}`, undefined, { with: "customer" })),
  }),
  tool({
    name: "ea_find_customer", title: "Find customer", tier: "free",
    description: "Search customers by name, email or phone.",
    input: { search: z.string() },
    run: async (a) =>
      ((await api("GET", "/customers", undefined, { q: a.search, length: 25 })) as any[]).map((c) => ({
        id: c.id, name: personName(c), email: c.email || undefined, phone: c.phone || undefined, notes: c.notes || undefined,
      })),
  }),
  tool({
    name: "ea_check_availability", title: "Check availability", tier: "free",
    description: "Free start times for a service on one day, per provider.",
    input: { service_id: z.number().int(), date: z.string().describe("YYYY-MM-DD"), provider_id: z.number().int().optional() },
    run: async (a) => {
      const ps = await providersFor(a.service_id, a.provider_id);
      if (!ps.length) throw new UserError("No provider offers this service.");
      const out = await Promise.all(ps.map(async (p) => ({ provider_id: p.id, provider: personName(p), free_times: await slots(p.id, a.service_id, a.date) })));
      return { date: a.date, service: (await serviceFor(a.service_id)).name, providers: out };
    },
  }),
  tool({
    name: "ea_licence_status", title: "Licence status", tier: "free",
    description: "Check whether a Pro licence is active and where to get one.",
    input: {},
    run: async () => {
      const l = await licence.check();
      return { pro: l.ok, detail: l.reason, ...(l.ok ? {} : { get_pro: BUY_URL }), read_only_mode: READ_ONLY };
    },
  }),

  // ----- pro: write -----
  tool({
    name: "ea_book_appointment", title: "Book appointment", tier: "pro", write: true,
    description: "Book a service for a customer at a free time (checked first). Creates the customer if new. Without provider_id, picks the first provider free then.",
    input: {
      service_id: z.number().int(), start: z.string().describe("YYYY-MM-DD HH:MM, local time of the business"),
      provider_id: z.number().int().optional(), ...customerInput, notes: z.string().optional(),
    },
    run: async (a) => {
      const start = norm(a.start);
      const date = start.slice(0, 10);
      const time = start.slice(11, 16);
      const svc = await serviceFor(a.service_id);
      const ps = await providersFor(a.service_id, a.provider_id);
      let chosen: any;
      for (const p of ps) if ((await slots(p.id, a.service_id, date)).includes(time)) { chosen = p; break; }
      if (!chosen) {
        const alt = ps[0] ? (await slots(ps[0].id, a.service_id, date)).slice(0, 8) : [];
        throw new UserError(`${time} on ${date} is not free for ${svc.name}.${alt.length ? ` Free that day: ${alt.join(", ")}` : " Nothing free that day; try ea_next_free_slots."}`);
      }
      const customerId = await resolveCustomer(a);
      const appt = await api("POST", "/appointments", {
        start, end: addMinutes(start, Number(svc.duration)), serviceId: a.service_id, providerId: chosen.id, customerId, notes: a.notes || "", location: svc.location || "",
      });
      return { booked: true, ...(await shapeAppt({ ...appt, customer: undefined })) };
    },
  }),
  tool({
    name: "ea_reschedule_appointment", title: "Reschedule appointment", tier: "pro", write: true,
    description: "Move an appointment to a new free time (same service; optionally another provider).",
    input: { appointment_id: z.number().int(), new_start: z.string().describe("YYYY-MM-DD HH:MM"), provider_id: z.number().int().optional() },
    run: async (a) => {
      const cur = await api("GET", `/appointments/${a.appointment_id}`);
      const start = norm(a.new_start);
      const providerId = a.provider_id || cur.providerId;
      const free = await slots(providerId, cur.serviceId, start.slice(0, 10));
      if (!free.includes(start.slice(11, 16))) throw new UserError(`${start.slice(11, 16)} on ${start.slice(0, 10)} is not free. Free: ${free.slice(0, 10).join(", ") || "none"}`);
      const svc = await serviceFor(cur.serviceId);
      const upd = await api("PUT", `/appointments/${a.appointment_id}`, { ...cur, start, end: addMinutes(start, Number(svc.duration)), providerId });
      return { rescheduled: true, ...(await shapeAppt(upd)) };
    },
  }),
  tool({
    name: "ea_cancel_appointment", title: "Cancel appointment", tier: "pro", write: true, destructive: true,
    description: "Cancel (delete) an appointment. Confirm with the user first.",
    input: { appointment_id: z.number().int() },
    run: async (a) => {
      const cur = await shapeAppt(await api("GET", `/appointments/${a.appointment_id}`));
      await api("DELETE", `/appointments/${a.appointment_id}`);
      return { cancelled: cur };
    },
  }),
  tool({
    name: "ea_block_time", title: "Block time", tier: "pro", write: true,
    description: "Block a provider's time (holiday, break, meeting) so nobody can book it.",
    input: { provider_id: z.number().int(), start: z.string().describe("YYYY-MM-DD HH:MM"), end: z.string().describe("YYYY-MM-DD HH:MM"), reason: z.string().optional() },
    run: async (a) => {
      const u = await api("POST", "/unavailabilities", { start: norm(a.start), end: norm(a.end), providerId: a.provider_id, notes: a.reason || "" });
      return { blocked: true, id: u.id, start: u.start, end: u.end, provider_id: a.provider_id };
    },
  }),

  // ----- pro: workflows -----
  tool({
    name: "ea_next_free_slots", title: "Next free slots", tier: "pro",
    description: "The next N free times for a service across the coming days and all its providers. Ideal for 'when can you fit me in?'.",
    input: { service_id: z.number().int(), count: z.number().int().min(1).max(30).default(5), from: z.string().optional().describe("YYYY-MM-DD, default today"), within_days: z.number().int().max(60).default(21), provider_id: z.number().int().optional() },
    run: async (a) => {
      const ps = await providersFor(a.service_id, a.provider_id);
      const res: any[] = [];
      const now = fmt(new Date());
      for (let i = 0; i < a.within_days && res.length < a.count; i++) {
        const date = addDays(a.from || today(), i);
        const perDay = await Promise.all(ps.map(async (p) => (await slots(p.id, a.service_id, date)).map((t) => ({ start: `${date} ${t}`, provider_id: p.id, provider: personName(p) }))));
        res.push(...perDay.flat().filter((x) => x.start + ":00" > now).sort((x, y) => x.start.localeCompare(y.start)));
      }
      return { service: (await serviceFor(a.service_id)).name, slots: res.slice(0, a.count) };
    },
  }),
  tool({
    name: "ea_daily_agenda", title: "Daily agenda", tier: "pro",
    description: "A day's schedule per provider: appointments in order with customer contact details, gaps, and booked hours.",
    input: { date: z.string().optional().describe("YYYY-MM-DD, default today") },
    run: async (a) => {
      const date = a.date || today();
      const rows = await appointments(date, date);
      const { providers } = await catalog();
      const by: Record<number, any[]> = {};
      for (const r of rows) (by[r.providerId] ??= []).push(r);
      return {
        date,
        total_appointments: rows.length,
        providers: await Promise.all(
          Object.entries(by).map(async ([pid, list]) => {
            const sorted = list.sort((x, y) => x.start.localeCompare(y.start));
            const prov = providers.find((p) => p.id === Number(pid));
            const blocked = (await blockedOn(Number(pid), date)).map(([bs, be]) => ({ start: `${date} ${toHHMM(bs)}`, end: `${date} ${toHHMM(Math.min(be, 1439))}` }));
            const gaps = freeGaps(date, prov?.settings?.workingPlan, [...sorted, ...blocked]);
            return {
              provider: personName(providers.find((p) => p.id === Number(pid))),
              booked_hours: round2(sorted.reduce((s, x) => s + mins(x.start, x.end), 0) / 60),
              appointments: (await Promise.all(sorted.map(shapeAppt))).map((x) => ({ time: `${x.start.slice(11, 16)}-${x.end.slice(11, 16)}`, service: x.service, customer: x.customer, phone: x.customer_phone, email: x.customer_email, notes: x.notes, id: x.id })),
              gaps,
            };
          }),
        ),
      };
    },
  }),
  tool({
    name: "ea_booking_report", title: "Booking report", tier: "pro",
    description: "Bookings over a period: count and estimated revenue by service, by provider and by weekday, plus busiest hours and repeat customers.",
    input: { from: z.string().describe("YYYY-MM-DD"), to: z.string().optional().describe("YYYY-MM-DD, default today") },
    run: async (a) => {
      const to = a.to || today();
      const rows = await appointments(a.from, to);
      const { services, providers } = await catalog();
      const svc: Record<string, { bookings: number; revenue: number; hours: number }> = {};
      const prov: Record<string, { bookings: number; hours: number }> = {};
      const wd: Record<string, number> = {};
      const hours: Record<string, number> = {};
      const cust: Record<number, number> = {};
      const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      for (const r of rows) {
        const s = services.find((x) => x.id === r.serviceId);
        const h = mins(r.start, r.end) / 60;
        const k = s?.name || String(r.serviceId);
        const x = (svc[k] ??= { bookings: 0, revenue: 0, hours: 0 });
        x.bookings++; x.revenue += Number(s?.price) || 0; x.hours += h;
        const pn = personName(providers.find((p) => p.id === r.providerId)) || String(r.providerId);
        const y = (prov[pn] ??= { bookings: 0, hours: 0 });
        y.bookings++; y.hours += h;
        const dname = days[new Date(r.start.slice(0, 10) + "T12:00:00Z").getUTCDay()];
        wd[dname] = (wd[dname] || 0) + 1;
        hours[r.start.slice(11, 13) + ":00"] = (hours[r.start.slice(11, 13) + ":00"] || 0) + 1;
        cust[r.customerId] = (cust[r.customerId] || 0) + 1;
      }
      const r2 = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]: any) => [k, Object.fromEntries(Object.entries(v).map(([a, b]: any) => [a, round2(b)]))]));
      const repeat = Object.values(cust).filter((n) => n > 1).length;
      return {
        from: a.from, to,
        bookings: rows.length,
        estimated_revenue: round2(Object.values(svc).reduce((s, x) => s + x.revenue, 0)),
        by_service: r2(svc), by_provider: r2(prov), by_weekday: wd,
        busiest_hours: Object.entries(hours).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([h, n]) => ({ hour: h, bookings: n })),
        customers: Object.keys(cust).length, repeat_customers: repeat,
      };
    },
  }),
];

await startServer({
  name: "easyappointments-mcp",
  version: VERSION,
  licence,
  readOnly: READ_ONLY,
  tools,
  instructions:
    "Easy!Appointments (online booking). Times are the business's local time, format YYYY-MM-DD HH:MM. Look up service and provider ids with the list tools. " +
    "Always check availability before booking, and confirm with the user before cancelling. " +
    "Tools marked [Pro] need a licence; if one returns the upgrade message, tell the user once and continue with free tools.",
});
