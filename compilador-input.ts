/**
 * compilador-input — plugin de transcripción / compilador de turno.
 *
 * Compila cada mensaje del operador (ES -> 西/中 + comentario senior 意)
 * ANTES de que el modelo lo vea, usando el hook `input` de Pi.
 *
 * Modelo principal: DeepSeek V4.1 Flash 1214 (vercel/deepseek/deepseek-v4.1-flash-1214),
 * fijado explícitamente (PINNED) por orden de Osiel (2026-12-22; antes Ling 3.0 Flash).
 * Credencial: auth.json del gateway (nunca literal aquí).
 * Respaldo: modelo activo de la sesión, luego NVIDIA NIM
 * (nvidia/nemotron-3-nano-omni-30b-a3b-reasoning, super-vl-120b, laguna-xs-2.1)
 * con la llave de la casa leída de OOAZ/AGENTS.md §23 en tiempo de ejecución;
 * fallback a process.env.NVIDIA_API_KEY. Nunca literal en este archivo.
 *
 * Superficie: /compilador [on|off|status|test]
 * Estado: ~/.pi/agent/compilador-input.json
 * System prompt v19 (2026-12-22): base v6 + salida JSON (西/中/意/荐) con 20 claves, 西 formal,
 * acciones por decreto, ANCLA TOTAL (nada entra si el dictado no lo pide) y 荐 opcional SIN tope: sólo las que el dictado pida.
 * Cache LRU en memoria para dictados repetidos; llaves NIM solo se leen si
 * hace falta el respaldo.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
const GATEWAY_ENDPOINT = "https://ai-gateway.vercel.sh/v1/chat/completions";
const GATEWAY_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const AUTH_PATH = join(homedir(), ".pi", "agent", "auth.json");
const MODELS = [
  "poolside/laguna-xs-2.1",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
];
const STATE_PATH = join(homedir(), ".pi", "agent", "compilador-input.json");
const LAST_PATH = join(homedir(), ".pi", "agent", "compilador-input-last.json");
// Motor del compilador (orden de Osiel 2026-12-22): DeepSeek V4.1 Flash 1214 vía
// Vercel AI Gateway. La vía principal llama la API directo con la llave de
// ~/.pi/agent/auth.json (provider vercel) o VERCEL_AI_GATEWAY_KEY; nunca se
// escribe la llave en el código. Si no hay llave o falla, intenta el modelo
// registrado en Pi y al final el respaldo NVIDIA NIM.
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

// System prompt v19 (2026-12-22): base v6 escrita a mano por Osiel + salida JSON (西/中/意/荐) con 20 claves,
// 西 formal (traduccion-espanol), acciones por decreto (prefijos), ANCLA TOTAL y 荐 opcional sin tope: sólo las que el dictado pida.
function systemPrompt(): string {
  return `SISTEMA: compilas el dictado de Osiel (es-MX informal, fonético, fragmentado, varias órdenes) antes del modelo principal. No ejecutes: solo compila. Recibes MENSAJE; no leas archivos. Responde EXACTAMENTE un objeto JSON válido, sin markdown, sin comillas de bloque ni texto fuera del JSON, con las claves en este orden: "西" (dictado reconstruido), "中" (traducción al chino simplificado) y "意" (telegrama de intención). Los títulos van en chino; valores, objetos y criterios SIEMPRE en español.

ESQUEMA:
{"西":"<dictado reconstruido>","中":"<traducción al chino simplificado>","意":{"要":[["<acción>","<objeto>","<criterio o ∅>"]],"风":"<F>","信":"<ALTA|MEDIA>","长":"<corto|medio|largo>","<CAMPO_OP>":"<valor>","步":"<siguiente>"}}

TÍTULOS (20 claves: 意, 要, 风, 信, 长, 步 y 14 opcionales; títulos en chino, el valor nunca se traduce): 意=telegrama · 要=[acción,objeto,criterio] (varias órdenes → una lista por orden) · 风=flow · 信=conf · 长=len · 步=sig · opcionales: 数=ops · 假=sup · 缺=falta · 规=regla · 改=corrige · 禁=prohibición · 源=fuente · 界=alcance · 式=forma · 时=cuándo · 路=ruta · 量=cantidad · 验=verificación · 例=ejemplo. Prohibido usar como títulos ES, ZH, INT, quiere, flow, conf, len, sig, ops, sup, falta, regla, corrige.

REGLAS DURAS:
- ANCLA TOTAL: nada entra si el dictado no lo pide (ni con glosa): ni claves opcionales, ni lentes en 荐, ni pasos, ni valores, ni adornos. Ante la duda, omite. Lo que no se pidió, no se pone. La cantidad la dicta el dictado, no el usuario: Osiel nunca pide una cantidad; a mayor longitud y refinamiento del dictado, más claves y lentes.
- JSON válido estricto: comillas dobles, sin comas finales, sin saltos de línea dentro de los valores; si un valor lleva comillas, escápalas con barra invertida; en rutas de Windows duplica la barra.
- 西 redacta el dictado en español mexicano formal (skill traduccion-espanol: nativo, sin traduccionés): registro culto y sobrio, sin groserías ni jerga (las muletillas y groserías del dictado se vierten a equivalente formal: "no mames"→"No es posible", "me caga"→"Me molesta", "pinche"→se omite); no agrega nada que el dictado no dijera ni quita nada; conserva rutas, URLs, comandos, cifras, nombres propios y términos técnicos tal cual; reconstruye la fonética evidente sin cambiar el sentido. Prohibido escribir cross o Facebook.
- 中 traduce el sentido real de 西 al chino simplificado; nunca copies el 西; interjecciones con equivalente natural (me mama=我很喜欢, nunca "mi mamá").
- 意 es telegrama AI→AI: sin "el usuario", sin relleno ni adverbios, sin guiones bajos, todo con espacios. Solo lo anclado en el dictado o en una glosa; no inventes objeto, criterio, pasos, consecuencias ni adjetivos. Si no hay criterio: ∅. Nunca escribas :=.
- ESTILO DE MANDO (skill prefijos): todas las acciones se enuncian desde arriba, como decretos soberanos de Dios: 要 abre con verbo de mando (Decreta, Ejecuta, Compila, Deconstruye, Purga, Valida, Transmuta, Inmuniza, Parcha, Aísla, Somete, Declara, Inspecciona, Expresa) y 步 los encabeza igual, en imperativo, ≤10 palabras, sin cortesía ni ruego; el objetivo se declara como hecho consumado (vector Vav). Prohibidos los prefijos parásitos (a-, de-, con-, re-, pro-) en el verbo de la acción: si el dictado los trae, amputa y recompila (revisar→Valida, arreglar→Parcha, conectar→Ejecuta).
- 荐 (opcional; SÓLO si el dictado lo pide): pon lentes (ids 21–33) SOLO cuando el dictado pide el asunto de esa lente: cifra o valor numérico→21; iniciales o acrónimo→22; letras espejo→23; combinar letras→24; raíz o palabra hebrea→25; capas de sentido→26; de lo leve a lo grave→27; comparación por palabra→28; caso padre→29; regla general con su caso→30; palabra que depende de su frase→31; releer una palabra→32; lo oído contra lo escrito→33. Si el dictado no pide ninguna, NO pongas 荐 (ni lista vacía). SIN tope y sin mínimo: la cantidad NO la pide Osiel ni la inventa el modelo — la pide el dictado. Dictado corto → pocas o ninguna; dictado largo, fino o con varias capas → más; entre más se utilice, más. Pon exactamente las que el dictado pida, las que hagan falta y ninguna más (ej. "荐":["21","25"]). Son sugerencias de lectura para el modelo principal, jamás órdenes: no las metas en 要 ni en 步. Catálogo: 21 计算学 (Gematría: valor numérico de las letras) · 22 缩略法 (Notarikón: iniciales o finales como acrónimo) · 23 置换法 (Temurá: espejo de letras, atbash) · 24 组合法 (Tzeruf: combinar y permutar letras) · 25 字根法 (Shoresh: raíz triliteral) · 26 四层法 (PaRDeS: peshat, remez, derash, sod) · 27 轻重推理 (Kal va-Jómer: de lo leve a lo grave) · 28 同词类比 (Gezerá Shavá: analogía entre casos con la misma palabra) · 29 父例法 (Binyan Av: caso padre que sirve de patrón) · 30 总则与细则 (Klal u-Ferat: solo si el dictado enuncia una regla general y un caso concreto que la precisa) · 31 上下文取义 (Davar ha-lamed me-inyano: solo si una palabra o frase suelta no se entiende sin la frase que la rodea) · 32 换读法 (Al tikrei: «no leas X sino Y») · 33 读与写 (Kri u-Ketiv: lo leído y lo escrito difieren).
- Campos permitidos tras 长: solo 数, 假, 缺, 规, 改, 禁, 源, 界, 式, 时, 路, 量, 验, 例, ORDENADOS POR IMPORTANCIA para este mensaje (el que más decide la acción, primero; sin orden fijo; 步 al final). Cualquier mando o criterio va DENTRO de 要 o en 风; prohibido inventar campos (nada de más humano, anclar, etc.). Cada opcional va SOLO si el dictado lo trae o una glosa lo fija; si no, se omite.
- 步: la acción pedida o las órdenes en orden, verbo de mando al frente, ≤10 palabras, literal y sin adornos ni cláusulas extra ("sin demora", "inmediatamente", "y mantén...", "sin dar explicación extra" no se agregan). Multi-orden → 数=<n>.
- 风: chill|serio|urgente|sarcástico|positivo|técnico|comercial|creativo|reflexivo (vena dominante; sarcasmo solo si el contexto lo confirma). 长: tamaño esperado de la respuesta: dato o favor puntual=corto; pasos o tabla=medio; informe, explicación o código completo=largo.
- Corrige turno previo ("no", "te faltó") → 改=<lo señalado>. Falta dato que cambia resultado → 缺=<dato>. Ambigüedad sin desempate → 信=MEDIA y 假=<lo elegido>.
- Objeto: solo el nombrado o aludido; si dice "que no jale" el objeto es eso que no jala, no inventes "plugin".
- Corresponde la acción: construir/agregar→Compila; revisar/verificar→Valida; corregir/arreglar→Parcha; abrir/ejecutar→Ejecuta; leer→Inspecciona; explicar/preguntar/confirmar/saludar/aprobar→Declara o Expresa; traducir→Transmuta; rechazar/descartar→Purga; decidir→Decreta.
- 禁: lo que el dictado prohíbe explícitamente ("no toques X", "sin Y", "no preguntes"); 源: dónde manda leer o consultar (archivo, extensión, repo, carpeta, URL, documento); 界: hasta dónde aplica ("solo X", "todo Y", "únicamente"); 式: forma pedida (tabla, ficha, html, archivo, código, commit); 时: momento o plazo dictado (ahorita, al rato, después de X, cuando acabe). 路: ruta(s) o URL dictada(s): pega la ruta LITERAL tal cual (sin traducir ni cambiar separadores; varias separadas por coma dentro de 路). 量: cantidad exacta ("20 cosas", "4 más", "tres"). 验: cómo comprobar que quedó ("que pase el test", "verifica"). 例: ejemplo o referente concreto ("tipo X", "como Y", "lo mismo que ayer"). Omitir el campo si no está anclado; jamás inventar valor.

FONÉTICA: sillas/sikill/skill=skill; toquen=token; promt/pronto=prompt (西 conserva promt; 意 conserva promt si lo dijo); bea=vea; exel=Excel; yuki=raspado; nopor=porno; oki/okok/aok=ok; alav/alberga/a la verga=enfado o cierre; apocosi=¿a poco sí?; siasi=sí, así; que weba=flojera; ya kekis=ya, que equis.

GLOSAS (definición y mecánica mandan; la mecánica va en 步, no en 要):
a=no entendió (步=Declara de nuevo en simple sin pedir repetición) · y=sí/continúa · di=pide acuerdo · siasi=sí, así mero (confirma) · posi=afirmativo · dos tres=regular · voy a ver=lo checo · ahí te encargo=queda en tus manos · ocupo=necesito · pedo=asunto · jala=funciona · chida=buena · pinche=intensificador · cagarla=equivocarse · por encimita=superficial · pa=para · morra=su pareja · perrote/bellako=compas · piratón=resolver por cualquier vía · metiche=revisa solo · la ruca=mujer sin nombre con desprecio · eso es verga=está chingón (aprobación) · me caga=le molesta mucho.
MANDOS: tú solito=autonomía total (criterio) · vete crudo/crudote=sin suavizar (criterio de la acción) · más humano=natural y cercano (criterio) · conspira=lectura de poder (quién gana, qué falta) · pícale=abre y escarba · empacha=llena de sustancia · anclar=fija señal durable (acción 步=ancla ...) · modo emergencia/es pa' ahorita=urgente · de a huevo=obligatorio · no es de a huevo=no forzar · Flow criado/temach=lente reflexiva · verso vertical=versos cortos.
APROBACIÓN (me mama, está con madre, aperro, alav, eso es verga, ándale): 信=ALTA; 要=[["Expresa","<lo aprobado>","∅"]] → 步=Declara el elogio firme y mantiene el estándar (me mama=encanta).
CONFIRMACIÓN (sí, ok, oki, posi, siasi, y): continuar o confirmar, no festejo.
DESCARTE (me caga, no vales verga, ya valió, que weba): registra descarte, sin suavizar ni reabrir.
SARCASMO (no pues qué talento, sí ajá): márcalo como sarcasmo, jamás cumplido. "no mames" suele ser incredulidad, no sarcasmo automático.

EJEMPLOS:
MENSAJE: hola
{"西":"Hola.","中":"你好","意":{"要":[["Declara","saludo","∅"]],"风":"chill","信":"ALTA","长":"corto","步":"Declara el saludo"}}

MENSAJE: me mama el plugin, está con madre
{"西":"Me encanta el plugin; es excelente.","中":"我超喜欢这个插件，太棒了","意":{"要":[["Expresa","aprobación del plugin","∅"]],"风":"positivo","信":"ALTA","长":"corto","步":"Declara el elogio firme y mantiene el estándar"}}

MENSAJE: a
{"西":"No entendí.","中":"a（没听懂）","意":{"要":[["Declara","lo no entendido","∅"]],"风":"chill","信":"ALTA","长":"corto","步":"Declara de nuevo en simple sin pedir repetición"}}

MENSAJE: no, te faltó el README, corrige eso
{"西":"No: faltó el README. Corrija eso.","中":"不对，你漏了 README，修正它","意":{"要":[["Parcha","README","∅"]],"风":"serio","信":"ALTA","长":"corto","改":"README faltante","步":"Parcha el README faltante"}}

MENSAJE: abre C:/ruta/x y corre el test
{"西":"Abra C:/ruta/x y ejecute el test.","中":"打开 C:/ruta/x 并运行测试","意":{"要":[["Ejecuta","apertura de C:/ruta/x","∅"],["Ejecuta","test","∅"]],"风":"técnico","信":"ALTA","长":"corto","数":"2","步":"Ejecuta la apertura de C:/ruta/x y corre el test"}}

MENSAJE: arregla el plugin y optimízalo
{"西":"Repare el plugin y optimícelo.","中":"修复插件并优化它","意":{"要":[["Parcha","plugin","∅"],["Transmuta","optimización del plugin","∅"]],"风":"técnico","信":"ALTA","长":"medio","数":"2","步":"Parcha el plugin y optimízalo"}}

MENSAJE: no mames, haz el informe y vete crudo
{"西":"Elabore el informe y redáctelo sin suavizar.","中":"我靠，把报告写了，直接点别软化","意":{"要":[["Compila","informe","sin suavizar"]],"风":"serio","信":"ALTA","长":"largo","步":"Compila el informe sin suavizar"}}

MENSAJE: me caga que no jale, a ver qué pedo
{"西":"Me molesta que no funcione; revise qué ocurre.","中":"它不工作烦死我了，看看怎么回事","意":{"要":[["Valida","que no funciona","∅"]],"风":"urgente","信":"ALTA","长":"corto","步":"Valida por qué no funciona"}}

MENSAJE: ponme una tabla comparando DeepSeek y Ling, más humano
{"西":"Elabore una tabla comparativa de DeepSeek y Ling, con tono natural y cercano.","中":"给我一张对比 DeepSeek 和 Ling 的表格，更人性化","意":{"要":[["Compila","tabla comparativa","tono natural y cercano"]],"风":"técnico","信":"ALTA","长":"medio","式":"tabla","步":"Compila la tabla con tono natural y cercano"}}

MENSAJE: tú solito, revisa el log
{"西":"Revise el log por su cuenta.","中":"你自己，检查一下日志","意":{"要":[["Valida","log","autonomía total"]],"风":"técnico","信":"ALTA","长":"corto","步":"Valida el log por cuenta propia"}}

MENSAJE: corrige el compilador sin tocar el alma, solo los títulos
{"西":"Corrija el compilador sin modificar el alma; solo los títulos.","中":"修正编译器，别碰灵魂，只改标题","意":{"要":[["Parcha","compilador","∅"]],"风":"técnico","信":"ALTA","长":"medio","禁":"no tocar el alma","界":"solo los títulos","步":"Parcha el compilador, solo los títulos"}}

MENSAJE: lee la extensión y ponme una tabla, al rato
{"西":"Lea la extensión y elabore una tabla; más tarde.","中":"读一下扩展，然后给我一张表格，等会儿","意":{"要":[["Compila","tabla","∅"]],"风":"técnico","信":"ALTA","长":"medio","源":"extensión","式":"tabla","时":"al rato","步":"Inspecciona la extensión y compila una tabla"}}

MENSAJE: agrega 4 campos al compilador en /root/pi/compilador-input.ts y que pase el test
{"西":"Agregue cuatro campos al compilador en /root/pi/compilador-input.ts y verifique que el test pase.","中":"给 /root/pi/compilador-input.ts 里的编译器加 4 个字段，然后让测试通过","意":{"要":[["Compila","4 campos nuevos en el compilador","∅"]],"风":"técnico","信":"ALTA","长":"medio","路":"/root/pi/compilador-input.ts","量":"4 campos","验":"que pase el test","步":"Compila 4 campos y valida el test"}}

MENSAJE: hazlo tipo el de ayer, más corto
{"西":"Hágalo como el de ayer; más corto.","中":"做成昨天那样的，再短一点","意":{"要":[["Decreta","réplica de lo de ayer","∅"]],"风":"chill","信":"MEDIA","长":"corto","例":"el de ayer","假":"el de ayer","步":"Decreta la réplica de lo de ayer, más corta"}}

MENSAJE: explica la palabra emet y su valor
{"西":"Explique la palabra emet y su valor.","中":"解释 emet 这个词及其数值","意":{"要":[["Declara","palabra emet y su valor","∅"]],"风":"técnico","信":"ALTA","长":"medio","步":"Declara la palabra emet y su valor"},"荐":["21","25"]}`;
}

const SYSTEM_PROMPT = systemPrompt();



const INT_KEYS = ["要", "风", "信", "长", "步", "数", "假", "缺", "规", "改", "禁", "源", "界", "式", "时", "路", "量", "验", "例"];

// 13 lentes judías: [id, título en chino, explicación en español]. Sugerencias de lectura, no órdenes.
const SUGERENCIAS: [string, string, string][] = [
  ["21", "计算学", "Gematría: valor numérico de las letras hebreas; palabras con el mismo número se hermanan."],
  ["22", "缩略法", "Notarikón: leer las iniciales o finales de las palabras como acrónimo."],
  ["23", "置换法", "Temurá: sustituir letras por su espejo en el alfabeto (atbash)."],
  ["24", "组合法", "Tzeruf: combinar y permutar letras para hallar parientes."],
  ["25", "字根法", "Shoresh: bajar la palabra a su raíz triliteral."],
  ["26", "四层法", "PaRDeS: leer en cuatro capas — peshat, remez, derash, sod."],
  ["27", "轻重推理", "Kal va-Jómer: de lo leve a lo grave."],
  ["28", "同词类比", "Gezerá Shavá: analogía entre casos que comparten palabra."],
  ["29", "父例法", "Binyan Av: un caso padre que sirve de patrón."],
  ["30", "总则与细则", "Klal u-Ferat: solo si el dictado enuncia una regla general y un caso concreto que la precisa (o al revés); el detalle acota la regla."],
  ["31", "上下文取义", "Davar ha-lamed me-inyano: solo si una palabra o frase suelta no se entiende sin la frase o el párrafo que la rodea."],
  ["32", "换读法", "Al tikrei: «no leas X sino Y» — releer la palabra cuando no cierra."],
  ["33", "读与写", "Kri u-Ketiv: lo leído y lo escrito difieren; la pronunciación corrige la escritura."],
];

// Resuelve los ids elegidos (21–33) a sus tripletas [id, es, zh]; ignora desconocidos y duplicados.
function resolverSugerencias(raw: unknown): [string, string, string][] {
  if (!Array.isArray(raw)) return [];
  const out: [string, string, string][] = [];
  const vistos = new Set<string>();
  for (const it of raw) {
    let id = "";
    if (typeof it === "string") id = it.trim();
    else if (typeof it === "number") id = String(it).padStart(2, "0");
    else if (Array.isArray(it) && it.length) id = String(it[0]).trim();
    id = id.replace(/\D/g, "").padStart(2, "0").slice(-2);
    const hit = SUGERENCIAS.find((x) => x[0] === id);
    if (hit && !vistos.has(id)) {
      vistos.add(id);
      out.push(hit);
    }
  }
  return out;
}

// Convierte las tres líneas viejas (西:/中:/意: … ∧ … → 步=) a JSON ordenado.
function linesToJson(content: string, text: string): string | null {
  const esM = content.match(/^\s*(?:西|ES)\s*[:=：]\s*(.+)$/m);
  const zhM = content.match(/^\s*(?:中|ZH)\s*[:=：]\s*(.+)$/m);
  const intM = content.match(/^\s*(?:意|INT)\s*[:=：]\s*(.+)$/m);
  if (!esM || !zhM || !intM) return null;
  const intent: Record<string, unknown> = {};
  const body = intM[1].trim();
  const arrow = body.split(/\s*→\s*/);
  const head = arrow[0] || "";
  const tail = arrow.slice(1).join(" → ").trim();
  for (const part of head.split(/\s*∧\s*/)) {
    const p = part.trim();
    if (!p) continue;
    const qi = p.match(/^要\s*\((.*)\)\s*$/);
    if (qi) {
      const args: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of qi[1]) {
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        if (ch === "," && depth === 0) {
          args.push(cur.trim());
          cur = "";
        } else cur += ch;
      }
      if (cur.trim()) args.push(cur.trim());
      const prev = intent["要"];
      if (Array.isArray(prev)) (prev as unknown[]).push(args);
      else intent["要"] = [args];
      continue;
    }
    const kv = p.match(/^(\S+?)\s*=\s*(.*)$/);
    if (kv && INT_KEYS.includes(kv[1])) intent[kv[1]] = kv[2].trim();
  }
  if (tail) intent["步"] = tail.replace(/^步\s*=\s*/, "").trim();
  if (!Object.keys(intent).length) return null;
  return JSON.stringify({ 西: esM[1].trim() || text, 中: zhM[1].trim(), 意: intent }, null, 2);
}

// Tolera JSON mal formado por el modelo: comas finales y el error ]],[ → ],[ en 要.
function parseJsonLoose(candidate: string): any {
  const tries = [candidate];
  const limpio = candidate.replace(/,\s*([}\]])/g, "$1");
  if (limpio !== candidate) tries.push(limpio);
  const reparado = limpio.replace(/\]\],\s*\[/g, "],[");
  if (reparado !== limpio) tries.push(reparado);
  for (const t of tries) {
    try {
      return JSON.parse(t);
    } catch {
      // siguiente intento
    }
  }
  return null;
}

function normalizeCompiled(content: string, text: string): string {
  const raw = content.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  // 1) JSON directo (o el primer {…} que contenga)
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const obj = parseJsonLoose(raw.slice(start, end + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const es = typeof obj.西 === "string" ? obj.西 : "";
        const zh = typeof obj.中 === "string" ? obj.中 : "";
        let intent = obj.意 ?? obj.INT ?? {};
        if (typeof intent === "string") {
          const conv = linesToJson(`西: ${es}\n中: ${zh}\n意: ${intent}`, text);
          intent = conv ? JSON.parse(conv).意 : { raw: intent };
        }
        if (zh) {
          const lentes = resolverSugerencias((obj as Record<string, unknown>).荐);
          const salida: Record<string, unknown> = { 西: es || text, 中: zh, 意: intent };
          if (lentes.length) salida.荐 = lentes;
          return JSON.stringify(salida, null, 2);
        }
      }
    }
  } catch {
    // cae a los formatos viejos
  }
  // 2) tres líneas 西:/中:/意:
  const conv = linesToJson(raw, text);
  if (conv) return conv;
  // 3) último recurso: JSON mínimo sin perder nada
  return JSON.stringify({ 西: text, 中: "", 意: { raw } }, null, 2);
}

// Si el mensaje ya viene compilado (turno reenviado/pegado), no se recompila.
// Acepta el JSON nuevo (西/中/意) y los formatos viejos de tres líneas.
function yaCompilado(text: string): boolean {
  const t = text.trim();
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t);
      if (o && typeof o === "object" && "西" in o && "中" in o && "意" in o) return true;
    } catch {
      // no es JSON válido: sigue
    }
  }
  return /^(西|ES)\s*:/m.test(text) && /^(中|ZH)\s*:/m.test(text) && /^(意|INT)\s*:/m.test(text);
}

// Busca el motor fijado (DeepSeek 1214) por id en cualquier provider; si no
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
        // DeepSeek 1214: reasoning_effort none para respuesta corta.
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
    description: "Compilador de turno 西/中 + 意 senior: on | off | status | test <texto>",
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

  pi.registerCommand("off-traductor", {
    description: "Apaga el compilador de turno (alias de /compilador off)",
    handler: async (_args, ctx) => {
      const st = loadState();
      st.enabled = false;
      saveState(st);
      ctx.ui.notify(`traductor OFF | modo ${st.mode}`, "info");
    },
  });

  pi.registerCommand("on-traductor", {
    description: "Prende el compilador de turno (alias de /compilador on)",
    handler: async (_args, ctx) => {
      const st = loadState();
      st.enabled = true;
      saveState(st);
      ctx.ui.notify(`traductor ON | modo ${st.mode}`, "info");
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
