# pi-dictado-compilador

**Tu voz entra sucia. El modelo la recibe compilada.**

Extensión para [Pi](https://github.com/earendil-works/pi) que intercepta cada mensaje dictado por voz y lo compila **antes** de que el modelo lo vea, en un JSON de tres claves (títulos en chino, valores en español):

- **西** — tu dictado reconstruido en español mexicano formal, sin agregar lo que no dijiste.
- **中** — la traducción al chino simplificado.
- **意** — el telegrama de intención: `要` (acción por decreto), `风`, `信`, `长`, `步` y 14 campos opcionales (`数 假 缺 规 改 禁 源 界 式 时 路 量 验 例`) ordenados por importancia; sin ancla, no se inventa.
- **荐** — sólo las lentes judías (ids 21–33: gematría, notarikón, temurá, tzeruf, shoresh, PaRDeS, kal va-jómer, gezerá shavá, binyan av, klal u-ferat, davar ha-lamed me-inyano, al tikrei, kri u-ketiv) que el modelo elija para ese mensaje, en español y chino; lectura, no orden; si ninguna aplica, no aparece.

## Estructura del repositorio

| Ruta | Uso |
|---|---|
| `compilador-input.ts`, `package.json`, `README.md` | Versión de escritorio / PC que ya jala bien; es la entrada del paquete Git. |
| `versión pi android/` | Variante para Pi Android ya usada y actualizada a v14, con su propio `README.md`. |
| OOAZ `08-PLUGINS-Y-EXTENSIONES/pi/plugins/` | Respaldo y documentación de administración (fuera de este repo). |

Al cambiar el plugin se sincronizan la raíz, `versión pi android/`, el respaldo de OOAZ y los README; después se corre la verificación y se hace push en ambos repos.

## Instalar

En Pi for Android o en Pi de escritorio, instala el paquete desde este repo:

```
git:https://github.com/sanluispropublicidad-ai/pi-dictado-compilador
```

## Uso

```
/compilador on|off|status|test
```

No compila comandos, rutas, bloques pegados ni textos largos: eso pasa tal cual. Si el compilador falla, tu mensaje pasa intacto.

## Motor

DeepSeek V4.1 Flash 1214 (`deepseek/deepseek-v4.1-flash-1214`) vía Vercel AI Gateway **llamando la API directo** con la llave local de `~/.pi/agent/auth.json` (provider `vercel`, o `VERCEL_AI_GATEWAY_KEY`), sin llave en el código ni en el repo. Si falla, intenta el modelo registrado en Pi y al final el respaldo NVIDIA NIM. `compilador-input-last.json` registra `path: "gateway"` cuando responde la API directa.

## Prompt v14 (2026-12-22)

- Base: el prompt v6 escrito a mano por Osiel (reglas, fonética, glosas, mandos y ejemplos), con la salida pasada a JSON ordenado: `西` arriba, `中` en medio, `意` abajo.
- `意` con 20 claves: `要` (lista de órdenes `[acción, objeto, criterio]`), `风`, `信`, `长`, `步` y 14 opcionales (`数 假 缺 规 改 禁 源 界 式 时 路 量 验 例`), ordenados por importancia según el mensaje y solo si están anclados.
- `西` en español mexicano formal (skill `traduccion-espanol`): registro culto, sin groserías ni jerga, sin agregar lo que no se dijo.
- Acciones como decreto soberano (skill `prefijos`): verbos de mando (`Compila`, `Valida`, `Parcha`, `Ejecuta`, `Decreta`, `Declara`…), objetivo como hecho consumado; `路` pega la ruta literal.
- `normalizeCompiled` valida y embellece el JSON (y convierte las tres líneas viejas `西:/中:/意:` si el modelo regresa a ellas); `yaCompilado` reconoce el JSON y los formatos viejos.
- Bloque `荐` (opcional): el modelo elige ids de lentes (21–33) que aplican al mensaje; `normalizeCompiled` los resuelve a `[id, es, zh]` y los pega después de `意`. Si no aplica ninguna, no aparece. Lectura, no orden.

## Velocidad (optimizado 2026-12-21)

- Prompt v6 compacto + few-shot: ~2,450 tokens de sistema contra ~3,470 del v5. El v14 conserva esa base y suma el contrato JSON de 20 claves y el bloque `荐` sólo con las lentes elegidas.
- `reasoning_effort: "none"` en DeepSeek 1214: ~50-140 tokens de respuesta contra 1,000-1,900 con razonamiento; `maxTokens: 800`.
- Caché LRU (64 entradas) en memoria: un dictado repetido responde en ~4 ms sin llamada al modelo.
- Llaves NIM perezosas: en modo `active` no se lee `OOAZ/AGENTS.md` salvo que falle el motor fijado.
- Prueba A/B (8 llamadas por variante): la fase de generación bajó de 6.9 s promedio (1.3-11.7 s) a 0.36 s (0.23-0.56 s); el encabezado del gateway (~0.5-8 s) queda fuera del plugin.

MIT.
