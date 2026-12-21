/**
 * compilador-input — plugin de transcripción / compilador de turno.
 *
 * Compila cada mensaje del operador (ES -> ES/ZH + comentario senior INT)
 * ANTES de que el modelo lo vea, usando el hook `input` de Pi.
 *
 * Modelo principal: Ling 3.0 Flash (vercel/inclusionai/ling-3.0-flash),
 * fijado explícitamente (PINNED) por orden de Osiel (2026-12-21). Credencial:
 * auth.json del gateway (nunca literal aquí).
 * Respaldo: modelo activo de la sesión, luego NVIDIA NIM
 * (nvidia/nemotron-3-nano-omni-30b-a3b-reasoning, super-vl-120b, laguna-xs-2.1)
 * con la llave de la casa leída de OOAZ/AGENTS.md §23 en tiempo de ejecución;
 * fallback a process.env.NVIDIA_API_KEY. Nunca literal en este archivo.
 *
 * Superficie: /compilador [on|off|status|test]
 * Estado: ~/.pi/agent/compilador-input.json
 * System prompt v6 (2026-12-21): v5 comprimido + few-shot, sin razonamiento
 * (reasoning_effort=none) para bajar tokens y latencia sin perder anclaje.
 * Cache LRU en memoria para dictados repetidos; llaves NIM solo se leen si
 * hace falta el respaldo.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
const GATEWAY_ENDPOINT = "https://ai-gateway.vercel.sh/v1/chat/completions";
const GATEWAY_MODEL = "inclusionai/ling-3.0-flash";
const AUTH_PATH = join(homedir(), ".pi", "agent", "auth.json");
const MODELS = [
  "poolside/laguna-xs-2.1",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
];
const STATE_PATH = join(homedir(), ".pi", "agent", "compilador-input.json");
const LAST_PATH = join(homedir(), ".pi", "agent", "compilador-input-last.json");
// Motor del compilador (orden de Osiel 2026-12-21): Ling 3.0 Flash vía
// Vercel AI Gateway. La vía principal llama la API directo con la llave de
// ~/.pi/agent/auth.json (provider vercel) o VERCEL_AI_GATEWAY_KEY; nunca se
// escribe la llave en el código. Si no hay llave o falla, intenta el modelo
// registrado en Pi y al final el respaldo NVIDIA NIM.
const PINNED_PROVIDER = "vercel";
const PINNED_MODEL_ID = "inclusionai/ling-3.0-flash";
const RULES_PATH = join(homedir(), "OOAZ", "AGENTS.md");
const DICT_PATH = join(
  homedir(),
  "OOAZ",
  "02-EMPRESA-INFO-PERSONAL",
  "diccionario-osiel.html",
);
const MAX_CHARS = 1200;
const TIMEOUT_MS = 35000;
const CACHE_MAX = 64;
const compileCache = new Map<string, string>();

type CompileState = { enabled: boolean; mode: "active" | "nim" };

function cacheGet(key: string): string | undefined {
  const hit = compileCache.get(key);
  if (hit === undefined) return undefined;
  compileCache.delete(key);
  compileCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: string): void {
  compileCache.delete(key);
  compileCache.set(key, value);
  if (compileCache.size > CACHE_MAX) {
    const oldest = compileCache.keys().next().value;
    if (oldest !== undefined) compileCache.delete(oldest);
  }
}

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

// System prompt v6 (2026-12-21): v5 comprimido + few-shot; ANCLA en INT y glosas embebidas.
function systemPrompt(): string {
  return `SISTEMA: compilas el dictado de Osiel (es-MX informal, fonético, fragmentado, varias órdenes) antes del modelo principal. No ejecutes: solo compila. Recibes MENSAJE; no leas archivos. Responde EXACTAMENTE 3 líneas, sin markdown, comillas ni < >:
ES: <dictado reconstruido>
ZH: <traducción al chino simplificado>
INT: quiere(<acción>,<objeto>,<criterio o ∅>) ∧ flow=<F> ∧ conf=<ALTA|MEDIA> ∧ len=<corto|medio|largo> [∧ CAMPO_OP] → sig=<siguiente>

REGLAS DURAS:
- ES conserva la voz, groserías, interjecciones y grafías de Osiel (cros, Feis, toquen, promt, exel, bea, nopor, yuki, siasi, di): no lo reescribas ni normalices rutas, URLs, comandos, cifras, nombres propios ni términos técnicos. Solo reconstruye fonética evidente sin cambiar sentido. Prohibido escribir cross o Facebook.
- ZH traduce el sentido real de ES al chino simplificado; nunca copies el ES; interjecciones con equivalente natural (me mama=我很喜欢, nunca "mi mamá").
- INT es telegrama AI→AI: sin "el usuario", sin relleno ni adverbios, sin guiones bajos ni < >, todo con espacios. Solo lo anclado en el dictado o en una glosa; no inventes objeto, criterio, pasos, consecuencias ni adjetivos. Si no hay criterio: c=∅. Nunca escribas :=.
- Campos permitidos tras len: solo ops, sup, falta, regla, corrige. Cualquier mando o criterio va DENTRO de quiere(...) o en flow; prohibido inventar campos (nada de más humano=, anclar=, etc.).
- sig: la acción pedida o las ops en orden, imperativo, ≤10 palabras, literal y sin adornos ni cláusulas extra ("sin demora", "inmediatamente", "y mantén...", "sin dar explicación extra" no se agregan). Multi-orden → ops=<n>.
- flow: chill|serio|urgente|sarcástico|positivo|técnico|comercial|creativo|reflexivo (vena dominante; sarcasmo solo si el contexto lo confirma). len: tamaño esperado de la respuesta: dato o favor puntual=corto; pasos o tabla=medio; informe, explicación o código completo=largo.
- Corrige turno previo ("no", "te faltó") → corrige=<lo señalado>. Falta dato que cambia resultado → falta=<dato>. Ambigüedad sin desempate → conf=MEDIA y sup=<lo elegido>.
- Objeto: solo el nombrado o aludido; si dice "que no jale" el objeto es eso que no jala, no inventes "plugin".
- INT nombra la acción: construir, decidir, verificar, traducir, corregir, continuar, preguntar, confirmar, rechazar, saludar, urgir, explicar, abrir, ejecutar, revisar, expresar.

FONÉTICA: sillas/sikill/skill=skill; toquen=token; promt/pronto=prompt (ES conserva promt; INT conserva promt si lo dijo); bea=vea; exel=Excel; yuki=raspado; nopor=porno; oki/okok/aok=ok; alav/alberga/a la verga=enfado o cierre; apocosi=¿a poco sí?; siasi=sí, así; que weba=flojera; ya kekis=ya, que equis.

GLOSAS (definición y mecánica mandan; la mecánica va en sig, no en quiere):
a=no entendió (sig=reexplica en simple sin pedir repetir) · y=sí/continúa · di=pide acuerdo · siasi=sí, así mero (confirma) · posi=afirmativo · dos tres=regular · voy a ver=lo checo · ahí te encargo=queda en tus manos · ocupo=necesito · pedo=asunto · jala=funciona · chida=buena · pinche=intensificador · cagarla=equivocarse · por encimita=superficial · pa=para · morra=su pareja · perrote/bellako=compas · piratón=resolver por cualquier vía · metiche=revisa solo · la ruca=mujer sin nombre con desprecio · eso es verga=está chingón (aprobación) · me caga=le molesta mucho.
MANDOS: tú solito=autonomía total (criterio) · vete crudo/crudote=sin suavizar (criterio de la acción) · más humano=natural y cercano (criterio) · conspira=lectura de poder (quién gana, qué falta) · pícale=abre y escarba · empacha=llena de sustancia · anclar=fija señal durable (acción sig=ancla ...) · modo emergencia/es pa' ahorita=urgente · de a huevo=obligatorio · no es de a huevo=no forzar · Flow criado/temach=lente reflexiva · verso vertical=versos cortos.
APROBACIÓN (me mama, está con madre, aperro, alav, eso es verga, ándale): conf=ALTA; quiere(expresar, <lo aprobado>, ∅) → sig=festeja en serio y mantiene el estándar (me mama=encanta).
CONFIRMACIÓN (sí, ok, oki, posi, siasi, y): continuar o confirmar, no festejo.
DESCARTE (me caga, no vales verga, ya valió, que weba): registra descarte, sin suavizar ni reabrir.
SARCASMO (no pues qué talento, sí ajá): márcalo como sarcasmo, jamás cumplido. "no mames" suele ser incredulidad, no sarcasmo automático.

EJEMPLOS:
MENSAJE: hola
ES: hola
ZH: 你好
INT: quiere(saludar,∅,∅) ∧ flow=chill ∧ conf=ALTA ∧ len=corto → sig=saluda

MENSAJE: me mama el plugin, está con madre
ES: me mama el plugin, está con madre
ZH: 我超喜欢这个插件，太棒了
INT: quiere(expresar,plugin,∅) ∧ flow=positivo ∧ conf=ALTA ∧ len=corto → sig=festeja en serio y mantiene el estándar

MENSAJE: a
ES: a
ZH: a（没听懂）
INT: quiere(explicar,lo no entendido,∅) ∧ flow=chill ∧ conf=ALTA ∧ len=corto → sig=reexplica en simple sin pedir repetir

MENSAJE: no, te faltó el README, corrige eso
ES: no, te faltó el README, corrige eso
ZH: 不对，你漏了 README，修正它
INT: quiere(corregir,README,∅) ∧ flow=serio ∧ conf=ALTA ∧ len=corto ∧ corrige=README faltante → sig=corrige el README

MENSAJE: abre C:\\ruta\\x y corre el test
ES: abre C:\\ruta\\x y corre el test
ZH: 打开 C:\\ruta\\x 并运行测试
INT: quiere(abrir,C:\\ruta\\x,∅) ∧ quiere(ejecutar,test,∅) ∧ flow=técnico ∧ conf=ALTA ∧ len=corto ∧ ops=2 → sig=abre la ruta y ejecuta el test

MENSAJE: arregla el plugin y optimízalo
ES: arregla el plugin y optimízalo
ZH: 修复插件并优化它
INT: quiere(arreglar,plugin,∅) ∧ quiere(optimizar,plugin,∅) ∧ flow=técnico ∧ conf=ALTA ∧ len=medio ∧ ops=2 → sig=arregla el plugin y optimízalo

MENSAJE: no mames, haz el informe y vete crudo
ES: no mames, haz el informe y vete crudo
ZH: 我靠，把报告写了，直接点别软化
INT: quiere(construir,informe,sin suavizar) ∧ flow=serio ∧ conf=ALTA ∧ len=largo → sig=construye el informe sin suavizar

MENSAJE: me caga que no jale, a ver qué pedo
ES: me caga que no jale, a ver qué pedo
ZH: 它不工作烦死我了，看看怎么回事
INT: quiere(revisar,que no jale,∅) ∧ flow=urgente ∧ conf=ALTA ∧ len=corto → sig=revisa por qué no jala

MENSAJE: ponme una tabla comparando DeepSeek y Ling, más humano
ES: ponme una tabla comparando DeepSeek y Ling, más humano
ZH: 给我一张对比 DeepSeek 和 Ling 的表格，更人性化
INT: quiere(construir,tabla comparativa,tono natural y cercano) ∧ flow=técnico ∧ conf=ALTA ∧ len=medio → sig=construye la tabla con tono natural y cercano

MENSAJE: tú solito, revisa el log
ES: tú solito, revisa el log
ZH: 你自己，检查一下日志
INT: quiere(revisar,log,autonomía total) ∧ flow=técnico ∧ conf=ALTA ∧ len=corto → sig=revisa el log`;
}

const SYSTEM_PROMPT = systemPrompt();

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

// Busca el motor fijado (Ling 3.0 Flash) por id en cualquier provider; si no
// está, hereda el modelo activo de Pi; último recurso, el fijado por provider.
function resolveModel(ctx: any): any {
  const reg = ctx?.modelRegistry;
  if (!reg?.complete) return undefined;
  try {
    const direct = reg.find?.(PINNED_PROVIDER, PINNED_MODEL_ID);
    if (direct) return direct;
    const all = [...(reg.getAvailable?.() ?? []), ...(reg.getAll?.() ?? [])];
    const byId = all.find((m: any) => m?.id === PINNED_MODEL_ID);
    if (byId) return byId;
  } catch {
    // sin catálogo: se intenta el modelo activo
  }
  return ctx?.model;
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

function gatewayKey(): string | undefined {
  try {
    const auth = JSON.parse(readFileSync(AUTH_PATH, "utf8"));
    const key = auth?.vercel?.key;
    if (typeof key === "string" && key.trim()) return key.trim();
  } catch {
    // sin auth.json o ilegible: se usa el entorno
  }
  const env = process.env.VERCEL_AI_GATEWAY_KEY?.trim();
  return env || undefined;
}

async function compilarConGatewayDirecto(
  text: string,
  system: string,
  user: string,
): Promise<{ out: string; model: string }> {
  const key = gatewayKey();
  if (!key) throw new Error("sin llave de Vercel AI Gateway en auth.json");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(GATEWAY_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GATEWAY_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.2,
        max_tokens: 800,
        reasoning_effort: "none",
      }),
      signal: controller.signal,
    });
  } catch (error: any) {
    throw new Error(error?.name === "AbortError" ? "timeout o cancelado" : String(error?.message || error));
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`gateway HTTP ${response.status}${body ? `: ${body.slice(0, 160)}` : ""}`);
  }
  const data: any = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error(data?.error?.message || "respuesta vacía del gateway");
  }
  return { out: normalizeCompiled(content, text), model: `vercel/${GATEWAY_MODEL}` };
}

async function compilarConModeloActivo(
  text: string,
  system: string,
  user: string,
  ctx: any,
): Promise<{ out: string; model: string }> {
  const model = resolveModel(ctx);
  if (!model) throw new Error("sin modelo registrado para compilar");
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
      {
        maxTokens: 800,
        temperature: 0.2,
        signal,
        cacheRetention: "none",
        // Ling 3.0 Flash razona ~1000 tokens por defecto; apagado responde en ~50-150.
        samplingParams: { reasoning_effort: "none" },
      },
    );
  } finally {
    clearTimeout(timer);
  }
  if (result?.stopReason === "aborted") throw new Error("timeout o cancelado");
  const content = extractText(result?.content);
  if (!content) throw new Error(result?.errorMessage || "respuesta vacía del modelo");
  return { out: normalizeCompiled(content, text), model: `${model.provider}/${model.id}` };
}

async function compilar(text: string, ctx?: any, mode: CompileState["mode"] = "active"): Promise<string> {
  const cacheKey = text.trim();
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) {
    recordLast({ path: "cache", model: "cache", ok: true });
    return cached;
  }
  const system = SYSTEM_PROMPT;
  const user = `MENSAJE:\n${text}`;

  if (mode === "active") {
    try {
      const { out, model } = await compilarConGatewayDirecto(text, system, user);
      cacheSet(cacheKey, out);
      recordLast({ path: "gateway", model, ok: true });
      return out;
    } catch (error: any) {
      recordLast({ path: "gateway", model: `vercel/${GATEWAY_MODEL}`, ok: false, error: String(error?.message || error) });
    }
    try {
      const { out, model } = await compilarConModeloActivo(text, system, user, ctx);
      cacheSet(cacheKey, out);
      recordLast({ path: "active", model, ok: true });
      return out;
    } catch (error: any) {
      // Si el motor fijado falla (timeout, sin auth…), cae al respaldo NIM sin romper el turno.
      recordLast({ path: "active", model: `${PINNED_PROVIDER}/${PINNED_MODEL_ID}`, ok: false, error: String(error?.message || error) });
    }
  }

  const keys = apiKeys();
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
        const compiled = normalizeCompiled(content, text);
        cacheSet(text.trim(), compiled);
        return compiled;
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
      if (cmd === "test") {
        const text = args.trim().slice(4).trim() || "oye a poco esto sí jala verdad";
        try {
          const out = await compilar(text, ctx, state.mode);
          ctx.ui.notify(out, "info");
        } catch (e: any) {
          ctx.ui.notify(`Falla: ${e.message}`, "warning");
        }
        return;
      }
      const active = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "sin modelo activo";
      const keys = apiKeys();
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
    try {
      const text = await compilar(event.text, ctx, state.mode);
      return { action: "transform", text };
    } catch (e: any) {
      ctx.ui.notify(`compilador: ${e.message}; mensaje pasa tal cual`, "warning");
      return { action: "continue" };
    }
  });
}
