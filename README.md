# pi-dictado-compilador

**Tu voz entra sucia. El modelo la recibe compilada.**

Extensión para [Pi](https://github.com/earendil-works/pi) que intercepta cada mensaje dictado por voz y lo compila **antes** de que el modelo lo vea, en tres líneas:

- **ES** — tu dictado reconstruido por fonética y contexto, conservando tus palabras.
- **ZH** — la intención completa en chino simplificado: densidad y desambiguación.
- **INT** — la orden anclada: acción, objeto, criterio. Sin ancla, no se inventa.

## Estructura del repositorio

| Ruta | Uso |
|---|---|
| `compilador-input.ts`, `package.json`, `README.md` | Versión de escritorio / PC que ya jala bien; es la entrada del paquete Git. |
| `versión pi android/` | Variante para Pi Android ya usada y actualizada a v6, con su propio `README.md`. |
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

Ling 3.0 Flash (`inclusionai/ling-3.0-flash`) vía Vercel AI Gateway, con respaldo NVIDIA NIM. Sin llaves en el código: usa tu credencial configurada en Pi o `NVIDIA_API_KEY` del entorno.

## Velocidad (optimizado 2026-12-21)

- Prompt v6 compacto + few-shot: ~2,450 tokens de sistema contra ~3,470 del v5.
- `reasoning_effort: "none"` en Ling: ~50-140 tokens de respuesta contra 1,000-1,900 con razonamiento; `maxTokens: 800`.
- Caché LRU (64 entradas) en memoria: un dictado repetido responde en ~4 ms sin llamada al modelo.
- Llaves NIM perezosas: en modo `active` no se lee `OOAZ/AGENTS.md` salvo que falle el motor fijado.
- Prueba A/B (8 llamadas por variante): la fase de generación bajó de 6.9 s promedio (1.3-11.7 s) a 0.36 s (0.23-0.56 s); el encabezado del gateway (~0.5-8 s) queda fuera del plugin.

MIT.
