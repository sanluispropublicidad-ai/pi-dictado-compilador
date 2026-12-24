# compilador-input — versión Pi Android

Versión para **Pi for Android** de la extensión que compila cada dictado mexicano a un JSON ordenado `西/中/意` (20 claves en `意`) antes de que el modelo principal lo vea.

Esta carpeta es la variante Android del repo `pi-dictado-compilador`; la versión de escritorio vive en la raíz del mismo repo.

## Contenido

| Archivo | Qué es |
|---|---|
| `compilador-input.ts` | Extensión v19 actualizada y probada en Pi for Android (2026-12-22). |
| `README.md` | Este documento. |

La copia de respaldo de administración vive en OOAZ: `08-PLUGINS-Y-EXTENSIONES/pi/plugins/compilador-input.ts` y su README.

## Instalación en Pi Android

La app usa el paquete Git declarado en `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "https://github.com/sanluispropublicidad-ai/pi-dictado-compilador"
  ]
}
```

En esta máquina, el archivo vivo queda en `~/.pi/agent/git/github.com/sanluispropublicidad-ai/pi-dictado-compilador/compilador-input.ts`. Si se instala manualmente como extensión local, copia `compilador-input.ts` a `~/.pi/agent/extensions/compilador-input.ts` y reinicia Pi. Para cargar solo esta variante Android, usa esta carpeta como fuente.

## Administración

```text
/compilador on|off            enciende o apaga el hook
/compilador status            estado, modo, modelo activo, llaves, diccionario, respaldo
/compilador test <texto>      compila un texto y muestra el JSON 西/中/意
/compilador mode active|nim   motor fijado o NIM directo
/off-traductor                apaga el hook (alias de /compilador off)
/on-traductor                 lo prende (alias de /compilador on)
```

- Estado: `~/.pi/agent/compilador-input.json` (`{"enabled": true, "mode": "active"}`).
- Último turno: `~/.pi/agent/compilador-input-last.json` (`ts`, `path`, `model`, `ok`, `error`).
- Caché LRU en memoria: 64 entradas; un dictado repetido responde en ~4 ms sin red.
- Llaves NIM perezosas: en modo `active` solo se leen de `OOAZ/AGENTS.md` §23 o `NVIDIA_API_KEY` si falla el motor fijado.
- Si el modelo falla o no hay llave de respaldo, el mensaje pasa tal cual y avisa; nunca bloquea el turno.

## Motor y optimizaciones v6

- Motor fijado (**PINNED** por orden de Osiel, 2026-12-22): `vercel/deepseek/deepseek-v4.1-flash-1214` vía Vercel AI Gateway, **API directa** con la llave local de `~/.pi/agent/auth.json` (nunca literal en el código); fallback a registro Pi y NIM.
- `compilador-input-last.json` muestra `path: "gateway"` cuando compiló la API directa.
- Parámetros: `maxTokens: 800`, `temperature: 0.2`, `samplingParams: { reasoning_effort: "none" }`.
- Prompt v19 (2026-12-22): base v6 escrita a mano por Osiel pasada a JSON ordenado (`西` arriba, `中` en medio, `意` abajo con 20 claves: `要`, `风`, `信`, `长`, `步` y 14 opcionales `数 假 缺 规 改 禁 源 界 式 时 路 量 验 例` por importancia); `西` en español mexicano formal; acciones con verbos de mando (skill `prefijos`); y bloque `荐` opcional con lentes `[id, título zh, explicación es]` SOLO ancladas (sin tope, sin mínimo ni relleno; si ninguna aplica, se omite). Lectura, no orden.
- Prompt v6 compacto + few-shot: ~2,450 tokens de sistema (v5 ~3,460), mismas reglas de ancla y glosas.
- Respaldo NVIDIA NIM en orden: `poolside/laguna-xs-2.1`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`, `nvidia/nemotron-3.5-super-vl-120b-a12b`; timeout 35 s por modelo.
- Medición A/B del 2026-12-21: generación de 6.9 s a 0.36 s promedio; completion de 1,218 a 83 tokens; el encabezado del gateway (~0.5–8 s) queda fuera del plugin.

## Filtro

No compila: `source` distinto de `interactive`, vacío, comandos `/` o `!`, imágenes adjuntas, más de 1200 caracteres, rutas Windows/UNC al inicio, URL `http(s)://` en textos de más de 160 caracteres, más de 6 saltos de línea ni bloques con ```` ``` ````.

## Verificación

```bash
/compilador status
/compilador test oye no mames, esto sí jala di
cat ~/.pi/agent/compilador-input-last.json
```

`node --check` no entiende el `.ts` con `import type`; para probar sintaxis, importa el módulo con Node 24 o transpila con `bun build`.

## Relación con la versión de escritorio

| Ubicación en `pi-dictado-compilador` | Uso |
|---|---|
| Raíz (`compilador-input.ts`, `package.json`, `README.md`) | Versión de escritorio / PC que ya jala bien; es la que instala el paquete Git. |
| `versión pi android/` | Versión para Pi Android ya usada y actualizada a v19. |
| OOAZ `08-PLUGINS-Y-EXTENSIONES/pi/plugins/` | Respaldo y documentación de administración. |

Al modificar el plugin, sincroniza la raíz, esta carpeta Android, el respaldo de OOAZ y los README; luego corre las pruebas y haz commit/push en ambos repos.

MIT.
