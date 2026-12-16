# Trading Journal Desktop

Diario de trading **local-first** construido con **Rust + Tauri v2 + SQLite (WAL) + Next.js** para traders intradía de opciones (`0DTE`/`1DTE`, `CALL`/`PUT`) y acciones.

Cada usuario que instala la aplicación tiene su **propia base de datos, carpeta de capturas y configuración de IA completamente aisladas** en su computadora (`%APPDATA%\com.tradingjournal.app\`), sin servidores externos ni datos compartidos.

---

## Descarga e Instalación (Windows)

1. Ve a la página de [**Releases**](https://github.com/Mastrecc/trading-journal/releases/latest).
2. Descarga e instala `Trading.Journal_0.1.0_x64-setup.exe` (o la versión más reciente).
3. Al abrir la app por primera vez, se creará automáticamente tu base de datos limpia (`journal.db`) con 1 cuenta base y 3 playbooks iniciales para SPY.
4. Para actualizar en el futuro, abre **Settings & API Key → Check for Updates**.

---

## Configuración Inicial: Settings & API Key

Haz clic en **Settings & API Key** en la barra lateral izquierda (abajo) para configurar tu proveedor de Inteligencia Artificial:

- **Proveedores soportados:**
  - **Google Gemini** (`gemini-3.7-flash`, `gemini-2.5-pro`, etc.)
  - **OpenAI** (`gpt-4o-mini`, `gpt-4o`, `gpt-4.1`, etc.)
  - **Anthropic (Claude)** (`claude-sonnet-4-20250514`, `claude-3-5-haiku-latest`, etc.)
  - **OpenAI-Compatible (Custom Base URL)** para **OpenRouter**, **Groq**, **DeepSeek** o **Ollama** local.
- Tu API key se guarda únicamente en `%APPDATA%\com.tradingjournal.app\config.json` y nunca sale de tu equipo salvo hacia el proveedor de IA que elegiste.

---

## Cómo usar y leer cada pestaña

### 1. Dashboard (`/`)
Vista general del rendimiento de la cuenta seleccionada (o todas las cuentas):
- **KPI Strip:** muestra **Net P&L** (descontando comisiones), **Win Rate**, **Profit Factor**, **Expectancy ($ por trade)** y **Avg R-Multiple**.
- **Equity Curve:** evolución acumulada de tu P&L neto operación por operación para detectar rachas y drawdowns.
- **Discipline Pulse:** porcentaje de operaciones limpias (*Clean Execution Rate*) y conteo de alertas automáticas (ej. falta de riesgo planeado, *revenge trading*, sobreloteo o falta de setup). Haz clic en **Review flagged →** para ir directo a los trades con alertas.
- **P&L Calendar (resumen):** calendario del mes con P&L diario y total semanal.

### 2. Trades (`/trades` y Detalle de Trade)
Registro completo de tus operaciones y herramientas de revisión:
- **Log Trade (+ arriba a la derecha):** registra operaciones manualmente ingresando símbolo, dirección (`LONG`/`SHORT`), tipo de contrato (`STOCK`, `CALL`, `PUT`), `DTE` (`0DTE`, `1DTE`, etc.), precio de entrada y salida, cantidad, comisiones (calcula el Net P&L automáticamente), riesgo planeado (`1R`), Playbook, **Tags**, **Mistakes**, **Setup Grade**, **Emotional State** y notas.
- **Capturas con `Ctrl+V`:** pega capturas de tu gráfico (Contexto, Entrada, Salida y timeframe) directamente desde el portapapeles; se guardan localmente en `%APPDATA%\com.tradingjournal.app\uploads\`.
- **Filtros:** filtra por símbolo, dirección, Playbook, rango de fechas, tags o solo operaciones con alertas de disciplina.
- **Detalle del Trade:** haz clic en cualquier fila para ver los fills agrupados, capturas ampliables y el panel **AI Chart Recap** (**Analyze with Gemini / AI**), que evalúa la operación con calificación `A`–`F` usando tus gráficos y/o datos de ejecución (funciona incluso sin capturas).

### 3. Calendar (`/calendar`)
Calendario mensual ampliado para leer tu consistencia:
- Cada día muestra el **Net P&L** (verde ganancia, rojo pérdida) y la cantidad de trades.
- En la columna derecha de cada fila aparece el **P&L acumulado de esa semana**.
- Haz clic en cualquier día o en el resumen de la semana para abrir **Trades** filtrado exactamente a esa fecha o semana.

### 4. Playbooks (`/playbooks`)
Catálogo de tus setups y sus estadísticas reales:
- Incluye por defecto 3 setups base (`Liquidity Sweep Reversal`, `ORB Breakout`, `VWAP Reclaim`) que puedes editar o ampliar con tus propios setups, checklists de reglas, sesión horaria y `Target R`.
- La tabla de rendimiento calcula automáticamente por cada setup: **Net P&L**, **Win Rate**, **Avg R** y **Expectancy**, para identificar qué estrategia realmente te da ventaja estadística.

### 5. Coach IA (`/coach`)
Auditoría psicológica y de ejecución **Diaria** o **Semanal**:
- Selecciona **Daily** o **Weekly** y navega con `<` / `>` al día o semana que quieras revisar.
- Pulsa **Generate AI Coaching** para que la IA analice la línea de tiempo cronológica de tus trades: intervalos en minutos entre operaciones, *hold time*, rachas, respeto al riesgo (`R-Multiple`), tipo de contrato (`CALL`/`PUT`), `emotionTag`, `mistakes`, `disciplineFlags` y tus notas.
- Devuelve un **Mindset Score (0–100)**, diagnóstico emocional, **Behavioral Leaks** (errores repetitivos a corregir), **Strengths** y un **Action Plan** concreto para tu próxima sesión.

### 6. Import CSV (`/import`)
Importación automática de historial desde tu broker sin duplicados:
- **Brokers y formatos autodetectados:**
  - **thinkorswim** (`Account Trade History` / `Filled Orders`)
  - **Interactive Brokers (IBKR)** (`Activity Statement` y `Flex Query CSV`)
  - **Tastytrade** (`Transactions CSV`)
  - **ChartRecap CSV** (incluyendo setups, tags, mistakes, grades, emociones y notas)
- **Agrupación Flat-to-Flat:** agrupa entradas y salidas parciales hasta que la posición vuelve a `0`, separa operaciones si ocurre un *flip* de posición, detecta acciones (`×1`) y opciones (`×100`), `CALL`/`PUT`, `DTE`, comisiones y protege contra duplicados mediante hash SHA-256.
- Revisa los trades en la tabla de **Vista Previa** (`NEW` vs `DUPLICATE`) y confirma con **Commit Selected**.

### 7. Backup ZIP (Encabezado superior)
Genera un archivo `.zip` consistente en modo WAL con una copia segura de tu `journal.db` y tus capturas de pantalla (`uploads/`), sin exponer tu API key.

---

## Compilación desde código fuente (Desarrolladores)

Requisitos: Node.js 20+, Rust (`cargo`), y WebView2 / WiX / NSIS en Windows.

```powershell
npm install
npx tauri dev     # Modo desarrollo
npx tauri build   # Genera trading-journal.exe, .msi y -setup.exe
```
