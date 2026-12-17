<div align="center">

# 🏦 NubeBanc

**Banco ficticio con arquitectura de nube híbrida**

Proyecto final del Diplomado Cloud Computing + AWS Cloud Practitioner

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![OpenAI](https://img.shields.io/badge/IA-OpenAI-412991?logo=openai&logoColor=white)](https://openai.com/)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white)](https://vercel.com/)
[![License](https://img.shields.io/badge/licencia-académica-blue)]()
[![Sin dependencias](https://img.shields.io/badge/dependencias%20locales-0-success)]()

> ⚠️ **NubeBanc es un banco ficticio.** No es una entidad financiera real. No captures datos reales, dinero real ni información personal en esta demo.

</div>

---

## 📖 ¿Qué es NubeBanc?

NubeBanc es una aplicación web que simula un banco en línea con **arquitectura de nube híbrida**:

- El **sitio web** y la **API REST** viven en la **nube pública**.
- El **libro mayor** (saldos y movimientos) vive en una **nube privada**, aislado de internet.
- Si la nube privada no responde, la API usa **datos de respaldo** y lo informa al usuario.

Incluye **registro de múltiples usuarios**, **transferencias reales** que se guardan en el ledger, **hash de contraseñas** con `scrypt`, y un **asistente de IA** conectado a OpenAI.

---

## ✨ Características

### 🎨 Frontend (8 vistas con navegación por botones)

| Vista | Descripción |
|---|---|
| 🏠 **Inicio** | Hero, servicios y accesos rápidos |
| 📝 **Registro** | Crear cuenta con correo, número, ID y contraseña + 👁 |
| 🔐 **Login** | Acceso demo o con usuario registrado + 👁 |
| 📊 **Panel** | Saldo total, tarjetas de cuentas y últimos movimientos |
| 💸 **Movimientos** | Transferencias reales, resumen ingresos/egresos/balance, historial con filtros |
| 🧮 **Crédito** | Simulador con cuota mensual, total e intereses (vía API) |
| 🏗️ **Arquitectura** | Estado en vivo de frontend, API y ledger |
| 🤖 **Asistente IA** | Chat conectado a `/api/chat` con historial |

**Extras del frontend:**
- 👁️ **Mostrar/ocultar contraseña** en todos los formularios
- 📊 **Barra de fuerza de contraseña** en el registro
- 🎨 **Diseño responsive** y **modo oscuro automático**
- ♿ Accesibilidad con `aria-live`, `role` y foco visible
- 🔔 **Toasts** para notificaciones
- 💾 Sesión persistente (`localStorage`)
- 🎯 **Botón flotante 🤖** para el asistente
- ✨ **Efectos hover** en botones y sugerencias

### ⚙️ Backend (API Node.js)

- 🛣️ Endpoints REST: login, cuentas, movimientos, simulador, usuarios, chat
- 🔒 **Hash de contraseñas** con `scrypt` + salt
- 📝 **Registro de usuarios** persistido en **CSV** (local) o **Upstash Redis** (serverless)
- 💸 **`POST /api/transactions`** con proxy al ledger (escritura real)
- 🚦 **Rate limiting** en login, registro, operaciones, chat y descarga CSV
- 🎫 **Tokens de sesión firmados** (HMAC) con expiración (30 min)
- 🛡️ **CORS** configurable
- 🤖 **Proxy a OpenAI** para el chat (la API key nunca llega al navegador)
- 🔁 **Fallback** automático si el ledger no responde
- 🧹 **Graceful shutdown**

### 🐍 Libro mayor (Python)

- 📊 Cálculo de saldos a partir de movimientos
- 💾 **Persistencia opcional** a JSON (`LEDGER_DATA`)
- 🧵 **ThreadingHTTPServer** para peticiones concurrentes
- 🔐 Token compartido con la API (`X-Ledger-Token`)
- ➕ **`POST /transactions`** para agregar movimientos
- 🩺 `GET /health` con versión y conteos

---

## 🏗️ Arquitectura

```
┌─────────────────────────────────────────────────────────────┐
│                     NUBE PÚBLICA                            │
│                                                             │
│   ┌──────────────┐         ┌─────────────────────┐          │
│   │   Navegador  │──HTTPS──│  Página (server.js) │          │
│   └──────┬───────┘         └─────────────────────┘          │
│          │ HTTPS                                            │
│          ▼                                                  │
│   ┌─────────────────────────────────┐                       │
│   │   API Node.js (:8080)           │                       │
│   │   ├─ GET  /api/health           │                       │
│   │   ├─ POST /api/login            │                       │
│   │   ├─ POST /api/users            │                       │
│   │   ├─ GET  /api/users/csv        │                       │
│   │   ├─ GET  /api/accounts         │                       │
│   │   ├─ GET  /api/transactions     │                       │
│   │   ├─ POST /api/transactions     │                       │
│   │   ├─ POST /api/loan/simulate    │                       │
│   │   └─ POST /api/chat  ──► OpenAI │                       │
│   └──────────────┬──────────────────┘                       │
│                  │ HTTP + X-Ledger-Token                    │
│                  ▼                                          │
│   ┌─────────────────────────────────┐                       │
│   │   NUBE PRIVADA                  │                       │
│   │   Libro mayor Python (:5001)    │                       │
│   │   ├─ GET  /health               │                       │
│   │   ├─ GET  /accounts             │                       │
│   │   ├─ GET  /transactions         │                       │
│   │   └─ POST /transactions         │                       │
│   └─────────────────────────────────┘                       │
└─────────────────────────────────────────────────────────────┘
```

**Principios de diseño:**
- 🔒 El libro mayor escucha solo en `127.0.0.1`. Si lo expones, usa siempre `LEDGER_TOKEN`.
- 🔁 Si la nube privada cae, la API responde con datos de respaldo.
- 🎯 La página y la API comparten el mismo origen y el puerto 8080.
- 🧩 Cero dependencias externas en local.

---

## 📁 Estructura del proyecto

```
banco-nube/
├── frontend/
│   └── index.html          # Sitio completo (8 vistas + CSS + JS)
├── backend/
│   ├── server.js           # API REST en Node.js
│   ├── usuarios.csv        # Base de datos local (se crea sola)
│   └── package.json        # @upstash/redis (solo producción)
├── private-ledger/
│   ├── ledger.py           # Libro mayor en Python
│   └── ledger-data.json    # Persistencia opcional
├── vercel.json             # Configuración de despliegue
└── README.md
```

---

## 🚀 Cómo correrlo en tu computadora

### Requisitos

- **Node.js 18+** (usa `fetch` nativo)
- **Python 3.10+**
- (Opcional) **API key de OpenAI** para el chat IA

### Paso 1: Libro mayor (nube privada)

```bash
cd private-ledger
export LEDGER_TOKEN="mi-token-secreto"
export LEDGER_DATA="./ledger-data.json"
python3 ledger.py
```

Deberías ver:
```
[ledger] INFO Libro mayor escuchando en http://127.0.0.1:5001
```

### Paso 2: API y página (nube pública)

En otra terminal:

```bash
cd backend
export LEDGER_TOKEN="mi-token-secreto"                 # el mismo del ledger
export ADMIN_TOKEN="cambia-esto-por-16-o-mas"          # opcional, mínimo 16 caracteres
export OPENAI_API_KEY="sk-..."                         # opcional
node server.js
```

Abre **http://localhost:8080** y entra con **`demo` / `demo123`** o crea tu propio usuario. No se necesita un servidor aparte para la página.

---

## 🔌 Endpoints de la API

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/api/health` | ❌ | Estado de la API, ledger e IA |
| `POST` | `/api/login` | ❌ | Inicia sesión (demo o usuario registrado) |
| `POST` | `/api/users` | ❌ | Registra un nuevo usuario |
| `GET` | `/api/users/csv` | 🔑 Admin | Descarga el CSV (requiere `ADMIN_TOKEN`) |
| `POST` | `/api/loan/simulate` | ❌ | Simula un crédito |
| `GET` | `/api/accounts` | 🔐 | Cuentas de demostración (compartidas; requiere sesión) |
| `GET` | `/api/transactions` | 🔐 | Movimientos de demostración (compartidos; requiere sesión) |
| `POST` | `/api/transactions` | 🔐 | Registra un nuevo movimiento (proxy al ledger) |
| `POST` | `/api/chat` | 🔐 | Chat con IA (proxy a OpenAI) |

### Ejemplos rápidos

```bash
# Health check
curl http://localhost:8080/api/health

# Registro
curl -X POST http://localhost:8080/api/users \
  -H "Content-Type: application/json" \
  -d '{"id":"juan","correo":"juan@ejemplo.com","numero":"5512345678","password":"secreto123"}'

# Login
curl -X POST http://localhost:8080/api/login \
  -H "Content-Type: application/json" \
  -d '{"user":"demo","password":"demo123"}'

# Simulador
curl -X POST http://localhost:8080/api/loan/simulate \
  -H "Content-Type: application/json" \
  -d '{"monto":50000,"meses":12,"tasaAnual":24}'

# Registrar movimiento (con token)
curl -X POST http://localhost:8080/api/transactions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer TU_TOKEN" \
  -d '{"concepto":"Pago de servicios","monto":-450}'

# Chat IA
curl -X POST http://localhost:8080/api/chat \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer TU_TOKEN" \
  -d '{"mensaje":"¿Cómo uso el simulador?"}'
```

---

## 🔐 Variables de entorno

### API (`server.js`)

| Variable | Default | Descripción |
|---|---|---|
| `PORT` | `8080` | Puerto de la API y la página |
| `LEDGER_URL` | `http://127.0.0.1:5001` | URL del libro mayor |
| `LEDGER_TOKEN` | — | Token compartido con el ledger |
| `ALLOWED_ORIGIN` | `*` (local) | Origen permitido por CORS. Obligatorio en Vercel, sin `*` |
| `SESSION_SECRET` | aleatorio (local) | Firma las sesiones. Obligatorio en Vercel |
| `ADMIN_TOKEN` | — | Token para descargar el CSV (mínimo 16 caracteres) |
| `OPENAI_API_KEY` | — | Clave de OpenAI (chat IA) |
| `OPENAI_MODEL` | `gpt-4o-mini` | Modelo a usar |
| `USERS_CSV` | `backend/usuarios.csv` | Ruta del CSV de usuarios |
| `UPSTASH_REDIS_REST_URL` | — | Si está (con el token), usa Upstash Redis |
| `UPSTASH_REDIS_REST_TOKEN` | — | Token de Upstash Redis |

### Libro mayor (`ledger.py`)

| Variable | Default | Descripción |
|---|---|---|
| `LEDGER_HOST` | `127.0.0.1` | Interfaz de escucha |
| `LEDGER_PORT` | `5001` | Puerto |
| `LEDGER_TOKEN` | — | Si se define, exige `X-Ledger-Token` |
| `LEDGER_DATA` | — | Ruta a JSON para persistir movimientos |
| `LEDGER_ALLOWED_ORIGIN` | — | Origen CORS, si lo necesitas |

---

## ☁️ Despliegue en Vercel

1. Sube el repo a GitHub e impórtalo en Vercel, y en **Root Directory** elige `nubebanc_1`. `vercel.json` publica la API y la página juntas.
2. Crea una base de datos Redis en Upstash y copia `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN`. Sin ella, los usuarios se guardan en `/tmp` y **se pierden**.
3. En **Settings → Environment Variables** define además `ALLOWED_ORIGIN` (la URL de tu sitio), `SESSION_SECRET` (cadena aleatoria larga), `LEDGER_URL` y `LEDGER_TOKEN`. Son opcionales `ADMIN_TOKEN` y `OPENAI_API_KEY`.
4. Despliega.

Si el ledger no responde en Vercel, el panel muestra un error en lugar de datos de respaldo.

### Exponer el ledger desde tu PC

> ⚠️ El túnel publica el ledger en internet. Define `LEDGER_TOKEN` antes de abrirlo.

```bash
# En la PC donde corre ledger.py
cloudflared tunnel --url http://localhost:5001
# Copia la URL https://xxxx.trycloudflare.com y úsala como LEDGER_URL
```

---

## 🎓 Mapa a las 10 sesiones del diplomado

| Sesión | Dónde se ve |
|---|---|
| **1. Introducción a la nube** | Nube pública, privada e híbrida |
| **2. Desarrollo web 1** | HTML, HTTP/HTTPS, CORS |
| **3. Desarrollo web 2** | CSS, JS, hosting estático |
| **4. APIs REST** | Rutas `/api/*` documentadas |
| **5. APIs con backend** | `backend/server.js` |
| **6. Consumo desde navegador** | `fetch` con `AbortController` y fallback |
| **7. Despliegue PaaS** | Vercel + Upstash Redis |
| **8. Integración front/back** | Token de sesión y token API↔ledger |
| **9. Virtualización** | (siguiente paso: Dockerfile) |
| **10. Proyecto final** | Seguridad, fiabilidad, bajo costo |

---

## 🧪 Pruebas manuales sugeridas

- [ ] Login demo (`demo` / `demo123`) funciona
- [ ] Crear usuario nuevo y loguearse con él
- [ ] Registrar **varios** usuarios con IDs/correos distintos
- [ ] Intentar duplicado → error 409
- [ ] Botón 👁 muestra/oculta la contraseña
- [ ] Barra de fuerza de contraseña cambia de color
- [ ] Registrar **depósito** → saldo sube y aparece en historial
- [ ] Registrar **retiro** → saldo baja
- [ ] Registrar **transferencia SPEI** → aparece con concepto
- [ ] Resumen de ingresos/egresos/balance se actualiza
- [ ] Filtros de historial funcionan
- [ ] Simulador de crédito devuelve cuota, total e intereses
- [ ] Chat IA responde (con `OPENAI_API_KEY`)
- [ ] Chat IA avisa si no hay API key
- [ ] Detener ledger (en local) → panel usa respaldo
- [ ] Detener ledger → intento de transferencia da error 503
- [ ] Recargar página → sesión se mantiene

---

## ⚠️ Límites de esta versión

- 🔸 Un usuario **demo** fijo además de los registrados.
- 🔸 Sin `SESSION_SECRET`, reiniciar la API cierra las sesiones. Salir borra el token del navegador, pero no lo revoca antes de que expire.\n- 🔸 Todos los usuarios ven **las mismas cuentas y movimientos**.
- 🔸 El **CSV no escala** para producción: usa Upstash Redis o una base de datos real si lo necesitas.
- 🔸 El **chat IA** consume tokens de OpenAI: monitorea tu uso.
- 🔸 **No uses datos reales.** Es una demo educativa.

---

## 🛠️ Próximos pasos sugeridos

- [ ] 🐳 `Dockerfile` + `docker-compose.yml` para levantar los 3 servicios con un comando
- [ ] 🧪 Tests con `node --test` y `unittest`
- [ ] 🗄️ Migrar CSV a DynamoDB o Postgres
- [ ] 🌓 Toggle manual de modo oscuro
- [ ] 📥 Exportar movimientos a CSV desde el panel
- [ ] 🗑️ Eliminar movimientos (DELETE)

---

## 👥 Créditos

Proyecto final del **Diplomado Cloud Computing + AWS Cloud Practitioner**.

Hecho con:
- ☕ Node.js 18+ (sin dependencias locales)
- 🐍 Python 3.10+ (sin dependencias)
- 🎨 HTML, CSS y JavaScript vanilla
- 🤖 OpenAI API (chat IA opcional)
- ☁️ Vercel + Upstash Redis (despliegue)

---

<div align="center">

**⭐ Si este proyecto te sirvió, dale una estrella ⭐**

*NubeBanc — porque hasta los bancos ficticios necesitan dos nubes.*

</div>
