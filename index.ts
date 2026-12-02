// quota-tracker — parte servidor (stub).
//
// /quota vive en la parte TUI (tui.ts) porque es un comando puramente visual:
// no debe crear mensajes de sesión ni ejecutar el modelo. Esta parte existe solo
// para dar identidad al paquete local, de modo que la TUI cargue también su
// parte TUI ("The TUI loads the TUI parts of the plugins its server loads").
//
// Colocación: ~/.config/opencode/plugins/quota-tracker/index.ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "quota-tracker",
  setup() {},
})
