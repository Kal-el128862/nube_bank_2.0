"""Libro mayor de NubeBanc (nube privada).

Servicio en Python sin dependencias externas. Guarda los movimientos,
calcula los saldos a partir de ellos y los entrega en JSON.
Persiste opcionalmente a un archivo JSON (LEDGER_DATA).
"""

import hmac
import json
import logging
import os
import signal
import threading
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("LEDGER_HOST", "127.0.0.1")
PORT = int(os.environ.get("LEDGER_PORT", "5001"))
TOKEN = os.environ.get("LEDGER_TOKEN", "")
DATA_FILE = os.environ.get("LEDGER_DATA", "")
ALLOWED_ORIGIN = os.environ.get("LEDGER_ALLOWED_ORIGIN", "")
VERSION = "1.1.0"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [ledger] %(levelname)s %(message)s",
)
log = logging.getLogger("ledger")

LOCK = threading.Lock()
SAVE_LOCK = threading.Lock()  # un solo guardado a la vez


def dia(n):
    return (date.today() - timedelta(days=n)).isoformat()


CUENTAS = [
    {"id": "NOM-0427", "nombre": "Cuenta Nómina", "inicial": Decimal("3000.00")},
    {"id": "AHO-1190", "nombre": "Ahorro con meta", "inicial": Decimal("62300.00")},
    {"id": "TDC-8812", "nombre": "Tarjeta de crédito (deuda)", "inicial": Decimal("-4210.90")},
]

MOVIMIENTOS = [
    {"fecha": dia(1), "concepto": "Café y desayuno", "monto": Decimal("-185.00")},
    {"fecha": dia(2), "concepto": "Pago de nómina", "monto": Decimal("14500.00")},
    {"fecha": dia(4), "concepto": "Servicio de luz", "monto": Decimal("-642.30")},
    {"fecha": dia(6), "concepto": "Transferencia SPEI recibida", "monto": Decimal("1200.00")},
    {"fecha": dia(8), "concepto": "Supermercado", "monto": Decimal("-1893.45")},
    {"fecha": dia(11), "concepto": "Suscripción de música", "monto": Decimal("-129.00")},
    {"fecha": dia(14), "concepto": "Pago de nómina", "monto": Decimal("14500.00")},
]


def q2(d):
    """Redondea Decimal a 2 decimales."""
    return d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def cargar():
    """Carga movimientos desde DATA_FILE si existe."""
    global MOVIMIENTOS
    if not DATA_FILE or not os.path.exists(DATA_FILE):
        return
    try:
        with open(DATA_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        nuevos = [
            {"fecha": m["fecha"], "concepto": m["concepto"], "monto": Decimal(str(m["monto"]))}
            for m in data["movimientos"]
        ]
        with LOCK:
            MOVIMIENTOS = nuevos
        log.info("Cargados %d movimientos desde %s", len(MOVIMIENTOS), DATA_FILE)
    except Exception as e:
        # No arrancar: el siguiente guardado borraría el historial
        log.error("No se pudo cargar %s: %s", DATA_FILE, e)
        raise SystemExit(1)


def guardar():
    """Persiste movimientos a DATA_FILE si está configurado."""
    if not DATA_FILE:
        return
    with SAVE_LOCK:
        try:
            with LOCK:
                data = {
                    "movimientos": [
                        {"fecha": m["fecha"], "concepto": m["concepto"], "monto": str(m["monto"])}
                        for m in MOVIMIENTOS
                    ]
                }
            tmp = DATA_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            os.replace(tmp, DATA_FILE)
        except Exception as e:
            log.warning("No se pudo guardar %s: %s", DATA_FILE, e)


def cuentas_con_saldo():
    """El saldo de nómina es el inicial más la suma de sus movimientos."""
    with LOCK:
        total_mov = sum((m["monto"] for m in MOVIMIENTOS), Decimal("0"))
        salida = []
        for c in CUENTAS:
            saldo = c["inicial"] + (total_mov if c["id"] == "NOM-0427" else Decimal("0"))
            salida.append({"id": c["id"], "nombre": c["nombre"], "saldo": float(q2(saldo))})
        return salida


def movimientos():
    with LOCK:
        return [
            {"fecha": m["fecha"], "concepto": m["concepto"], "monto": float(q2(m["monto"]))}
            for m in MOVIMIENTOS
        ]


def cuenta_por_id(cid):
    for c in cuentas_con_saldo():
        if c["id"] == cid:
            return c
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = "NubeBancLedger/" + VERSION

    def _json(self, status, cuerpo):
        datos = json.dumps(cuerpo, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        if ALLOWED_ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Ledger-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(datos)

    def _autorizado(self):
        if not TOKEN:
            return True
        return hmac.compare_digest(
            self.headers.get("X-Ledger-Token", "").encode(), TOKEN.encode())

    def do_OPTIONS(self):
        self.send_response(204)
        if ALLOWED_ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Ledger-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        if not self._autorizado():
            return self._json(401, {"error": "no autorizado"})

        if self.path == "/health":
            with LOCK:
                n = len(MOVIMIENTOS)
            return self._json(200, {
                "status": "ok",
                "nube": "privada",
                "version": VERSION,
                "cuentas": len(CUENTAS),
                "movimientos": n,
                "persistencia": bool(DATA_FILE),
            })
        if self.path == "/accounts":
            return self._json(200, {"accounts": cuentas_con_saldo()})
        if self.path == "/transactions":
            return self._json(200, {"transactions": movimientos()})
        if self.path.startswith("/accounts/"):
            cid = self.path.split("/accounts/", 1)[1]
            c = cuenta_por_id(cid)
            if not c:
                return self._json(404, {"error": "cuenta no encontrada"})
            return self._json(200, {"account": c})
        return self._json(404, {"error": "no encontrado"})

    def do_POST(self):
        if not self._autorizado():
            return self._json(401, {"error": "no autorizado"})
        if self.path != "/transactions":
            return self._json(404, {"error": "no encontrado"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 4096:
                return self._json(413, {"error": "cuerpo demasiado grande"})
            raw = self.rfile.read(n).decode("utf-8") if n else "{}"
            b = json.loads(raw)
            if not isinstance(b, dict):
                raise ValueError("se esperaba un objeto")
        except Exception:
            return self._json(400, {"error": "JSON inválido"})

        concepto = str(b.get("concepto", "")).strip()
        if not concepto:
            return self._json(400, {"error": "concepto obligatorio"})
        if len(concepto) > 120:
            return self._json(400, {"error": "concepto demasiado largo (máx. 120)"})

        try:
            monto = Decimal(str(b.get("monto", "0")))
            if not monto.is_finite():
                return self._json(400, {"error": "monto inválido"})
            if abs(monto) > Decimal("1000000"):
                return self._json(400, {"error": "monto fuera de rango"})
        except Exception:
            return self._json(400, {"error": "monto inválido"})
        if q2(monto) == 0:
            return self._json(400, {"error": "monto no puede ser cero"})

        fecha = str(b.get("fecha") or date.today().isoformat())
        try:
            datetime.strptime(fecha, "%Y-%m-%d")
        except ValueError:
            return self._json(400, {"error": "fecha inválida"})

        with LOCK:
            MOVIMIENTOS.append({"fecha": fecha, "concepto": concepto, "monto": q2(monto)})
        guardar()
        log.info("Movimiento agregado: %s %s", concepto, monto)
        return self._json(201, {"ok": True})

    def log_message(self, formato, *args):
        log.info(formato % args)


def shutdown(sig, frame):
    log.info("Recibido %s, cerrando…", sig)
    guardar()
    raise SystemExit(0)


if __name__ == "__main__":
    cargar()
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    log.info("Libro mayor escuchando en http://%s:%s", HOST, PORT)
    log.info("Persistencia: %s", DATA_FILE or "deshabilitada")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
