// /quota — Cuota restante de OpenCode Go, como comando slash de la TUI.
//
// Por qué aquí (parte TUI) y no como comando del servidor:
//   Los comandos del servidor actúan sobre la bandeja de la sesión. Un mensaje
//   sintético, por defecto, programa una ejecución del agente: el modelo
//   "responde" al informe y gasta cuota. Con resume:false no se ejecuta nada,
//   pero el mensaje tampoco se renderiza hasta que la sesión corra por otra
//   razón (quedará dormido en la bandeja). No existe "mostrar en el chat sin
//   ejecutar el modelo". Un comando puramente visual pertenece a la TUI: se
//   ejecuta en la terminal, muestra el informe en un diálogo local y no toca
//   la sesión ni la cuota — coste 0, visualización inmediata.
//
// Cómo funciona:
//   1. Registra el comando slash /quota (context.keymap.layer + slash.name).
//   2. Al ejecutarlo consulta los medidores REALES de tu suscripción Go mediante
//      el endpoint del servidor `/api/experimental/usage/limits` (lo invoca a
//      través del CLI `opencode api`, que resuelve puerto y autenticación):
//      ventana rolling (~5h), semanal y mensual — % usado, límite y cuándo reinicia.
//   3. Muestra el informe en un diálogo de la TUI (Enter/Escape para cerrar).
//   4. Idioma del sistema: se detecta con Intl.DateTimeFormat().resolvedOptions()
//      .locale (p. ej. "es-ES" → "es"); los textos salen de STRINGS (en/es) y
//      las fechas se formatean con el locale del sistema. Fallback: inglés.
//
// Sin contaje local: el gasto por modelo se consulta en la Consola
// (opencode.ai → Activity › Usage). El informe solo muestra porcentajes y fechas.
//
// Colocación: ~/.config/opencode/plugins/quota-tracker/tui.ts
import { Plugin } from "@opencode/plugin/tui"
import { spawn } from "node:child_process"

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

type Meter = { percent: number; limited: boolean; resetsAt: number }

type UsageLimitsData = {
  workspace?: { name?: string }
  go?: { rolling?: Meter; weekly?: Meter; monthly?: Meter }
}

// ---------------------------------------------------------------------------
// i18n — el informe sigue el idioma del sistema (inglés por defecto)
// ---------------------------------------------------------------------------

type MeterParts = {
  label: string
  bar: string
  pct: number
  remaining: number
  duration: string
  date: string
  limited: boolean
}

type Strings = {
  commandTitle: string
  group: string
  reportTitle: string
  labels: { rolling: string; weekly: string; monthly: string }
  now: string
  noData: (label: string) => string
  meter: (p: MeterParts) => string
  workspaceSuffix: (name: string) => string
  errorReport: string
  errorHint: string
  commandFailed: (message: string) => string
}

const STRINGS: Record<string, Strings> = {
  en: {
    commandTitle: "OpenCode Go quota (5h window, weekly and monthly)",
    group: "Quota",
    reportTitle: "📊 OpenCode Go quota",
    labels: { rolling: "5h window", weekly: "Weekly", monthly: "Monthly" },
    now: "now",
    noData: (label) => `${label.padEnd(12)} no data`,
    meter: (p) =>
      `${p.label.padEnd(12)} [${p.bar}] ${p.pct}% used · ${p.remaining}% left · resets in ${p.duration} (${p.date})` +
      (p.limited ? "  ⚠️ LIMIT REACHED" : ""),
    workspaceSuffix: (name) => ` — workspace "${name}"`,
    errorReport: "⚠️ Could not fetch your real OpenCode Go quota.",
    errorHint: "Check that the service is running: `opencode service status`",
    commandFailed: (message) => `⚠️ /quota failed: ${message}`,
  },
  es: {
    commandTitle: "Cuota OpenCode Go (ventana 5h, semanal y mensual)",
    group: "Cuota",
    reportTitle: "📊 Cuota OpenCode Go",
    labels: { rolling: "Ventana 5h", weekly: "Semanal", monthly: "Mensual" },
    now: "ahora",
    noData: (label) => `${label.padEnd(12)} sin datos`,
    meter: (p) =>
      `${p.label.padEnd(12)} [${p.bar}] ${p.pct}% usado · queda ${p.remaining}% · reinicia en ${p.duration} (${p.date})` +
      (p.limited ? "  ⚠️ LÍMITE ALCANZADO" : ""),
    workspaceSuffix: (name) => ` — workspace "${name}"`,
    errorReport: "⚠️ No se pudo consultar la cuota real de OpenCode Go.",
    errorHint: "Comprueba que el servicio funciona: `opencode service status`",
    commandFailed: (message) => `⚠️ /quota falló: ${message}`,
  },
}

// Locale del runtime (p. ej. "es-ES"); el idioma es su primera subetiqueta BCP-47.
// Si no hay traducción para ese idioma, se cae al inglés.
function detectLanguage(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    const lang = locale.split("-")[0]?.toLowerCase()
    if (lang && lang in STRINGS) return lang
  } catch {}
  return "en"
}

const t = STRINGS[detectLanguage()] ?? STRINGS.en

// ---------------------------------------------------------------------------
// Consulta de los medidores reales de OpenCode Go
// ---------------------------------------------------------------------------

const LIMITS_PATH = "/api/experimental/usage/limits"

function runOnce(
  bin: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ ok: true; stdout: string } | { ok: false; err: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, ["api", "get", LIMITS_PATH], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch (e) {
      resolve({ ok: false, err: String((e as Error)?.message ?? e) })
      return
    }
    let out = ""
    let errOut = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
    }, timeoutMs)
    child.stdout?.on("data", (d) => (out += d))
    child.stderr?.on("data", (d) => (errOut += d))
    child.on("error", (e) => {
      clearTimeout(timer)
      resolve({ ok: false, err: String((e as Error)?.message ?? e) })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ ok: true, stdout: out })
      else resolve({ ok: false, err: (errOut || out).trim().slice(0, 200) })
    })
  })
}

async function fetchUsageLimits(cwd: string): Promise<{ data: UsageLimitsData | null; error?: string }> {
  // "opencode" del PATH; si no, el propio binario que ejecuta la TUI.
  const bins = [process.env["OPENCODE_BIN"] ?? "opencode", process.execPath]
  let lastErr = ""
  for (const bin of bins) {
    if (!bin) continue
    const r = await runOnce(bin, cwd, 20_000)
    if (!r.ok) {
      lastErr = r.err
      continue
    }
    try {
      const s = r.stdout
      const i = s.indexOf("{")
      if (i < 0) {
        lastErr = "salida sin JSON"
        continue
      }
      const parsed = JSON.parse(s.slice(i))
      return { data: (parsed?.data ?? null) as UsageLimitsData | null }
    } catch {
      lastErr = "salida ilegible del CLI"
    }
  }
  return { data: null, error: lastErr || "no se pudo ejecutar `opencode api`" }
}

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

function pctBar(p: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round((p / 100) * width)))
  return "█".repeat(filled) + "░".repeat(width - filled)
}

function fmtRemaining(ms: number): string {
  if (ms <= 0) return t.now
  const totalMin = Math.floor(ms / 60_000)
  const d = Math.floor(totalMin / 1440)
  const h = Math.floor((totalMin % 1440) / 60)
  const m = totalMin % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m`
  return "<1m"
}

function fmtReset(ts: number): string {
  // Locale undefined = formato de fecha del sistema (mismo origen que el idioma).
  return new Date(ts).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function meterLine(label: string, meter: Meter | undefined): string {
  if (!meter) return t.noData(label)
  return t.meter({
    label,
    bar: pctBar(meter.percent),
    pct: Math.round(meter.percent),
    remaining: Math.max(0, Math.round(100 - meter.percent)),
    duration: fmtRemaining(meter.resetsAt - Date.now()),
    date: fmtReset(meter.resetsAt),
    limited: meter.limited,
  })
}

// ---------------------------------------------------------------------------
// Informe
// ---------------------------------------------------------------------------

async function buildReport(cwd: string): Promise<string> {
  const { data, error } = await fetchUsageLimits(cwd)

  if (data) {
    const ws = data.workspace?.name ? t.workspaceSuffix(data.workspace.name) : ""
    const lines = [
      `${t.reportTitle}${ws}`,
      "",
      meterLine(t.labels.rolling, data.go?.rolling),
      meterLine(t.labels.weekly, data.go?.weekly),
      meterLine(t.labels.monthly, data.go?.monthly),
    ]
    return lines.join("\n")
  }

  return [
    t.errorReport,
    ...(error ? [`   (${error})`] : []),
    `   ${t.errorHint}`,
  ].join("\n")
}

// ---------------------------------------------------------------------------
// Comando slash de la TUI
// ---------------------------------------------------------------------------

export default Plugin.define({
  id: "quota-tracker.tui",
  setup(context) {
    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "quota.tracker",
          title: t.commandTitle,
          group: t.group,
          palette: true,
          slash: { name: "quota" },
          enabled: () => true,
          run: async () => {
            const location = context.location ?? context.data.location.default()
            let text: string
            try {
              text = await buildReport(location.directory)
            } catch (e) {
              text = t.commandFailed(String((e as Error)?.message ?? e))
            }
            await context.ui.dialog.alert({ title: t.reportTitle, message: text })
          },
        },
      ],
    }))
  },
})
