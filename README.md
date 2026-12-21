# pi-dictado-compilador

**Tu voz entra sucia. El modelo la recibe compilada.**

Extensión para [Pi](https://github.com/earendil-works/pi) que intercepta cada mensaje dictado por voz y lo compila **antes** de que el modelo lo vea, en tres líneas:

- **ES** — tu dictado reconstruido por fonética y contexto, conservando tus palabras.
- **ZH** — la intención completa en chino simplificado: densidad y desambiguación.
- **INT** — la orden anclada: acción, objeto, criterio. Sin ancla, no se inventa.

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

MIT.
