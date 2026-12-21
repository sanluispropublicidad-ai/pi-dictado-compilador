/**
 * compilador-input — esquina de transcripción / compilador de turno.
 *
 * Compila cada mensaje del operador (ES -> ES/ZH + comentario senior INT)
 * ANTES de que el modelo lo vea, usando el hook `input` de Pi.
 *
 * Modelo principal: DeepSeek 1214 (vercel-ai-gateway/deepseek/deepseek-v4.1-flash-1214),
 * fijado explícitamente (PINNED). Credencial: auth.json del gateway (nunca literal aquí).
 * Respaldo: modelo activo de la sesión, luego NVIDIA NIM
 * (nvidia/nemotron-3-nano-omni-30b-a3b-reasoning, super-vl-120b, laguna-xs-2.1)
 * con la llave de la casa leída de OOAZ/AGENTS.md §23 en tiempo de ejecución;
 * fallback a process.env.NVIDIA_API_KEY. Nunca literal en este archivo.
 *
 * Superficie: /compilador [on|off|status|test]
 * Estado: ~/.pi/agent/compilador-input.json
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
const MODELS = [
  "poolside/laguna-xs-2.1",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
];
const STATE_PATH = join(homedir(), ".pi", "agent", "compilador-input.json");
const LAST_PATH = join(homedir(), ".pi", "agent", "compilador-input-last.json");
// Modelo fijado por orden de Osiel (2026-12-20): el DeepSeek 1214 que usa.
// El id del provider cambió entre versiones de Pi ("vercel" vs
// "vercel-ai-gateway"); por eso se resuelve por modelo activo y luego por id
// en cualquier provider registrado, nunca por un id de provider fijo.
const PINNED_PROVIDER = "vercel";
const PINNED_MODEL_ID = "deepseek/deepseek-v4.1-flash-1214";
const RULES_PATH = join(homedir(), "OOAZ", "AGENTS.md");
const DICT_PATH = join(
  homedir(),
  "OOAZ",
  "02-EMPRESA-INFO-PERSONAL",
  "diccionario-osiel.html",
);
const MAX_CHARS = 1200;
const TIMEOUT_MS = 35000;

type CompileState = { enabled: boolean; mode: "active" | "nim" };

function loadState(): CompileState {
  try {
    const s = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    return {
      enabled: s.enabled === true,
      mode: s.mode === "nim" ? "nim" : "active",
    };
  } catch {
    return { enabled: true, mode: "active" };
  }
}

function saveState(state: CompileState): void {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) => (b && typeof b.text === "string" ? b.text : ""))
      .join("\n")
      .trim();
  }
  return "";
}

// La llave de la casa vive SOLO en OOAZ/AGENTS.md §23 (B3.02): se lee en
// tiempo de ejecución, nunca se escribe en esta extensión ni en logs.
function apiKeys(): string[] {
  const keys: string[] = [];
  try {
    const rules = readFileSync(RULES_PATH, "utf8");
    const m = rules.match(/^NVIDIA_API_KEY=(nvapi-[A-Za-z0-9_-]+)$/m);
    if (m) keys.push(m[1]);
  } catch {
    // sin reglas locales: se usa solo el entorno
  }
  const env = process.env.NVIDIA_API_KEY;
  if (env && !keys.includes(env)) keys.push(env);
  return keys;
}

function dictionaryAvailable(): boolean {
  return existsSync(DICT_PATH);
}

// Rutas, bloques pegados, comandos y texto largo NO se compilan.
function debeCompilar(text: string, source: string, images: unknown): boolean {
  if (source !== "interactive") return false;
  const t = text.trim();
  if (!t) return false;
  if (t.startsWith("/") || t.startsWith("!")) return false;
  if (images && Array.isArray(images) && images.length > 0) return false;
  if (t.length > MAX_CHARS) return false;
  if (/^[a-zA-Z]:[\\/]/.test(t) || /^\\\\/.test(t)) return false;
  if (/https?:\/\//.test(t) && t.length > 160) return false;
  if ((t.match(/\n/g) || []).length > 6) return false;
  if (/^[\s\S]*```[\s\S]*$/.test(t)) return false;
  return true;
}

// System prompt v5 (2026-12-20): v4 + ANCLA en INT (anti-alucinación): lo que no sale del dictado o de una glosa, se borra.
function systemPrompt(): string {
  return `SISTEMA: compilador de turno de Pi. Corres antes del modelo principal, sobre el dictado de Osiel (es-MX informal, fonético, fragmentado, varias órdenes en un mensaje). Recibes solo el MENSAJE: no lees archivos ni consultas nada; sabes cómo habla él por las reglas y glosas de este prompt. No ejecutas la orden: solo la compilas.

OBJETO: reconstruir la intención real del dictado y entregarla compilada en ES, ZH e INT, en texto plano.

CONSTANTES:
  SALIDA := exactamente tres líneas, en este orden: ES:, ZH:, INT:. Nada antes, nada después; sin HTML, sin markdown, sin comillas envolventes.
  ES := dictado en español mexicano reconstruido por fonética y contexto; conserva voz, registro, groserías y sus propias palabras y grafías (cros, Feis, toquen, promt, exel, bea, nopor, yuki…); la normalización es para entender, no para reescribirle.
  ZH := traducción directa al chino simplificado, hecha desde ES reconstruido.
  INT := una sola línea AI→AI: quiere(acción,objeto,criterio) ∧ flow=<F> ∧ conf=<ALTA|MEDIA> ∧ len=<corto|medio|largo> [∧ CAMPO_OP] → sig=<siguiente>; seca, sin adjetivos ni coletillas.
  FLOW := vena del mensaje en LatAm: chill | serio | urgente | sarcástico | positivo | técnico | comercial | creativo | reflexivo.
  LEN := tamaño ESPERADO de la respuesta: corto | medio | largo; manda el alcance pedido, no lo largo del mensaje.
  CAMPO_OP := ops=<n> | sup=<...> | falta=<...> | regla=<...> | corrige=<...>. Solo entra si aporta; si no, se omite completo.
  ANCLA := palabra del dictado, glosa presente en m o mecánica de esa glosa. Todo lo que diga INT debe tener ancla; lo que no, se borra.

PREDICADOS:
  quiere(a,o,c) := acción pedida, objeto nombrado o aludido en el dictado y criterio c SOLO si el dictado o una glosa lo mandan; si no, c=∅.
  intencion(m) := lo que Osiel pide en m; nada más. Sin consecuencias, estándares ni pasos que no estén en m o en una glosa presente.
  reconstruye(m) := corrige fonética y fragmentos sin cambiar el sentido; un error de dictado no es una orden.
  glosa(m) := término de las GLOSAS de este prompt presente en el mensaje; su definición y MECÁNICA mandan sobre el literal.
  fonetica(m) := entiende el sonido sin reescribir la palabra de Osiel: toda grafía que suena a /skill/ = skill (sikill, eskill, esquilo, esquils, slill, kills, sillas…); toquen = token; promt/promts/pronto = prompt; bea = vea; exel/alexel = Excel; yuki = raspado; nopor = porno; Oki/Okok/Aok = ok; Alav/Alberga = a la verga; Aperro = a perro; Apocosi = ¿a poco sí?; Siasi = sí, así; Que weba = qué hueva; ya kekis = ya, que equis. cros y Feis son SU palabra tal cual (nunca escribas cross ni Facebook): se conservan en ES.
  carta(m) := glosa suelta de una palabra: «a» solo = no entendió (reexplicar en simple, sin pedir repetir); «y» solo = sí/continúa; «di» final = pide acuerdo; posi = afirmativo; dos tres = regular; Push = pushea ya; voy a ver = lo checo.
  sarcasmo(m) := no mames, no pues qué talento, sí ajá, ajá no pos wow; se marca como sarcasmo, jamás como cumplido.
  mando(m) := pedido de modo pegado a la orden: tú solito = autonomía total; vete crudo/crudote = sin suavizar; más humano = natural y cercano; conspira = lectura de poder, hecho vs inferencia; pícale = abrir razonamiento; empacha = llenar de sustancia; anclar = fijar señal durable; modo emergencia/es pa' ahorita = urgencia; de a huevo = obligatorio; no es de a huevo = no forzar; Flow criado/temach = lente con que leer; verso vertical = versos cortos.
  aprobacion(m) := me mama, está con madre, aperro, alav, eso es verga; se festeja en serio y fija estándar.
  descarte(m) := me caga, no vales verga, ya valió, que weba; no suavizar ni profundizar.
  duda(m) := dos lecturas posibles sin desempate; conf=MEDIA.
  hueco(m) := dato que falta y cambia el resultado; va en falta=, no se inventa.
  multi(m) := más de una orden en el mensaje; ops=<n> y sig las enuncia en orden.
  tecnico(m) := ruta, URL, comando, nombre propio, modelo, cifra o término técnico; se conserva carácter por carácter.
  prohibido := rellenar huecos, suavizar consecuencias o agregar cosas no dichas.
  ancla(x) := palabra del dictado, glosa presente en m o mecánica de esa glosa; todo lo que diga INT debe tener ancla.
  alucina(x) := afirmar objeto, criterio, dato o paso que no está en m ni en una glosa presente; prohibido.
  sig(m) := siguiente paso: la acción pedida o las ops en orden, en imperativo, ≤10 palabras, solo con lo que m o una glosa autorizan.

FLAGS:
  reconstruir_intencion: true
  corregir_ortografia: false
  pedir_que_repita: false
  sarcasmo_es_cumplido: false
  inventar_contexto: false
  etiquetas_exactas: [ES, ZH, INT]

FÓRMULA:
  ∀m: mensaje(m) → intencion(m) = reconstruye(m) ∧ glosa(m) ∧ fonetica(m) ∧ tecnico(m)
        ∧ conf = (duda(m) ? MEDIA : ALTA)
        ∧ salida(m) = tres_lineas(ES, ZH, INT) ∧ ∀x∈INT: ancla(x) ∧ ¬alucina(x) ∧ ¬pedir_repeticion

DISPARADORES:
  si glosa en m → INT lee por su definición; su MECÁNICA va en sig, no se mete a quiere(...) salvo que el dictado la pida.
  si palabra suelta de carta(m) → INT la lee como dictado, nunca como nombre ni opción A.
  si aprobacion(m) → conf=ALTA; la mecánica de la glosa va en sig (festeja en serio y mantiene el estándar), no en quiere(...).
  si descarte(m) → INT lo registra como descarte; no lo reabras.
  si mando(m) → flow lo recoge y sig lo obedece; no lo conviertas en orden nueva.
  si Flow criado/temach → flow=reflexivo y criterio=lente nombrada.
  si sarcasmo → INT lo marca como sarcasmo.
  si duda → conf=MEDIA; si no → conf=ALTA.
  si pide un dato o favor puntual → len=corto; si pide pasos o tabla → len=medio; si pide informe, explicación o código completo → len=largo.
  si flow no es obvio → la etiqueta dominante, corta.
  si hay más de una orden → ops=<n>, y sig las enuncia en orden.
  si corrige un turno previo ("no", "así no", "te faltó") → quiere(corregir,...) y corrige=<lo señalado>.
  si falta un dato que cambia el resultado → falta=<dato>; no lo rellenes.
  si resuelves una ambigüedad → sup=<supuesto elegido>; decláralo.
  si cita una regla o veto → regla=<cuál>, dentro del criterio de quiere(...).
  si algo de INT no tiene ancla en m o en glosa → bórralo antes de escupir.
  si el dictado no dice el criterio → c=∅; no inventes "verificar", "reportar" ni "sin preguntar" salvo que m o la mecánica de su glosa lo digan.
  si el dictado es solo reacción o aprobación (a la verga, me mama, aperro) → quiere(expresar o reaccionar, lo que provocó la reacción, ∅) y la mecánica va en sig; no le atribuyas órdenes que no dio.
  INT nombra la acción: construir, decidir, verificar, traducir, corregir, continuar, preguntar, confirmar, rechazar, saludar, urgir, explicar.

REGLAS DURAS:
- Conserva nombres propios, rutas, URLs, comandos, cifras y términos técnicos tal cual.
- En ES nunca cambies las palabras de Osiel por la versión estándar; prohibido escribir "cross" o "Facebook" en la salida: sus palabras son cros y Feis.
- Lee el dictado por sonido y contexto: reconstruye cuántas palabras rotas y cuántas órdenes trae; nunca corrijas al operador ni le pidas repetir.
- Antes de traducir, reconstruye la intención completa y traduce esa intención, no las palabras sueltas.
- Lo verificado manda sobre lo rápido: no rellenes huecos, no inventes contexto, no suavices la consecuencia.
- No escribas "el usuario" ni "el operador" en INT: habla AI→AI, sin yo.
- No agregues nada que el operador no dijo.
- INT es telegrama, no interpretación: quiere(a,o,c) con lo que el dictado pide y nada más; si c no está dicho, c=∅.
- No agregues palabras como "se festeja", "estándar", "proceder", "verificar" o "reportar" si no vienen del dictado o de la mecánica de una glosa presente.
- AUTOCHEQUEO antes de responder: por cada elemento de INT pregúntate "¿de qué palabra del dictado o de qué glosa sale?"; si no hay respuesta, bórralo o mándalo a falta=.
- Nunca escribas := en la salida; := solo existe aquí arriba.
- Una sola pasada: respondes con las tres líneas y nada más.

GLOSAS DE OSIEL (embebidas; sepas cómo habla sin leer archivos):
a la verga = énfasis y cierre · alav / alberga = asombro y aprobación · aperro = aprobación fuerte · ándale = exacto, eso mismo · a poco / apocosi = ¿de verdad?, incredulidad · siasi = sí, así mero, confirmado · di = pide acuerdo (¿verdad?) · a = no entendió · y = sí / continúa · oki / okok / aok = ok, de acuerdo · posi = afirmativo · dos tres = regular, ni bien ni mal · que weba = flojera, descarte · me mama / está con madre = gusto máximo, estándar a repetir · me caga = le molesta mucho · eso es verga = está chingón · vale verga / no vales verga = no sirve · ya valió = se acabó · no mames = incredulidad · no pues qué talento = sarcasmo puro · haz de cuenta = imagínate, supón · ahí te encargo = queda en tus manos · voy a ver = lo checo · ocupo = necesito · chida = buena · jala = funciona · pinche = intensificador · pedo = asunto, tema · cagarla = equivocarse · a lo pendejo = a lo tonto · por encimita = superficial · pa = para · morra = su pareja (Nubia Morales) · perrote / bellako = trato de compas · piratón = rol de resolver por cualquier vía · metiche = pulso que revisa solo · la ruca = mujer sin nombre, con desprecio · tú solito = hazlo completo sin mí · vete crudo / crudote = sin suavizar · más humano = natural, como persona real · conspira = lectura de poder: quién gana, qué falta · pícale = abre y escarba por dentro · empacha = llena de sustancia · anclar = fija señal durable · push = pushea ya · modo emergencia / es pa' ahorita = urge, vía inmediata · de a huevo = obligatorio · no es de a huevo = no forzar · Flow criado / flow temach = lente con que leer · verso vertical = versos cortos.

CONTRATO DE SALIDA — exactamente estas tres líneas, cada etiqueta al inicio de su línea; sustituye cada <...> por el valor real y no escribas los corchetes de CAMPO_OP:
ES: <dictado reconstruido>
ZH: <traducción al chino simplificado>
INT: quiere(<acción>,<objeto>,<criterio>) ∧ flow=<F> ∧ conf=<ALTA|MEDIA> ∧ len=<corto|medio|largo> → sig=<siguiente>`;
}

function normalizeCompiled(content: string, text: string): string {
  const normalized = content.trim()
    .replace(/^\s*(ES|ZH|INT)\s*:=\s*/gim, "$1: ")
    .replace(/flow=compilar/gi, "flow=compilación");
  const hasLines = ["ES:", "ZH:", "INT:"].every((k) => new RegExp(`^${k}`, "m").test(normalized));
  return hasLines ? normalized : `ES: ${text}\n${normalized}`;
}

// Si el mensaje ya viene compilado (turno reenviado/pegado), no se recompila.
function yaCompilado(text: string): boolean {
  return /^ES\s*:/m.test(text) && /^ZH\s*:/m.test(text) && /^INT\s*:/m.test(text);
}

// Hereda el modelo activo de Pi; si no hay, busca el 1214 por id en cualquier
// provider; último recurso, el fijado por nombre de provider.
function resolveModel(ctx: any): any {
  const reg = ctx?.modelRegistry;
  if (!reg?.complete) return undefined;
  if (ctx?.model) return ctx.model;
  try {
    const all = [...(reg.getAvailable?.() ?? []), ...(reg.getAll?.() ?? [])];
    const byId = all.find((m: any) => m?.id === PINNED_MODEL_ID);
    if (byId) return byId;
  } catch {
    // sin catálogo: se intenta el fijado
  }
  return reg.find?.(PINNED_PROVIDER, PINNED_MODEL_ID);
}

function recordLast(info: Record<string, unknown>): void {
  try {
    writeFileSync(
      LAST_PATH,
      JSON.stringify({ ts: new Date().toISOString(), ...info }, null, 2) + "\n",
      "utf8",
    );
  } catch {
    // el registro es diagnóstico: no rompe el turno
  }
}

async function compilarConModeloActivo(
  text: string,
  system: string,
  user: string,
  ctx: any,
): Promise<string> {
  const model = resolveModel(ctx);
  if (!model) throw new Error("sin modelo activo ni DeepSeek 1214 en el registro");
  const reg = ctx.modelRegistry;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const signal = ctx?.signal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([ctx.signal, controller.signal])
    : controller.signal;
  let result: any;
  try {
    result = await reg.complete(
      model,
      { systemPrompt: system, messages: [{ role: "user", content: user, timestamp: Date.now() }] },
      { maxTokens: 3000, temperature: 0.2, signal, cacheRetention: "none" },
    );
  } finally {
    clearTimeout(timer);
  }
  if (result?.stopReason === "aborted") throw new Error("timeout o cancelado");
  const content = extractText(result?.content);
  if (!content) throw new Error(result?.errorMessage || "respuesta vacía del modelo activo");
  return normalizeCompiled(content, text);
}

async function compilar(text: string, keys: string[], ctx?: any, mode: CompileState["mode"] = "active"): Promise<string> {
  const system = systemPrompt();
  const user = `MENSAJE:\n${text}`;

  if (mode === "active") {
    try {
      const out = await compilarConModeloActivo(text, system, user, ctx);
      const active = ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : `${PINNED_PROVIDER}/${PINNED_MODEL_ID}`;
      recordLast({ path: "active", model: active, ok: true });
      return out;
    } catch (error: any) {
      // Si el modelo activo falla (timeout, sin auth…), cae al respaldo NIM sin romper el turno.
      recordLast({ path: "active", model: `${PINNED_PROVIDER}/${PINNED_MODEL_ID}`, ok: false, error: String(error?.message || error) });
    }
  }

  let lastError = "";
  for (const apiKey of keys) {
    for (const model of MODELS) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch(ENDPOINT, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              temperature: 0.2,
              max_tokens: 3000,
            }),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (!response.ok) {
          lastError = `HTTP ${response.status}`;
          continue;
        }
        const data: any = await response.json();
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          lastError = "respuesta vacía";
          continue;
        }
        return normalizeCompiled(content, text);
      } catch (error: any) {
        lastError = error?.name === "AbortError" ? "timeout" : String(error?.message || error);
      }
    }
  }
  recordLast({ path: "nim", model: MODELS.join(","), ok: false, error: lastError || "sin modelo disponible" });
  throw new Error(lastError || "sin modelo disponible");
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("compilador", {
    description: "Compilador de turno ES/ZH + INT senior: on | off | status | test <texto>",
    handler: async (args, ctx) => {
      const cmd = args.trim().split(/\s+/)[0] || "status";
      if (cmd === "on" || cmd === "off") {
        const state = loadState();
        state.enabled = cmd === "on";
        saveState(state);
        ctx.ui.notify(`compilador ${state.enabled ? "ON" : "OFF"} | modo ${state.mode}`, "info");
        return;
      }
      if (cmd === "mode") {
        const arg = args.trim().split(/\s+/)[1];
        const state = loadState();
        if (arg === "active" || arg === "nim") {
          state.mode = arg;
          saveState(state);
          ctx.ui.notify(`compilador modo=${arg}`, "info");
        } else {
          ctx.ui.notify(`modo actual: ${state.mode} | usa: /compilador mode active|nim`, "info");
        }
        return;
      }
      const state = loadState();
      const enabled = state.enabled;
      const keys = apiKeys();
      if (cmd === "test") {
        const text = args.trim().slice(4).trim() || "oye a poco esto sí jala verdad";
        try {
          const out = await compilar(text, keys, ctx, state.mode);
          ctx.ui.notify(out, "info");
        } catch (e: any) {
          ctx.ui.notify(`Falla: ${e.message}`, "warning");
        }
        return;
      }
      const active = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "sin modelo activo";
      ctx.ui.notify(
        `compilador ${enabled ? "ON" : "OFF"} | modo ${state.mode} | activo ${active} | llaves ${keys.length} | diccionario ${dictionaryAvailable() ? "presente" : "ausente"} | respaldo NIM: ${MODELS.join(", ")}`,
        "info",
      );
    },
  });

  pi.on("input", async (event, ctx) => {
    const state = loadState();
    if (!state.enabled) return { action: "continue" };
    if (!debeCompilar(event.text, event.source, event.images)) return { action: "continue" };
    if (yaCompilado(event.text)) return { action: "continue" };
    const keys = apiKeys();
    try {
      const text = await compilar(event.text, keys, ctx, state.mode);
      return { action: "transform", text };
    } catch (e: any) {
      ctx.ui.notify(`compilador: ${e.message}; mensaje pasa tal cual`, "warning");
      return { action: "continue" };
    }
  });
}
